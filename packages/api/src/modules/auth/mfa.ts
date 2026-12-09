import {
  TOTP_SECRET_BYTES,
  formatRecoveryCode,
  formatTimestamp,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  mfaConfirmRequestSchema,
  sealTotpSecret,
  totpUri,
} from '@ayumi-cx/core'
import type { ApiContext } from '../../kernel/http/context.js'
import { getRequestId } from '../../kernel/http/context.js'
import { ApiError, validationFailed } from '../../kernel/http/errors.js'
import { json, noContent, parseBody } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { requireOperator } from '../../kernel/security/access.js'
import type { OperatorCredentials, StoredOperator } from '../../storage/operators.js'
import { AUDIT_ACTIONS, operatorActor } from './audit.js'
import {
  editOperator,
  hasSecondFactor,
  isIssuedAfterCutoff,
  nextCutoff,
  touched,
  withTrustedDevice,
  withoutSecondFactor,
} from './operator-state.js'
import { changeSecondFactor, requireLeftoverFactor } from './passkeys.js'
import { verifyCandidate } from './second-factor.js'
import {
  deviceHash,
  isTrustedDevice,
  newDevice,
  requireActingOperator,
  requireCurrentSession,
  setDeviceCookie,
  setSessionCookie,
} from './services.js'
import type { AuthRuntime, NewDevice } from './services.js'
import type { CurrentSession, IssuedSession } from './session-service.js'

export const TOTP_NONCE_BYTES = 12
export const RECOVERY_RANDOM_BYTES = 100
export const TOTP_ISSUER = 'Ayumi'

interface RecoveryCodes {
  readonly codes: string[]
  readonly hashes: string[]
}

