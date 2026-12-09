import {
  base64UrlEncode,
  hashSecretToken,
  passkeyRegistrationResponseSchema,
  passkeysResponseSchema,
} from '@ayumi-cx/core'
import type { AuditEntry, AuthenticationResponseJSON, PasskeyRequestOptions } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { hasSecondFactor, withoutSecondFactor } from '../../src/modules/auth/operator-state.js'
import {
  TEST_PASSWORD,
  cookieValue,
  createAuthTestApplication,
  describeSession,
  deviceCookieName,
  nextTotpCode,
  seedOperator,
  sessionCookieName,
  signInOperator,
  submitPassword,
} from '../support/auth.js'
import type { AuthSession, AuthTestApplication, SeededOperator } from '../support/auth.js'
import {
  createCredential,
  createFakeAuthenticator,
  creationOptions,
  getAssertion,
  requestOptions,
} from '../support/passkeys.js'
import type { CeremonyOverrides, FakeAlgorithm, FakeAuthenticator } from '../support/passkeys.js'

const REGISTRATION_OPTIONS = '/v1/admin/auth/passkeys/registration-options'
const AUTHENTICATION_OPTIONS = '/v1/admin/auth/passkeys/authentication-options'
const PASSKEYS = '/v1/admin/auth/passkeys'
const VERIFY = '/v1/admin/auth/mfa/verify'
const REAUTH = '/v1/admin/auth/reauth'
const TOTP = '/v1/admin/auth/mfa/totp'
const DISABLE = '/v1/admin/auth/mfa/disable'
const RECOVERY = '/v1/admin/auth/mfa/recovery-codes'
const SESSION = '/v1/admin/auth/session'
const ELEVEN_MINUTES = 660_000

async function errorCode(response: Response): Promise<string> {
  return ((await response.clone().json()) as { error: { code: string } }).error.code
}

async function failure(response: Response): Promise<[number, string]> {
  return [response.status, await errorCode(response)]
}

async function auditEntries(test: AuthTestApplication, action: string): Promise<AuditEntry[]> {
  return (await test.deps.auditLog.list({ action }, { limit: 100 })).items
}

async function pendingSession(test: AuthTestApplication, operator: SeededOperator): Promise<AuthSession> {
  const step = await submitPassword(test, operator.email, TEST_PASSWORD)
  if (step.token === null) throw new Error(`sign-in failed with ${String(step.response.status)}`)
  return describeSession(test, step.token, step.device)
}

async function followed(
  test: AuthTestApplication,
  session: AuthSession,
  response: Response,
): Promise<AuthSession> {
  const token = cookieValue(response, sessionCookieName(test)) ?? session.token
  const device = cookieValue(response, deviceCookieName(test)) ?? session.device
  return describeSession(test, token, device)
}

interface Enrollment {
  readonly response: Response
  readonly session: AuthSession
}

async function registerPasskey(
  test: AuthTestApplication,
  session: AuthSession,
  authenticator: FakeAuthenticator,
  overrides: CeremonyOverrides = {},
  name = 'Laptop',
): Promise<Enrollment> {
  const options = await creationOptions(await test.operator(session).post(REGISTRATION_OPTIONS))
  const credential = await createCredential(authenticator, options, overrides)
  const response = await test.operator(session).post(PASSKEYS, { name, credential })
  return { response, session: response.status === 200 ? await followed(test, session, response) : session }
}

async function userHandle(test: AuthTestApplication, operator: SeededOperator): Promise<string | null> {
  const stored = await test.deps.repositories.operators.get(operator.operator.id)
  return stored?.credentials.passkeyUserHandle ?? null
}

interface PasskeyOperator {
  readonly test: AuthTestApplication
  readonly operator: SeededOperator
  readonly authenticator: FakeAuthenticator
  readonly session: AuthSession
  readonly recoveryCodes: string[]
}

