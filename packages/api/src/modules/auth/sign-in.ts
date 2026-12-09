import { formatTimestamp, loginRequestSchema, mfaVerifyRequestSchema } from '@ayumi-cx/core'
import type { SessionState } from '@ayumi-cx/core'
import type { ApiContext } from '../../kernel/http/context.js'
import { getOperator, getRequestId } from '../../kernel/http/context.js'
import { ApiError, rateLimited } from '../../kernel/http/errors.js'
import { json, noContent, parseBody } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { SESSION_STATES, publicAccess, requireOperator } from '../../kernel/security/access.js'
import type { OperatorCredentials, StoredOperator } from '../../storage/operators.js'
import { AUDIT_ACTIONS, operatorActor } from './audit.js'
import {
  editOperator,
  findOperatorUniformly,
  hasSecondFactor,
  isIssuedAfterCutoff,
  touched,
  withTrustedDevice,
} from './operator-state.js'
import { checkProof } from './second-factor.js'
import type { SecondFactorProof } from './second-factor.js'
import {
  addressSubject,
  clearSessionCookie,
  deviceHash,
  isTrustedDevice,
  limitPublicRequest,
  newDevice,
  requireActingOperator,
  requireCurrentSession,
  setDeviceCookie,
  setSessionCookie,
} from './services.js'
import type { AuthRuntime, NewDevice } from './services.js'
import type { CurrentSession, ReservedAttempt } from './session-service.js'
import {
  MFA_ACCOUNT_LIMIT,
  SESSION_FAILURE_LIMIT,
  THROTTLE_WINDOW_SECONDS,
  isLoginBlocked,
} from './throttle.js'

export interface SignInCompletion {
  readonly stored: StoredOperator
  readonly device: NewDevice | null
}

export type CredentialCheck = (current: StoredOperator) => Promise<OperatorCredentials | null>

// A complete sign-in (SEC-02, SEC-70): the last sign-in time and, for a browser without a stored
// trusted-device cookie, a new one are written in the same conditional write as the consumed credentials.
export async function completeSignIn(
  runtime: AuthRuntime,
  c: ApiContext,
  operatorId: string,
  check: CredentialCheck,
): Promise<SignInCompletion | null> {
  const { clock, repositories } = runtime.deps
  const presented = await deviceHash(runtime, c)
  const issued: { device: NewDevice | null } = { device: null }
  const stored = await editOperator(repositories.operators, operatorId, async (current) => {
    if (current.operator.status !== 'active') return null
    const credentials = await check(current)
    if (credentials === null) return null
    const now = clock.now()
    issued.device = isTrustedDevice(runtime, current, presented) ? null : await newDevice(runtime)
    return {
      operator: { ...touched(current.operator, now), lastLoginAt: formatTimestamp(now) },
      credentials:
        issued.device === null ? credentials : withTrustedDevice(credentials, issued.device.hash, now),
    }
  })
  return stored === null ? null : { stored, device: issued.device }
}

export function stateAfterPassword(stored: StoredOperator, mfaRequired: boolean): SessionState {
  if (hasSecondFactor(stored.credentials)) return 'pending_mfa'
  return mfaRequired ? 'pending_enrollment' : 'full'
}

function sameCredentials(current: StoredOperator, verified: StoredOperator): boolean {
  return (
    current.credentials.passwordHash === verified.credentials.passwordHash &&
    current.credentials.sessionsValidAfter === verified.credentials.sessionsValidAfter
  )
}

