import {
  MAX_PASSKEYS,
  PASSKEY_ALGORITHMS,
  PASSKEY_CHALLENGE_BYTES,
  PASSKEY_TIMEOUT_MS,
  PASSKEY_TRANSPORTS,
  PASSKEY_USER_HANDLE_BYTES,
  base64UrlDecode,
  base64UrlEncode,
  formatRecoveryCode,
  formatTimestamp,
  generateRecoveryCodes,
  hashRecoveryCode,
  passkeyIdSchema,
  passkeyRegistrationRequestSchema,
  sha256Hex,
  verifyPasskeyRegistration,
} from '@ayumi-cx/core'
import type {
  Passkey,
  PasskeyCreationOptions,
  PasskeyRegistration,
  PasskeyRequestOptions,
  RegistrationResponseJSON,
} from '@ayumi-cx/core'
import type { ApiContext } from '../../kernel/http/context.js'
import { getRequestId } from '../../kernel/http/context.js'
import { ApiError, validationFailed } from '../../kernel/http/errors.js'
import { json, noContent, parseBody, parseParam } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { createId } from '../../kernel/ports/random.js'
import { requireOperator } from '../../kernel/security/access.js'
import type { OperatorCredentials, StoredOperator, StoredPasskey } from '../../storage/operators.js'
import type { SessionChallenge } from '../../storage/sessions.js'
import { AUDIT_ACTIONS, operatorActor } from './audit.js'
import type { AuditChange } from './audit.js'
import {
  editOperator,
  hasSecondFactor,
  isIssuedAfterCutoff,
  nextCutoff,
  passkeysOf,
  touched,
  withTrustedDevice,
  withoutSecondFactor,
} from './operator-state.js'
import { isUsableChallenge, relyingParty } from './second-factor.js'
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

export const PASSKEY_RECOVERY_RANDOM_BYTES = 100
export const RELYING_PARTY_NAME = 'Ayumi'
const KNOWN_TRANSPORTS: readonly string[] = PASSKEY_TRANSPORTS

type CredentialsEdit = (credentials: OperatorCredentials) => OperatorCredentials

export function passkeyView(passkey: StoredPasskey): Passkey {
  return {
    id: passkey.id,
    name: passkey.name,
    createdAt: formatTimestamp(passkey.createdAt),
    ...(passkey.lastUsedAt === undefined ? {} : { lastUsedAt: formatTimestamp(passkey.lastUsedAt) }),
    backedUp: passkey.backedUp,
  }
}

function descriptors(credentials: OperatorCredentials): PasskeyRequestOptions['allowCredentials'] {
  return passkeysOf(credentials).map((passkey) => ({
    type: 'public-key' as const,
    id: passkey.credentialId,
    ...(passkey.transports.length > 0 ? { transports: [...passkey.transports] } : {}),
  }))
}

function keptTransports(transports: readonly string[] | undefined): StoredPasskey['transports'] {
  const kept = (transports ?? []).filter((transport) => KNOWN_TRANSPORTS.includes(transport))
  return [...new Set(kept)] as StoredPasskey['transports']
}

// A change of second factor made with a full session (SEC-04): the acting session is re-issued and every
// other session of the operator ends, in the change that the audit entry announces.
export async function changeSecondFactor(
  runtime: AuthRuntime,
  c: ApiContext,
  entry: AuditChange,
  edit: CredentialsEdit,
): Promise<void> {
  const { auditor, sessions, deps } = runtime
  const current = await requireCurrentSession(runtime, c)
  const operatorId = current.record.operatorId
  const session = await auditor.around(entry, async () => {
    const now = deps.clock.now()
    const updated = await editOperator(deps.repositories.operators, operatorId, (fresh) => {
      if (!isIssuedAfterCutoff(fresh.credentials, current.record.tokenIssuedAt)) {
        throw new ApiError('unauthenticated')
      }
      const edited = edit(fresh.credentials)
      const enrolled = hasSecondFactor(edited)
      const credentials = enrolled ? edited : withoutSecondFactor(edited)
      return {
        operator: { ...touched(fresh.operator, now), mfaEnrolled: enrolled },
        credentials: { ...credentials, sessionsValidAfter: nextCutoff(fresh.credentials, now) },
      }
    })
    if (updated === null) throw new ApiError('unauthenticated')
    const reissued = await sessions.reissue(current, updated, { basisMs: now })
    await sessions.revokeAll(operatorId, current.record.sessionId)
    return reissued
  })
  setSessionCookie(runtime, c, session.token)
}