async function passkeyOperator(
  options: { alg?: FakeAlgorithm; mfa?: 'required' | 'optional'; totp?: boolean } = {},
): Promise<PasskeyOperator> {
  const test = await createAuthTestApplication({ mfa: options.mfa ?? 'required' })
  const operator = await seedOperator(test, { secondFactor: options.totp === true })
  const authenticator = await createFakeAuthenticator(options.alg)
  const start =
    options.totp === true || options.mfa === 'optional'
      ? await signInOperator(test, operator)
      : await pendingSession(test, operator)
  const { response, session } = await registerPasskey(test, start, authenticator)
  if (response.status !== 200) throw new Error(`registration failed with ${String(response.status)}`)
  const body = passkeyRegistrationResponseSchema.parse(await response.json())
  return { test, operator, authenticator, session, recoveryCodes: body.recoveryCodes ?? [] }
}

async function passkeyProof(
  test: AuthTestApplication,
  session: AuthSession,
  operator: SeededOperator,
  authenticator: FakeAuthenticator,
  overrides: CeremonyOverrides = {},
): Promise<AuthenticationResponseJSON> {
  const options = await requestOptions(await test.operator(session).post(AUTHENTICATION_OPTIONS))
  return getAssertion(authenticator, options, await userHandle(test, operator), overrides)
}

async function verifyWithPasskey(
  subject: PasskeyOperator,
  overrides: CeremonyOverrides = {},
  pending?: AuthSession,
): Promise<{ pending: AuthSession; response: Response }> {
  const { test, operator, authenticator } = subject
  const session = pending ?? (await pendingSession(test, operator))
  const passkey = await passkeyProof(test, session, operator, authenticator, overrides)
  return { pending: session, response: await test.operator(session).post(VERIFY, { passkey }) }
}