export function signInRoutes(runtime: AuthRuntime): RouteDefinition[] {
  const { deps, auditor, sessions, throttle, hashing, provisioning } = runtime
  const { clock, config } = deps
  const { operators, trustedDevices } = deps.repositories

  async function signInWithPassword(c: ApiContext, stored: StoredOperator, basisMs: number): Promise<void> {
    const { completion, session } = await auditor.around(
      { actor: operatorActor(stored.operator), action: AUDIT_ACTIONS.signIn, requestId: getRequestId(c) },
      async () => {
        const completed = await completeSignIn(runtime, c, stored.operator.id, (current) =>
          Promise.resolve(sameCredentials(current, stored) ? current.credentials : null),
        )
        if (completed === null) throw new ApiError('unauthenticated')
        return { completion: completed, session: await sessions.open(stored, 'full', basisMs) }
      },
    )
    setSessionCookie(runtime, c, session.token)
    if (completion.device !== null) setDeviceCookie(runtime, c, completion.device.token)
  }

  async function checkPassword(password: string, stored: StoredOperator | null): Promise<boolean> {
    const hash = stored?.credentials.passwordHash
    return hash === undefined ? hashing.verifyDummy(password) : hashing.verify(password, hash)
  }

  async function login(c: ApiContext): Promise<Response> {
    const { email, password } = parseBody(c, loginRequestSchema)
    await provisioning.ensure()
    const address = addressSubject(c)
    const basisMs = clock.now()
    const before = await throttle.loginCounters(email, address)
    const found = await findOperatorUniformly(operators, email)
    // SEC-28: with password sign-in off, every address but the recovery owner's is answered as unknown.
    const stored = config.passwordSignIn || email === config.recoveryOwnerEmail ? found : null
    const trusted = isTrustedDevice(runtime, stored, await deviceHash(runtime, c))
    // An unknown address is treated like an account with stored cookies, so the account-wide block does
    // not tell existing accounts from unknown ones.
    const accountWide = !trusted && (stored === null || trustedDevices.hasEverStored(stored))
    if (isLoginBlocked(before, accountWide, false)) {
      throttle.loginBlocked()
      throw rateLimited(THROTTLE_WINDOW_SECONDS)
    }
    const subject = { email, address, countsForAccount: !trusted }
    const counters = await throttle.reserveLogin(subject)
    if (isLoginBlocked(counters, accountWide, true)) {
      await throttle.releaseLogin(subject)
      throttle.loginBlocked()
      throw rateLimited(THROTTLE_WINDOW_SECONDS)
    }
    const matches = await checkPassword(password, stored).catch(async (error: unknown) => {
      await throttle.releaseLogin(subject)
      throw error
    })
    if (stored === null || !matches || stored.operator.status !== 'active') {
      await throttle.loginFailed({
        ...subject,
        operator: stored?.operator ?? null,
        accountWide,
        counters,
        requestId: getRequestId(c),
      })
      throw new ApiError('unauthenticated')
    }
    await throttle.releaseLogin(subject)
    const state = stateAfterPassword(stored, config.mfa === 'required')
    if (state === 'full') {
      await signInWithPassword(c, stored, basisMs)
    } else {
      setSessionCookie(runtime, c, (await sessions.open(stored, state, basisMs)).token)
    }
    return json(c, { state })
  }

  async function refuseSecondFactor(
    c: ApiContext,
    reserved: CurrentSession,
    stored: StoredOperator,
    account: { readonly accountWide: boolean; readonly reserved: number },
  ): Promise<never> {
    const requestId = getRequestId(c)
    if (reserved.record.failures >= SESSION_FAILURE_LIMIT) {
      await sessions.revoke(stored.operator.id, reserved.record.sessionId)
      await throttle.blockStarted(stored.operator, 'mfa_session', requestId)
    }
    await throttle.mfaFailed(stored.operator, account.accountWide, account.reserved, requestId)
    throw new ApiError('unauthenticated')
  }

  async function reserveSecondFactor(
    current: CurrentSession,
    stored: StoredOperator,
    trusted: boolean,
  ): Promise<{
    readonly session: ReservedAttempt
    readonly accountCount: number
    readonly accountWide: boolean
  }> {
    const operatorId = stored.operator.id
    const accountWide = !trusted && trustedDevices.hasEverStored(stored)
    if (accountWide && (await throttle.mfaAccountCount(operatorId)) >= MFA_ACCOUNT_LIMIT) {
      throttle.loginBlocked()
      throw rateLimited(THROTTLE_WINDOW_SECONDS)
    }
    const session = await sessions.reserveAttempt(current)
    if (session === null) throw new ApiError('unauthenticated')
    const accountCount = await throttle.reserveMfa(operatorId, !trusted)
    if (accountWide && accountCount > MFA_ACCOUNT_LIMIT) {
      await throttle.releaseMfa(operatorId, !trusted)
      throttle.loginBlocked()
      throw rateLimited(THROTTLE_WINDOW_SECONDS)
    }
    return { session, accountCount, accountWide }
  }

  async function verifySecondFactor(c: ApiContext): Promise<Response> {
    const body = parseBody(c, mfaVerifyRequestSchema)
    const current = await requireCurrentSession(runtime, c)
    const basisMs = clock.now()
    const stored = await requireActingOperator(runtime, c)
    const operatorId = stored.operator.id
    const trusted = isTrustedDevice(runtime, stored, await deviceHash(runtime, c))
    const reserved = await reserveSecondFactor(current, stored, trusted)
    const proof: SecondFactorProof =
      'code' in body
        ? { kind: 'code', code: body.code }
        : { kind: 'passkey', credential: body.passkey, challenge: reserved.session.challenge }
    const check = await checkProof(deps, stored, proof)
    if (!check.ok) {
      return refuseSecondFactor(c, reserved.session, stored, {
        accountWide: reserved.accountWide,
        reserved: reserved.accountCount,
      })
    }
    await throttle.releaseMfa(operatorId, !trusted)
    const { completion, session } = await auditor.around(
      {
        actor: operatorActor(stored.operator),
        action: AUDIT_ACTIONS.signIn,
        requestId: getRequestId(c),
        details: { method: check.method },
      },
      async () => {
        const completed = await completeSignIn(runtime, c, operatorId, async (fresh) => {
          if (!isIssuedAfterCutoff(fresh.credentials, current.record.tokenIssuedAt)) return null
          const again = await checkProof(deps, fresh, proof)
          return again.ok ? again.credentials : null
        })
        if (completed === null) throw new ApiError('unauthenticated')
        const reissued = await sessions.reissue(reserved.session, completed.stored, {
          state: 'full',
          authenticatedAt: clock.now(),
          basisMs,
          exact: true,
        })
        return { completion: completed, session: reissued }
      },
    )
    setSessionCookie(runtime, c, session.token)
    if (completion.device !== null) setDeviceCookie(runtime, c, completion.device.token)
    return json(c, { state: 'full' })
  }

  async function logout(c: ApiContext): Promise<Response> {
    const principal = getOperator(c)
    const revoke = (): Promise<boolean> => sessions.revoke(principal.operatorId, principal.sessionId)
    if (principal.state === 'full') {
      const stored = await requireActingOperator(runtime, c)
      await auditor.around(
        { actor: operatorActor(stored.operator), action: AUDIT_ACTIONS.signOut, requestId: getRequestId(c) },
        revoke,
      )
    } else {
      await revoke()
    }
    clearSessionCookie(runtime, c)
    return noContent(c)
  }

  return [
    {
      method: 'POST',
      path: '/v1/admin/auth/login',
      access: publicAccess(),
      body: 'json',
      before: (c) => {
        limitPublicRequest(runtime, c)
      },
      handler: login,
    },
    {
      method: 'POST',
      path: '/v1/admin/auth/mfa/verify',
      access: requireOperator('any', { states: ['pending_mfa'] }),
      body: 'json',
      handler: verifySecondFactor,
    },
    {
      method: 'POST',
      path: '/v1/admin/auth/logout',
      access: requireOperator('any', { states: SESSION_STATES }),
      handler: logout,
    },
  ]
}