export function requireLeftoverFactor(credentials: OperatorCredentials, mfaRequired: boolean): void {
  if (mfaRequired && !hasSecondFactor(credentials)) throw new ApiError('invalid_state')
}

interface Registration {
  readonly session: IssuedSession
  readonly device: NewDevice | null
}

interface RecoveryCodes {
  readonly codes: string[]
  readonly hashes: string[]
}

export function passkeyRoutes(runtime: AuthRuntime): RouteDefinition[] {
  const { deps, auditor, sessions } = runtime
  const { clock, config, random } = deps
  const { operators } = deps.repositories
  const enrolling = requireOperator('any', { states: ['pending_enrollment', 'full'], reauth: true })

  async function newChallenge(
    current: CurrentSession,
    purpose: SessionChallenge['purpose'],
  ): Promise<string> {
    const bytes = random.bytes(PASSKEY_CHALLENGE_BYTES)
    const challenge = { hash: await sha256Hex(bytes), purpose, expiresAt: clock.now() + PASSKEY_TIMEOUT_MS }
    await sessions.storeChallenge(current, challenge)
    return base64UrlEncode(bytes)
  }

  async function userHandle(stored: StoredOperator): Promise<string> {
    const existing = stored.credentials.passkeyUserHandle
    if (existing !== undefined) return existing
    const created = base64UrlEncode(random.bytes(PASSKEY_USER_HANDLE_BYTES))
    const updated = await editOperator(operators, stored.operator.id, (fresh) => {
      if (fresh.credentials.passkeyUserHandle !== undefined) return fresh
      return {
        operator: touched(fresh.operator, clock.now()),
        credentials: { ...fresh.credentials, passkeyUserHandle: created },
      }
    })
    const handle = updated?.credentials.passkeyUserHandle
    if (handle === undefined) throw new ApiError('unauthenticated')
    return handle
  }

  async function registrationOptions(c: ApiContext): Promise<Response> {
    const current = await requireCurrentSession(runtime, c)
    const stored = await requireActingOperator(runtime, c)
    if (passkeysOf(stored.credentials).length >= MAX_PASSKEYS) throw new ApiError('limit_exceeded')
    const handle = await userHandle(stored)
    const rp = relyingParty(config)
    const { email, displayName } = stored.operator
    const publicKey: PasskeyCreationOptions = {
      rp: { id: rp.id, name: `${RELYING_PARTY_NAME} ${config.env}` },
      user: { id: handle, name: email, displayName: displayName === '' ? email : displayName },
      challenge: await newChallenge(current, 'registration'),
      pubKeyCredParams: PASSKEY_ALGORITHMS.map((alg) => ({ type: 'public-key' as const, alg })),
      timeout: PASSKEY_TIMEOUT_MS,
      excludeCredentials: descriptors(stored.credentials),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
      attestation: 'none',
    }
    return json(c, { publicKey })
  }

  async function authenticationOptions(c: ApiContext): Promise<Response> {
    const current = await requireCurrentSession(runtime, c)
    const stored = await requireActingOperator(runtime, c)
    const allowCredentials = descriptors(stored.credentials)
    if (allowCredentials.length === 0) throw new ApiError('invalid_state')
    const publicKey: PasskeyRequestOptions = {
      challenge: await newChallenge(current, 'authentication'),
      timeout: PASSKEY_TIMEOUT_MS,
      rpId: relyingParty(config).id,
      userVerification: 'preferred',
      allowCredentials,
    }
    return json(c, { publicKey })
  }

  async function verifyCredential(
    credential: RegistrationResponseJSON,
    challenge: SessionChallenge | null,
  ): Promise<PasskeyRegistration> {
    const refused = validationFailed('credential', 'was not accepted')
    if (!isUsableChallenge(challenge, 'registration', clock.now())) throw refused
    const rawId = base64UrlDecode(credential.rawId)
    const clientDataJSON = base64UrlDecode(credential.response.clientDataJSON)
    const attestationObject = base64UrlDecode(credential.response.attestationObject)
    if (rawId === null || clientDataJSON === null || attestationObject === null) throw refused
    const result = await verifyPasskeyRegistration({
      relyingParty: relyingParty(config),
      challengeHash: challenge.hash,
      rawId,
      clientDataJSON,
      attestationObject,
    })
    if (!result.ok) throw refused
    return result
  }

  function assertRoomFor(credentials: OperatorCredentials, credentialId: string): void {
    const passkeys = passkeysOf(credentials)
    if (passkeys.some((passkey) => passkey.credentialId === credentialId))
      throw new ApiError('already_exists')
    if (passkeys.length >= MAX_PASSKEYS) throw new ApiError('limit_exceeded')
  }

  async function newRecoveryCodes(): Promise<RecoveryCodes> {
    const codes = generateRecoveryCodes(random.bytes(PASSKEY_RECOVERY_RANDOM_BYTES))
    return { codes, hashes: await Promise.all(codes.map((code) => hashRecoveryCode(code))) }
  }

  async function store(
    c: ApiContext,
    current: CurrentSession,
    stored: StoredOperator,
    passkey: StoredPasskey,
    recovery: RecoveryCodes | null,
  ): Promise<Registration> {
    const completesSignIn = current.record.state === 'pending_enrollment'
    const presented = await deviceHash(runtime, c)
    const issued: { device: NewDevice | null } = { device: null }
    const now = clock.now()
    const updated = await editOperator(operators, stored.operator.id, async (fresh) => {
      const { credentials } = fresh
      const unchanged =
        credentials.passkeyUserHandle === stored.credentials.passkeyUserHandle &&
        hasSecondFactor(credentials) === (recovery === null) &&
        isIssuedAfterCutoff(credentials, current.record.tokenIssuedAt)
      if (!unchanged) throw new ApiError('invalid_state')
      assertRoomFor(credentials, passkey.credentialId)
      const next: OperatorCredentials = {
        ...credentials,
        passkeys: [...passkeysOf(credentials), passkey],
        recoveryCodeHashes: recovery === null ? credentials.recoveryCodeHashes : recovery.hashes,
        sessionsValidAfter: nextCutoff(credentials, now),
      }
      const needsDevice = completesSignIn && !isTrustedDevice(runtime, fresh, presented)
      issued.device = needsDevice ? await newDevice(runtime) : null
      return {
        operator: {
          ...touched(fresh.operator, now),
          mfaEnrolled: true,
          ...(completesSignIn ? { lastLoginAt: formatTimestamp(now) } : {}),
        },
        credentials: issued.device === null ? next : withTrustedDevice(next, issued.device.hash, now),
      }
    })
    if (updated === null) throw new ApiError('unauthenticated')
    const session = await sessions.reissue(current, updated, {
      state: 'full',
      basisMs: now,
      ...(completesSignIn ? { authenticatedAt: now } : {}),
    })
    await sessions.revokeAll(stored.operator.id, current.record.sessionId)
    return { session, device: issued.device }
  }

  async function register(c: ApiContext): Promise<Response> {
    const { name, credential } = parseBody(c, passkeyRegistrationRequestSchema)
    const current = await requireCurrentSession(runtime, c)
    const stored = await requireActingOperator(runtime, c)
    const taken = await sessions.takeChallenge(current)
    if (taken === null) throw new ApiError('unauthenticated')
    const verified = await verifyCredential(credential, taken.challenge)
    const credentialId = base64UrlEncode(verified.credentialId)
    assertRoomFor(stored.credentials, credentialId)
    const recovery = hasSecondFactor(stored.credentials) ? null : await newRecoveryCodes()
    const passkey: StoredPasskey = {
      id: createId('pk', clock, random),
      name,
      credentialId,
      publicKey: verified.publicKey.jwk,
      alg: verified.publicKey.alg,
      signCount: verified.signCount,
      transports: keptTransports(credential.response.transports),
      backupEligible: verified.flags.backupEligible,
      backedUp: verified.flags.backedUp,
      createdAt: clock.now(),
    }
    const actor = operatorActor(stored.operator)
    const requestId = getRequestId(c)
    const change = (): Promise<Registration> => store(c, taken, stored, passkey, recovery)
    const registration = await auditor.around(
      {
        actor,
        action: AUDIT_ACTIONS.passkeyRegister,
        target: { type: 'passkey', id: passkey.id, label: name },
        requestId,
      },
      () =>
        current.record.state === 'pending_enrollment'
          ? auditor.around({ actor, action: AUDIT_ACTIONS.signIn, requestId }, change)
          : change(),
    )
    setSessionCookie(runtime, c, registration.session.token)
    if (registration.device !== null) setDeviceCookie(runtime, c, registration.device.token)
    return json(c, {
      state: 'full',
      passkey: passkeyView(passkey),
      ...(recovery === null ? {} : { recoveryCodes: recovery.codes.map((code) => formatRecoveryCode(code)) }),
    })
  }

  async function list(c: ApiContext): Promise<Response> {
    const stored = await requireActingOperator(runtime, c)
    return json(c, { items: passkeysOf(stored.credentials).map(passkeyView) })
  }

  async function remove(c: ApiContext): Promise<Response> {
    const passkeyId = parseParam(c, 'id', passkeyIdSchema)
    const stored = await requireActingOperator(runtime, c)
    const passkey = passkeysOf(stored.credentials).find((entry) => entry.id === passkeyId)
    if (passkey === undefined) throw new ApiError('not_found')
    const mfaRequired = config.mfa === 'required'
    const without = (credentials: OperatorCredentials): OperatorCredentials => {
      const kept = passkeysOf(credentials).filter((entry) => entry.id !== passkeyId)
      if (kept.length === passkeysOf(credentials).length) throw new ApiError('not_found')
      const next = { ...credentials, passkeys: kept }
      requireLeftoverFactor(next, mfaRequired)
      return next
    }
    without(stored.credentials)
    await changeSecondFactor(
      runtime,
      c,
      {
        actor: operatorActor(stored.operator),
        action: AUDIT_ACTIONS.passkeyDelete,
        target: { type: 'passkey', id: passkey.id, label: passkey.name },
        requestId: getRequestId(c),
      },
      without,
    )
    return noContent(c)
  }

  return [
    {
      method: 'POST',
      path: '/v1/admin/auth/passkeys/registration-options',
      access: enrolling,
      handler: registrationOptions,
    },
    { method: 'POST', path: '/v1/admin/auth/passkeys', access: enrolling, body: 'json', handler: register },
    {
      method: 'POST',
      path: '/v1/admin/auth/passkeys/authentication-options',
      access: requireOperator('any', { states: ['pending_mfa', 'full'] }),
      handler: authenticationOptions,
    },
    { method: 'GET', path: '/v1/admin/auth/passkeys', access: requireOperator('any'), handler: list },
    {
      method: 'DELETE',
      path: '/v1/admin/auth/passkeys/:id',
      access: requireOperator('any', { reauth: true }),
      handler: remove,
    },
  ]
}