describe('passkey enrollment while the second factor is required', () => {
  it.each<FakeAlgorithm>([-7, -8, -257])(
    'SEC-29: completes the sign-in with a passkey of algorithm %i and shows recovery codes once',
    async (alg) => {
      const { test, operator, session, recoveryCodes } = await passkeyOperator({ alg })
      expect(session.state).toBe('full')
      expect(recoveryCodes).toHaveLength(10)
      const stored = await test.deps.repositories.operators.get(operator.operator.id)
      expect(stored?.operator.mfaEnrolled).toBe(true)
      expect(stored?.operator.lastLoginAt).toBeDefined()
      expect(stored?.credentials.recoveryCodeHashes).toHaveLength(10)
      const passkey = stored?.credentials.passkeys?.[0]
      expect(passkey?.alg).toBe(alg)
      expect(passkey?.transports).toEqual(['internal', 'hybrid'])
      expect(passkey?.name).toBe('Laptop')
      const described = (await (await test.operator(session).get(SESSION)).json()) as {
        operator: { secondFactors: unknown }
        reauthUntil?: string
      }
      expect(described.operator.secondFactors).toEqual({ totp: false, passkeys: 1 })
      expect(described.reauthUntil).toBeDefined()
      const registered = await auditEntries(test, 'auth.passkey.register')
      expect(registered.map((entry) => entry.target)).toEqual([
        { type: 'passkey', id: passkey?.id, label: 'Laptop' },
      ])
      expect((await auditEntries(test, 'auth.sign_in')).map((entry) => entry.details)).toEqual([undefined])
    },
  )

  it('offers the options of SEC-29 with a stable user handle and the registered credentials excluded', async () => {
    const { test, operator, session, authenticator } = await passkeyOperator()
    const first = await creationOptions(await test.operator(session).post(REGISTRATION_OPTIONS))
    const second = await creationOptions(await test.operator(session).post(REGISTRATION_OPTIONS))
    expect(first.rp).toEqual({ id: 'localhost', name: `Ayumi ${test.config.env}` })
    expect(first.user).toEqual({
      id: await userHandle(test, operator),
      name: operator.email,
      displayName: operator.operator.displayName,
    })
    expect(second.user.id).toBe(first.user.id)
    expect(second.challenge).not.toBe(first.challenge)
    expect(first.pubKeyCredParams.map((parameter) => parameter.alg)).toEqual([-7, -8, -257])
    expect(first.excludeCredentials).toEqual([
      {
        type: 'public-key',
        id: base64UrlEncode(authenticator.credentialId),
        transports: ['internal', 'hybrid'],
      },
    ])
    expect(first.attestation).toBe('none')
    expect(first.timeout).toBe(300_000)
    const record = await test.deps.repositories.sessions.find((await hashSecretToken(session.token)) ?? '')
    expect(record?.value.challenge?.purpose).toBe('registration')
    expect(record?.value.challenge?.hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('refuses an eleventh passkey', async () => {
    const { test, session } = await passkeyOperator()
    let current = session
    for (let index = 0; index < 9; index += 1) {
      const added = await registerPasskey(
        test,
        current,
        await createFakeAuthenticator(),
        {},
        `Key ${String(index)}`,
      )
      expect(added.response.status).toBe(200)
      current = added.session
    }
    const list = passkeysResponseSchema.parse(await (await test.operator(current).get(PASSKEYS)).json())
    expect(list.items).toHaveLength(10)
    expect(await failure(await test.operator(current).post(REGISTRATION_OPTIONS))).toEqual([
      409,
      'limit_exceeded',
    ])
  })

  it.each<[string, CeremonyOverrides]>([
    ['another origin', { origin: 'http://localhost:9999' }],
    ['the type of an authentication', { type: 'webauthn.get' }],
    ['another challenge', { challenge: base64UrlEncode(new Uint8Array(32)) }],
    ['another relying party', { rpId: 'example.com' }],
    ['no user presence', { flags: 0x40 }],
    ['another raw id', { rawId: base64UrlEncode(new Uint8Array(32).fill(7)) }],
  ])(
    'SEC-29: refuses a registration with %s as a validation failure and keeps the session pending',
    async (_name, overrides) => {
      const test = await createAuthTestApplication({ mfa: 'required' })
      const operator = await seedOperator(test)
      const session = await pendingSession(test, operator)
      const { response } = await registerPasskey(test, session, await createFakeAuthenticator(), overrides)
      expect(await failure(response)).toEqual([400, 'validation_failed'])
      const body = (await response.json()) as { error: { details: { path: string }[] } }
      expect(body.error.details.map((detail) => detail.path)).toEqual(['credential'])
      const stored = await test.deps.repositories.operators.get(operator.operator.id)
      expect(stored?.credentials.passkeys ?? []).toEqual([])
      expect((await describeSession(test, session.token)).state).toBe('pending_enrollment')
    },
  )

  it('SEC-29: allows one attempt per challenge and refuses an expired or missing challenge', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const operator = await seedOperator(test)
    const session = await pendingSession(test, operator)
    const authenticator = await createFakeAuthenticator()
    const options = await creationOptions(await test.operator(session).post(REGISTRATION_OPTIONS))
    const bad = await createCredential(authenticator, options, { origin: 'http://localhost:1' })
    expect((await test.operator(session).post(PASSKEYS, { name: 'Key', credential: bad })).status).toBe(400)
    const good = await createCredential(authenticator, options)
    expect(
      await failure(await test.operator(session).post(PASSKEYS, { name: 'Key', credential: good })),
    ).toEqual([400, 'validation_failed'])
    const later = await creationOptions(await test.operator(session).post(REGISTRATION_OPTIONS))
    test.clock.advance(300_000)
    const expired = await createCredential(authenticator, later)
    expect((await test.operator(session).post(PASSKEYS, { name: 'Key', credential: expired })).status).toBe(
      400,
    )
    const missing = await createCredential(authenticator, later)
    expect((await test.operator(session).post(PASSKEYS, { name: 'Key', credential: missing })).status).toBe(
      400,
    )
  })

  it('refuses a registration answered with the challenge of an authentication', async () => {
    const { test, operator, authenticator } = await passkeyOperator()
    const pending = await pendingSession(test, operator)
    const request = await requestOptions(await test.operator(pending).post(AUTHENTICATION_OPTIONS))
    const fullSession = await signInOperatorWithPasskey(test, operator, authenticator)
    const forged = await createCredential(await createFakeAuthenticator(), {
      ...(await creationOptions(await test.operator(fullSession).post(REGISTRATION_OPTIONS))),
      challenge: request.challenge,
    })
    expect(
      (await test.operator(fullSession).post(PASSKEYS, { name: 'Key', credential: forged })).status,
    ).toBe(400)
  })

  it('refuses a credential id that the operator already has', async () => {
    const { test, session, authenticator } = await passkeyOperator()
    const again = await registerPasskey(test, session, authenticator)
    expect(await failure(again.response)).toEqual([409, 'already_exists'])
  })

  it('validates the body', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const operator = await seedOperator(test)
    const session = await pendingSession(test, operator)
    const options = await creationOptions(await test.operator(session).post(REGISTRATION_OPTIONS))
    const credential = await createCredential(await createFakeAuthenticator(), options)
    for (const body of [
      {},
      { name: 'Key' },
      { name: '', credential },
      { name: 'x'.repeat(65), credential },
      { name: 'a\u0000b', credential },
      { name: 'Key', credential, extra: 1 },
      { name: 'Key', credential: { ...credential, extra: 1 } },
      { name: 'Key', credential: { ...credential, id: 'A'.repeat(43) } },
    ]) {
      expect(await failure(await test.operator(session).post(PASSKEYS, body))).toEqual([
        400,
        'validation_failed',
      ])
    }
  })
})

async function signInOperatorWithPasskey(
  test: AuthTestApplication,
  operator: SeededOperator,
  authenticator: FakeAuthenticator,
): Promise<AuthSession> {
  const pending = await pendingSession(test, operator)
  const passkey = await passkeyProof(test, pending, operator, authenticator)
  const response = await test.operator(pending).post(VERIFY, { passkey })
  if (response.status !== 200) throw new Error(`verification failed with ${String(response.status)}`)
  return followed(test, pending, response)
}

describe('sign-in with a passkey', () => {
  it('SEC-29: completes the second step, stores the counter and records the method', async () => {
    const subject = await passkeyOperator()
    const { test, operator } = subject
    const { pending, response } = await verifyWithPasskey(subject)
    expect(pending.state).toBe('pending_mfa')
    expect([response.status, await response.json()]).toEqual([200, { state: 'full' }])
    const session = await followed(test, pending, response)
    expect(session.state).toBe('full')
    const stored = await test.deps.repositories.operators.get(operator.operator.id)
    expect(stored?.credentials.passkeys?.[0]?.signCount).toBe(1)
    expect(stored?.credentials.passkeys?.[0]?.lastUsedAt).toBe(test.clock.now())
    const entries = await auditEntries(test, 'auth.sign_in')
    expect(entries.map((entry) => entry.details)).toContainEqual({ method: 'passkey' })
    const list = passkeysResponseSchema.parse(await (await test.operator(session).get(PASSKEYS)).json())
    expect(list.items[0]?.lastUsedAt).toBeDefined()
  })

  it('offers the operator passkeys for authentication', async () => {
    const { test, operator, authenticator } = await passkeyOperator()
    const pending = await pendingSession(test, operator)
    const options: PasskeyRequestOptions = await requestOptions(
      await test.operator(pending).post(AUTHENTICATION_OPTIONS),
    )
    expect(options).toEqual({
      challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      timeout: 300_000,
      rpId: 'localhost',
      userVerification: 'preferred',
      allowCredentials: [
        {
          type: 'public-key',
          id: base64UrlEncode(authenticator.credentialId),
          transports: ['internal', 'hybrid'],
        },
      ],
    })
  })

  it('answers 409 for authentication options without passkeys', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const operator = await seedOperator(test, { secondFactor: true })
    const pending = await pendingSession(test, operator)
    expect(await failure(await test.operator(pending).post(AUTHENTICATION_OPTIONS))).toEqual([
      409,
      'invalid_state',
    ])
  })

  it.each<[string, CeremonyOverrides]>([
    ['another origin', { origin: 'https://attacker.example.org' }],
    ['the type of a registration', { type: 'webauthn.create' }],
    ['another challenge', { challenge: base64UrlEncode(new Uint8Array(32)) }],
    ['another relying party', { rpId: 'example.org' }],
    ['no user presence', { flags: 0x04 }],
    ['an unknown credential', { rawId: base64UrlEncode(new Uint8Array(32).fill(9)) }],
    ['a counter that does not grow', { signCount: 0 }],
    ['a bad signature', { corruptSignature: true }],
    ['a foreign user handle', { userHandle: base64UrlEncode(new Uint8Array(32).fill(1)) }],
  ])('SEC-29: refuses %s and counts it as a second-factor failure', async (_name, overrides) => {
    const subject = await passkeyOperator()
    const { test, operator } = subject
    await verifyWithPasskey(subject)
    const { pending, response } = await verifyWithPasskey(subject, overrides)
    expect(await failure(response)).toEqual([401, 'unauthenticated'])
    const counted = await test.deps.repositories.sessions.find((await hashSecretToken(pending.token)) ?? '')
    expect(counted?.value.failures).toBe(1)
    expect(counted?.value.challenge).toBeUndefined()
    const stored = await test.deps.repositories.operators.get(operator.operator.id)
    expect(stored?.credentials.passkeys?.[0]?.signCount).toBe(1)
  })

  it('accepts an assertion without a user handle', async () => {
    const subject = await passkeyOperator()
    const { response } = await verifyWithPasskey(subject, { userHandle: null })
    expect(response.status).toBe(200)
  })

  it('SEC-29: refuses a replayed assertion because the challenge was used', async () => {
    const subject = await passkeyOperator()
    const { test, operator, authenticator } = subject
    const pending = await pendingSession(test, operator)
    const passkey = await passkeyProof(test, pending, operator, authenticator)
    const other = await pendingSession(test, operator)
    expect(await failure(await test.operator(other).post(VERIFY, { passkey }))).toEqual([
      401,
      'unauthenticated',
    ])
    expect((await test.operator(pending).post(VERIFY, { passkey })).status).toBe(200)
    const again = await pendingSession(test, operator)
    await test.operator(again).post(AUTHENTICATION_OPTIONS)
    expect(await failure(await test.operator(again).post(VERIFY, { passkey }))).toEqual([
      401,
      'unauthenticated',
    ])
  })

  it('refuses an assertion without options and after the challenge expired', async () => {
    const subject = await passkeyOperator()
    const { test, operator, authenticator } = subject
    const pending = await pendingSession(test, operator)
    const passkey = await getAssertion(
      authenticator,
      { challenge: base64UrlEncode(new Uint8Array(32)), rpId: 'localhost' },
      await userHandle(test, operator),
    )
    expect((await test.operator(pending).post(VERIFY, { passkey })).status).toBe(401)
    const late = await pendingSession(test, operator)
    const proof = await passkeyProof(test, late, operator, authenticator)
    test.clock.advance(300_000)
    expect((await test.operator(late).post(VERIFY, { passkey: proof })).status).toBe(401)
  })

  it('SEC-02: revokes the pending session after five failed passkeys and blocks the account after ten', async () => {
    const subject = await passkeyOperator()
    const { test, operator } = subject
    const first = await pendingSession(test, operator)
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { response } = await verifyWithPasskey(subject, { corruptSignature: true }, first)
      expect(response.status).toBe(401)
    }
    expect((await test.operator(first).get(SESSION)).status).toBe(401)
    const blocks = await auditEntries(test, 'auth.block')
    expect(blocks.map((entry) => entry.details)).toEqual([{ counter: 'mfa_session' }])
    const second = await pendingSession(test, operator)
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await verifyWithPasskey(subject, { corruptSignature: true }, second)
    }
    const third = await pendingSession(test, operator)
    const { response } = await verifyWithPasskey(subject, {}, third)
    expect(await failure(response)).toEqual([429, 'rate_limited'])
  })

  it('accepts a recovery code from an operator who has only passkeys', async () => {
    const { test, operator, recoveryCodes } = await passkeyOperator()
    const pending = await pendingSession(test, operator)
    expect((await test.operator(pending).post(VERIFY, { code: recoveryCodes[0] })).status).toBe(200)
    const other = await pendingSession(test, operator)
    expect((await test.operator(other).post(VERIFY, { code: '123456' })).status).toBe(401)
  })

  it('takes a code or a passkey, never both', async () => {
    const subject = await passkeyOperator()
    const { test, operator, authenticator } = subject
    const pending = await pendingSession(test, operator)
    const passkey = await passkeyProof(test, pending, operator, authenticator)
    expect(await failure(await test.operator(pending).post(VERIFY, { code: '123456', passkey }))).toEqual([
      400,
      'validation_failed',
    ])
  })
})

