import {
  SANITIZER_POLICY_VERSION,
  formatTimestamp,
  operatorSessionIdSchema,
  passwordChangeRequestSchema,
  reauthRequestSchema,
  validatePassword,
} from '@ayumi-cx/core'
import type {
  ApprovalMode,
  AuthenticationResponseJSON,
  OperatorSession,
  SessionResponse,
} from '@ayumi-cx/core'
import type { ApiContext } from '../../kernel/http/context.js'
import { getOperator, getRequestId } from '../../kernel/http/context.js'
import { ApiError, validationFailed } from '../../kernel/http/errors.js'
import { json, noContent, parseBody, parseParam } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { REAUTH_WINDOW_MS, SESSION_STATES, requireOperator } from '../../kernel/security/access.js'
import { csrfToken } from '../../kernel/security/guards.js'
import type { StoredOperator } from '../../storage/operators.js'
import type { SessionChallenge } from '../../storage/sessions.js'
import { AUDIT_ACTIONS, operatorActor } from './audit.js'
import {
  editOperator,
  hasSecondFactor,
  isIssuedAfterCutoff,
  nextCutoff,
  passkeysOf,
  touched,
} from './operator-state.js'
import { checkProof } from './second-factor.js'
import type { SecondFactorCheck, SecondFactorProof } from './second-factor.js'
import {
  clearSessionCookie,
  requireActingOperator,
  requireCurrentSession,
  setSessionCookie,
} from './services.js'
import type { AuthRuntime } from './services.js'
import { sessionExpiry } from './session-service.js'
import type { CurrentSession } from './session-service.js'
import { SESSION_FAILURE_LIMIT } from './throttle.js'

export const PASSWORD_PROBLEMS = Object.freeze({
  too_short: 'has fewer than 12 characters',
  too_long: 'has more than 128 characters',
  not_well_formed: 'is not well-formed text',
  contains_reserved_word: 'contains a word that is not allowed',
  contains_email: 'contains the local part of the e-mail address',
  too_few_distinct_characters: 'has fewer than 5 distinct characters',
})

export function assertPasswordPolicy(password: string, email: string, path: string): void {
  const validation = validatePassword(password, email)
  if (!validation.valid) throw validationFailed(path, PASSWORD_PROBLEMS[validation.reason])
}

function reauthProof(
  code: string | undefined,
  passkey: AuthenticationResponseJSON | undefined,
  challenge: SessionChallenge | null,
): SecondFactorProof | null {
  if (code !== undefined) return { kind: 'code', code }
  if (passkey !== undefined) return { kind: 'passkey', credential: passkey, challenge }
  return null
}