export function mfaRoutes(runtime: AuthRuntime): RouteDefinition[] {
  const { deps, auditor, sessions } = runtime
  const { clock, config, random, secrets } = deps
  const { operators } = deps.repositories
  const enrolling = requireOperator('any', { states: ['pending_enrollment', 'full'], reauth: true })

  async function newRecoveryCodes(): Promise<RecoveryCodes> {
    const codes = generateRecoveryCodes(random.bytes(RECOVERY_RANDOM_BYTES))
    return { codes, hashes: await Promise.all(codes.map((code) => hashRecoveryCode(code))) }
  }

  async function enroll(c: ApiContext): Promise<Response> {
    const stored = await requireActingOperator(runtime, c)
    const operatorId = stored.operator.id
    const secret = generateTotpSecret(random.bytes(TOTP_SECRET_BYTES))
    const sealed = await sealTotpSecret(
      secrets.keys.field,
      secret,
      operatorId,
      random.bytes(TOTP_NONCE_BYTES),
    )
    const updated = await editOperator(operators, operatorId, (fresh) => ({
      operator: touched(fresh.operator, clock.now()),
      credentials: { ...fresh.credentials, totpCandidate: { sealed } },
    }))
    if (updated === null) throw new ApiError('unauthenticated')
    const issuer = `${TOTP_ISSUER} ${config.env}`
    return json(c, { secret, otpauthUri: totpUri(secret, { issuer, account: stored.operator.email }) })
  }

  interface Confirmation {
    readonly session: IssuedSession
    readonly device: NewDevice | null
  }

  async function activate(
    c: ApiContext,
    current: CurrentSession,
    stored: StoredOperator,
    step: number,
    hashes: string[],
  ): Promise<Confirmation> {
    const completesSignIn = current.record.state === 'pending_enrollment'
    const candidate = stored.credentials.totpCandidate
    const presented = await deviceHash(runtime, c)
    const issued: { device: NewDevice | null } = { device: null }
    const now = clock.now()
    const updated = await editOperator(operators, stored.operator.id, async (fresh) => {
      const sameCandidate =
        candidate !== undefined && fresh.credentials.totpCandidate?.sealed === candidate.sealed
      if (!sameCandidate || !isIssuedAfterCutoff(fresh.credentials, current.record.tokenIssuedAt)) return null
      const { totpCandidate: _candidate, ...rest } = fresh.credentials
      const credentials = {
        ...rest,
        totp: { sealed: candidate.sealed, lastStep: step },
        recoveryCodeHashes: hashes,
        sessionsValidAfter: nextCutoff(fresh.credentials, now),
      }
      const needsDevice = completesSignIn && !isTrustedDevice(runtime, fresh, presented)
      issued.device = needsDevice ? await newDevice(runtime) : null
      return {
        operator: {
          ...touched(fresh.operator, now),
          mfaEnrolled: true,
          ...(completesSignIn ? { lastLoginAt: formatTimestamp(now) } : {}),
        },
        credentials:
          issued.device === null ? credentials : withTrustedDevice(credentials, issued.device.hash, now),
      }
    })
    if (updated === null) throw new ApiError('invalid_state')
    const session = await sessions.reissue(current, updated, {
      state: 'full',
      basisMs: now,
      ...(completesSignIn ? { authenticatedAt: now } : {}),
    })
    await sessions.revokeAll(stored.operator.id, current.record.sessionId)
    return { session, device: issued.device }
  }

  async function confirm(c: ApiContext): Promise<Response> {
    const { code } = parseBody(c, mfaConfirmRequestSchema)
    const current = await requireCurrentSession(runtime, c)
    const stored = await requireActingOperator(runtime, c)
    if (stored.credentials.totpCandidate === undefined) throw new ApiError('invalid_state')
    const step = await verifyCandidate(deps, stored, code)
    if (step === null) throw validationFailed('code', 'does not match the secret that was shown')
    const recovery = await newRecoveryCodes()
    const actor = operatorActor(stored.operator)
    const requestId = getRequestId(c)
    const change = (): Promise<Confirmation> => activate(c, current, stored, step, recovery.hashes)
    const confirmation = await auditor.around(
      {
        actor,
        action: AUDIT_ACTIONS.mfaEnroll,
        requestId,
        details: { replaced: stored.credentials.totp !== undefined },
      },
      () =>
        current.record.state === 'pending_enrollment'
          ? auditor.around({ actor, action: AUDIT_ACTIONS.signIn, requestId }, change)
          : change(),
    )
    setSessionCookie(runtime, c, confirmation.session.token)
    if (confirmation.device !== null) setDeviceCookie(runtime, c, confirmation.device.token)
    return json(c, { state: 'full', recoveryCodes: recovery.codes.map((value) => formatRecoveryCode(value)) })
  }

  async function regenerateRecoveryCodes(c: ApiContext): Promise<Response> {
    const stored = await requireActingOperator(runtime, c)
    if (!hasSecondFactor(stored.credentials)) throw new ApiError('invalid_state')
    const recovery = await newRecoveryCodes()
    await auditor.around(
      {
        actor: operatorActor(stored.operator),
        action: AUDIT_ACTIONS.recoveryCodes,
        requestId: getRequestId(c),
      },
      async () => {
        const updated = await editOperator(operators, stored.operator.id, (fresh) => {
          if (!hasSecondFactor(fresh.credentials)) return null
          return {
            operator: touched(fresh.operator, clock.now()),
            credentials: { ...fresh.credentials, recoveryCodeHashes: recovery.hashes },
          }
        })
        if (updated === null) throw new ApiError('invalid_state')
      },
    )
    return json(c, { recoveryCodes: recovery.codes.map((value) => formatRecoveryCode(value)) })
  }

  async function disable(c: ApiContext): Promise<Response> {
    const current = await requireCurrentSession(runtime, c)
    const stored = await requireActingOperator(runtime, c)
    if (config.mfa === 'required' || !hasSecondFactor(stored.credentials)) {
      throw new ApiError('invalid_state')
    }
    const operatorId = stored.operator.id
    const session = await auditor.around(
      { actor: operatorActor(stored.operator), action: AUDIT_ACTIONS.mfaDisable, requestId: getRequestId(c) },
      async () => {
        const now = clock.now()
        const updated = await editOperator(operators, operatorId, (fresh) => {
          if (!isIssuedAfterCutoff(fresh.credentials, current.record.tokenIssuedAt)) return null
          return {
            operator: { ...touched(fresh.operator, now), mfaEnrolled: false },
            credentials: {
              ...withoutSecondFactor(fresh.credentials),
              sessionsValidAfter: nextCutoff(fresh.credentials, now),
            },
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

  async function removeTotp(c: ApiContext): Promise<Response> {
    const stored = await requireActingOperator(runtime, c)
    const mfaRequired = config.mfa === 'required'
    const without = (credentials: OperatorCredentials): OperatorCredentials => {
      if (credentials.totp === undefined) throw new ApiError('invalid_state')
      const { totp: _totp, totpCandidate: _candidate, ...rest } = credentials
      requireLeftoverFactor(rest, mfaRequired)
      return rest
    }
    without(stored.credentials)
    await changeSecondFactor(
      runtime,
      c,
      { actor: operatorActor(stored.operator), action: AUDIT_ACTIONS.totpRemove, requestId: getRequestId(c) },
      without,
    )
    return noContent(c)
  }

  return [
    { method: 'POST', path: '/v1/admin/auth/mfa/enroll', access: enrolling, handler: enroll },
    { method: 'POST', path: '/v1/admin/auth/mfa/confirm', access: enrolling, body: 'json', handler: confirm },
    {
      method: 'POST',
      path: '/v1/admin/auth/mfa/recovery-codes',
      access: requireOperator('any', { reauth: true }),
      handler: regenerateRecoveryCodes,
    },
    {
      method: 'POST',
      path: '/v1/admin/auth/mfa/disable',
      access: requireOperator('any', { reauth: true }),
      handler: disable,
    },
    {
      method: 'DELETE',
      path: '/v1/admin/auth/mfa/totp',
      access: requireOperator('any', { reauth: true }),
      handler: removeTotp,
    },
  ]
}