describe('re-authentication with a passkey', () => {
  it('SEC-06: accepts the password with a passkey and records the method', async () => {
    const subject = await passkeyOperator()
    const { test, operator, authenticator } = subject
    test.clock.advance(ELEVEN_MINUTES)
    const session = await signInOperatorWithPasskey(test, operator, authenticator)
    test.clock.advance(ELEVEN_MINUTES)
    const passkeyId = (await test.deps.repositories.operators.get(operator.operator.id))?.credentials
      .passkeys?.[0]?.id
    expect(await failure(await test.operator(session).delete(`${PASSKEYS}/${passkeyId ?? ''}`))).toEqual([
      403,
      'reauth_required',
    ])
    const passkey = await passkeyProof(test, session, operator, authenticator)
    const response = await test.operator(session).post(REAUTH, { password: TEST_PASSWORD, passkey })
    expect(response.status).toBe(200)
    const entries = await auditEntries(test, 'auth.reauth')
    expect(entries.map((entry) => entry.details)).toContainEqual({ method: 'passkey' })
    const renewed = await followed(test, session, response)
    expect((await test.operator(renewed).post(REGISTRATION_OPTIONS)).status).toBe(200)
  })

  it('refuses a wrong password with a valid passkey, a missing proof and a passkey without a challenge', async () => {
    const subject = await passkeyOperator()
    const { test, operator, authenticator, session } = subject
    const passkey = await passkeyProof(test, session, operator, authenticator)
    expect(
      await failure(await test.operator(session).post(REAUTH, { password: 'wrong-password-1', passkey })),
    ).toEqual([401, 'unauthenticated'])
    expect(await failure(await test.operator(session).post(REAUTH, { password: TEST_PASSWORD }))).toEqual([
      400,
      'validation_failed',
    ])
    expect(
      await failure(await test.operator(session).post(REAUTH, { password: TEST_PASSWORD, passkey })),
    ).toEqual([401, 'unauthenticated'])
  })
})