export function accountRoutes(runtime: AuthRuntime): RouteDefinition[] {
  const { deps, auditor, sessions, throttle, hashing } = runtime
  const { clock, config, secrets } = deps
  const { operators } = deps.repositories

  async function approvalMode(): Promise<ApprovalMode> {
    if (config.publishApproval === 'off') return 'off'
    return (await operators.counts()).activeApprovers < 2 ? 'solo' : 'two_person'
  }

  async function issuerOf(
    issuedBy: string | undefined,
  ): Promise<{ credentialsIssuedBy?: string; credentialsIssuedByName?: string }> {
    if (issuedBy === undefined) return {}
    const issuer = await operators.get(issuedBy)
    if (issuer === null) return { credentialsIssuedBy: issuedBy }
    return { credentialsIssuedBy: issuedBy, credentialsIssuedByName: issuer.operator.displayName }
  }

  async function describe(c: ApiContext): Promise<Response> {
    const principal = getOperator(c)
    const current = await requireCurrentSession(runtime, c)
    const { operator, credentials } = await requireActingOperator(runtime, c)
    const authenticatedAt = principal.authenticatedAt ?? Number.POSITIVE_INFINITY
    const reauthUntil = authenticatedAt + REAUTH_WINDOW_MS
    const recent = authenticatedAt <= clock.now() && reauthUntil > clock.now()
    const body: SessionResponse = {
      state: principal.state,
      csrfToken: await csrfToken(secrets.keys.csrf, principal.sessionId),
      expiresAt: formatTimestamp(sessionExpiry(current.record)),
      operator: {
        id: operator.id,
        email: operator.email,
        displayName: operator.displayName,
        role: operator.role,
        mfaEnrolled: operator.mfaEnrolled,
        secondFactors: { totp: credentials.totp !== undefined, passkeys: passkeysOf(credentials).length },
        ...(await issuerOf(operator.credentialsIssuedBy)),
        ...(operator.credentialsIssuedAt === undefined
          ? {}
          : { credentialsIssuedAt: operator.credentialsIssuedAt }),
      },
      permissions: [...principal.permissions],
      ...(recent ? { reauthUntil: formatTimestamp(reauthUntil) } : {}),
      approvalMode: await approvalMode(),
      identityVerification: config.identityVerification,
      contentPolicy: deps.contentPolicy,
      sanitizerPolicyVersion: SANITIZER_POLICY_VERSION,
    }
    return json(c, body)
  }

  async function refuseReauthentication(
    c: ApiContext,
    reserved: CurrentSession,
    stored: StoredOperator,
  ): Promise<never> {
    if (reserved.record.failures >= SESSION_FAILURE_LIMIT) {
      await sessions.revoke(stored.operator.id, reserved.record.sessionId)
      await throttle.blockStarted(stored.operator, 'reauth_session', getRequestId(c))
    }
    throw new ApiError('unauthenticated')
  }

  async function consumeProof(
    stored: StoredOperator,
    current: CurrentSession,
    proof: SecondFactorProof,
  ): Promise<StoredOperator> {
    const updated = await editOperator(operators, stored.operator.id, async (fresh) => {
      const unchanged =
        fresh.credentials.passwordHash === stored.credentials.passwordHash &&
        isIssuedAfterCutoff(fresh.credentials, current.record.tokenIssuedAt)
      if (!unchanged) return null
      const again = await checkProof(deps, fresh, proof)
      if (!again.ok) return null
      return { operator: touched(fresh.operator, clock.now()), credentials: again.credentials }
    })
    if (updated === null) throw new ApiError('unauthenticated')
    return updated
  }

  async function reauthenticate(c: ApiContext): Promise<Response> {
    const { password, code, passkey } = parseBody(c, reauthRequestSchema)
    const current = await requireCurrentSession(runtime, c)
    const basisMs = clock.now()
    const stored = await requireActingOperator(runtime, c)
    const enrolled = hasSecondFactor(stored.credentials)
    if (enrolled && code === undefined && passkey === undefined) {
      throw validationFailed('code', 'is required while a second factor is enrolled')
    }
    const reserved = await sessions.reserveAttempt(current)
    if (reserved === null) throw new ApiError('unauthenticated')
    const hash = stored.credentials.passwordHash
    const matches =
      hash === undefined ? await hashing.verifyDummy(password) : await hashing.verify(password, hash)
    const proof = enrolled ? reauthProof(code, passkey, reserved.challenge) : null
    const check: SecondFactorCheck | null = proof === null ? null : await checkProof(deps, stored, proof)
    if (!matches || check?.ok === false) return refuseReauthentication(c, reserved, stored)
    const session = await auditor.around(
      {
        actor: operatorActor(stored.operator),
        action: AUDIT_ACTIONS.reauth,
        requestId: getRequestId(c),
        ...(check?.ok === true ? { details: { method: check.method } } : {}),
      },
      async () => {
        const verified =
          check?.ok === true && proof !== null ? await consumeProof(stored, current, proof) : stored
        return sessions.reissue(reserved, verified, { authenticatedAt: clock.now(), basisMs, exact: true })
      },
    )
    setSessionCookie(runtime, c, session.token)
    return json(c, { reauthUntil: formatTimestamp(clock.now() + REAUTH_WINDOW_MS) })
  }

  async function changePassword(c: ApiContext): Promise<Response> {
    const { newPassword } = parseBody(c, passwordChangeRequestSchema)
    const current = await requireCurrentSession(runtime, c)
    const stored = await requireActingOperator(runtime, c)
    const operatorId = stored.operator.id
    assertPasswordPolicy(newPassword, stored.operator.email, 'newPassword')
    const passwordHash = await hashing.hash(newPassword)
    const session = await auditor.around(
      {
        actor: operatorActor(stored.operator),
        action: AUDIT_ACTIONS.passwordChange,
        requestId: getRequestId(c),
      },
      async () => {
        const now = clock.now()
        const updated = await editOperator(operators, operatorId, (fresh) => {
          if (!isIssuedAfterCutoff(fresh.credentials, current.record.tokenIssuedAt)) return null
          const sessionsValidAfter = nextCutoff(fresh.credentials, now)
          return {
            operator: touched(fresh.operator, now),
            credentials: { ...fresh.credentials, passwordHash, sessionsValidAfter },
          }
        })
        if (updated === null) throw new ApiError('unauthenticated')
        const reissued = await sessions.reissue(current, updated, { basisMs: now })
        await sessions.revokeAll(operatorId, current.record.sessionId)
        return reissued
      },
    )
    setSessionCookie(runtime, c, session.token)
    return noContent(c)
  }

  async function listSessions(c: ApiContext): Promise<Response> {
    const principal = getOperator(c)
    const items: OperatorSession[] = (await sessions.live(principal.operatorId))
      .sort((a, b) => b.createdAt - a.createdAt || (a.sessionId < b.sessionId ? -1 : 1))
      .map((entry) => ({
        id: entry.sessionId,
        createdAt: formatTimestamp(entry.createdAt),
        lastSeenAt: formatTimestamp(entry.lastSeenAt),
        expiresAt: formatTimestamp(entry.expiresAt),
        current: entry.sessionId === principal.sessionId,
      }))
    return json(c, { items })
  }

  async function revokeSession(c: ApiContext): Promise<Response> {
    const principal = getOperator(c)
    const sessionId = parseParam(c, 'id', operatorSessionIdSchema)
    const stored = await requireActingOperator(runtime, c)
    const own = (await sessions.live(principal.operatorId)).some((entry) => entry.sessionId === sessionId)
    if (!own) throw new ApiError('not_found')
    await auditor.around(
      {
        actor: operatorActor(stored.operator),
        action: AUDIT_ACTIONS.sessionRevoke,
        target: { type: 'session', id: sessionId },
        requestId: getRequestId(c),
      },
      () => sessions.revoke(principal.operatorId, sessionId),
    )
    if (sessionId === principal.sessionId) clearSessionCookie(runtime, c)
    return noContent(c)
  }

  return [
    {
      method: 'GET',
      path: '/v1/admin/auth/session',
      access: requireOperator('any', { states: SESSION_STATES }),
      handler: describe,
    },
    {
      method: 'POST',
      path: '/v1/admin/auth/reauth',
      access: requireOperator('any'),
      body: 'json',
      handler: reauthenticate,
    },
    {
      method: 'POST',
      path: '/v1/admin/auth/password',
      access: requireOperator('any', { reauth: true }),
      body: 'json',
      handler: changePassword,
    },
    {
      method: 'GET',
      path: '/v1/admin/auth/sessions',
      access: requireOperator('any'),
      handler: listSessions,
    },
    {
      method: 'DELETE',
      path: '/v1/admin/auth/sessions/:id',
      access: requireOperator('any'),
      handler: revokeSession,
    },
  ]
}