describe('managing passkeys and the authenticator app', () => {
  it('lists passkeys with their names, times and backup state', async () => {
    const { test, session } = await passkeyOperator()
    const list = passkeysResponseSchema.parse(await (await test.operator(session).get(PASSKEYS)).json())
    expect(list.items).toEqual([
      {
        id: expect.stringMatching(/^pk_/),
        name: 'Laptop',
        createdAt: expect.any(String),
        backedUp: false,
      },
    ])
  })

  it('deletes a passkey, ends the other sessions and records it', async () => {
    const { test, operator, session, authenticator } = await passkeyOperator()
    const added = await registerPasskey(test, session, await createFakeAuthenticator(), {}, 'Phone')
    const other = await signInOperatorWithPasskey(test, operator, authenticator)
    const list = passkeysResponseSchema.parse(await (await test.operator(added.session).get(PASSKEYS)).json())
    const phone = list.items.find((item) => item.name === 'Phone')
    const response = await test.operator(added.session).delete(`${PASSKEYS}/${phone?.id ?? ''}`)
    expect(response.status).toBe(204)
    expect((await test.operator(other).get(SESSION)).status).toBe(401)
    const renewed = await followed(test, added.session, response)
    expect(renewed.state).toBe('full')
    const entries = await auditEntries(test, 'auth.passkey.delete')
    expect(entries.map((entry) => entry.target)).toEqual([{ type: 'passkey', id: phone?.id, label: 'Phone' }])
    expect(await failure(await test.operator(renewed).delete(`${PASSKEYS}/${phone?.id ?? ''}`))).toEqual([
      404,
      'not_found',
    ])
    expect(await failure(await test.operator(renewed).delete(`${PASSKEYS}/not-an-id`))).toEqual([
      400,
      'validation_failed',
    ])
  })

  it('refuses to delete the last second factor while it is required', async () => {
    const { test, session } = await passkeyOperator()
    const list = passkeysResponseSchema.parse(await (await test.operator(session).get(PASSKEYS)).json())
    expect(
      await failure(await test.operator(session).delete(`${PASSKEYS}/${list.items[0]?.id ?? ''}`)),
    ).toEqual([409, 'invalid_state'])
  })

  it('removes the recovery codes and the user handle with the last factor while the second factor is optional', async () => {
    const { test, operator, session } = await passkeyOperator({ mfa: 'optional' })
    const list = passkeysResponseSchema.parse(await (await test.operator(session).get(PASSKEYS)).json())
    const response = await test.operator(session).delete(`${PASSKEYS}/${list.items[0]?.id ?? ''}`)
    expect(response.status).toBe(204)
    const stored = await test.deps.repositories.operators.get(operator.operator.id)
    expect(stored?.operator.mfaEnrolled).toBe(false)
    expect(stored?.credentials.passkeys).toBeUndefined()
    expect(stored?.credentials.passkeyUserHandle).toBeUndefined()
    expect(stored?.credentials.recoveryCodeHashes).toEqual([])
    expect((await followed(test, session, response)).state).toBe('full')
  })

  it('adds a passkey next to the authenticator app without new recovery codes and ends other sessions', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const operator = await seedOperator(test, { secondFactor: true })
    const session = await signInOperator(test, operator)
    const other = await signInOperator(test, operator)
    const { response, session: renewed } = await registerPasskey(
      test,
      session,
      await createFakeAuthenticator(),
    )
    const body = passkeyRegistrationResponseSchema.parse(await response.json())
    expect(body.recoveryCodes).toBeUndefined()
    expect((await test.operator(other).get(SESSION)).status).toBe(401)
    expect(renewed.state).toBe('full')
    const stored = await test.deps.repositories.operators.get(operator.operator.id)
    expect(stored?.credentials.recoveryCodeHashes).toHaveLength(10)
    expect((await test.operator(renewed).post(VERIFY, { code: '123456' })).status).toBe(409)
  })

  it('needs recent authentication to register with a full session', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const operator = await seedOperator(test, { secondFactor: true })
    const session = await signInOperator(test, operator)
    test.clock.advance(ELEVEN_MINUTES)
    expect(await failure(await test.operator(session).post(REGISTRATION_OPTIONS))).toEqual([
      403,
      'reauth_required',
    ])
    expect(await failure(await test.operator(session).post(PASSKEYS, {}))).toEqual([403, 'reauth_required'])
  })

  it('DELETE /auth/mfa/totp: removes the authenticator app while a passkey remains', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const operator = await seedOperator(test, { secondFactor: true })
    const session = await signInOperator(test, operator)
    expect(await failure(await test.operator(session).delete(TOTP))).toEqual([409, 'invalid_state'])
    const { session: renewed } = await registerPasskey(test, session, await createFakeAuthenticator())
    const response = await test.operator(renewed).delete(TOTP)
    expect(response.status).toBe(204)
    const stored = await test.deps.repositories.operators.get(operator.operator.id)
    expect(stored?.credentials.totp).toBeUndefined()
    expect(stored?.credentials.recoveryCodeHashes).toHaveLength(10)
    expect(stored?.operator.mfaEnrolled).toBe(true)
    expect(await auditEntries(test, 'auth.mfa.totp.remove')).toHaveLength(1)
    const after = await followed(test, renewed, response)
    expect(await failure(await test.operator(after).delete(TOTP))).toEqual([409, 'invalid_state'])
  })

  it('DELETE /auth/mfa/totp: removes the last factor only while the second factor is optional', async () => {
    const test = await createAuthTestApplication({ mfa: 'optional' })
    const operator = await seedOperator(test, { secondFactor: true })
    const session = await signInOperator(test, operator)
    const response = await test.operator(session).delete(TOTP)
    expect(response.status).toBe(204)
    const stored = await test.deps.repositories.operators.get(operator.operator.id)
    expect(stored?.operator.mfaEnrolled).toBe(false)
    expect(stored?.credentials.recoveryCodeHashes).toEqual([])
  })

  it('POST /auth/mfa/disable removes every passkey too', async () => {
    const { test, operator, session } = await passkeyOperator({ mfa: 'optional' })
    expect((await test.operator(session).post(DISABLE)).status).toBe(204)
    const stored = await test.deps.repositories.operators.get(operator.operator.id)
    expect(stored?.credentials.passkeys).toBeUndefined()
    expect(stored?.credentials.passkeyUserHandle).toBeUndefined()
    expect(stored?.operator.mfaEnrolled).toBe(false)
  })

  it('regenerates recovery codes for an operator with passkeys only', async () => {
    const { test, session } = await passkeyOperator()
    const response = await test.operator(session).post(RECOVERY)
    expect(response.status).toBe(200)
  })

  it('a passkey operator can still set up the authenticator app', async () => {
    const { test, session } = await passkeyOperator()
    const enrolled = await test.operator(session).post('/v1/admin/auth/mfa/enroll')
    const { secret } = (await enrolled.json()) as { secret: string }
    const confirmed = await test.operator(session).post('/v1/admin/auth/mfa/confirm', {
      code: await nextTotpCode(test, secret),
    })
    expect(confirmed.status).toBe(200)
    const renewed = await followed(test, session, confirmed)
    const described = (await (await test.operator(renewed).get(SESSION)).json()) as {
      operator: { secondFactors: unknown }
    }
    expect(described.operator.secondFactors).toEqual({ totp: true, passkeys: 1 })
  })
})

describe('withoutSecondFactor', () => {
  it('SEC-07, SEC-08: a reset or an owner recovery removes the passkeys and the user handle as well', async () => {
    const { test, operator } = await passkeyOperator({ totp: true })
    const stored = await test.deps.repositories.operators.get(operator.operator.id)
    if (stored === null) throw new Error('the operator is gone')
    expect(stored.credentials.passkeys).toHaveLength(1)
    const cleared = withoutSecondFactor(stored.credentials)
    expect(cleared.passkeys).toBeUndefined()
    expect(cleared.passkeyUserHandle).toBeUndefined()
    expect(cleared.totp).toBeUndefined()
    expect(cleared.recoveryCodeHashes).toEqual([])
    expect(hasSecondFactor(cleared)).toBe(false)
  })
})
