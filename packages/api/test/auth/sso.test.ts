import { base64UrlEncode, hashSecretToken, metaResponseSchema, sha256 } from '@ayumi-cx/core'
import type { AuditEntry } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { IssuerRefusedError } from '../../src/kernel/ports/identity-issuer.js'
import { cookieName } from '../../src/kernel/security/cookies.js'
import {
  TEST_PASSWORD,
  cookieLine,
  cookieValue,
  createAuthTestApplication,
  createFakePasswordHasher,
  describeSession,
  nextTestAddress,
  nextTotpCode,
  seedOperator,
  sessionCookieName,
  submitPassword,
} from '../support/auth.js'
import type { AuthTestApplication } from '../support/auth.js'
import {
  TEST_CLIENT_ID,
  TEST_CLIENT_SECRET,
  TEST_ISSUER,
  createFakeIdentityIssuer,
  createSigningKey,
  idTokenClaims,
  signToken,
  unavailableIssuer,
} from '../support/oidc.js'
import type { FakeIdentityIssuer } from '../support/oidc.js'

const START = '/v1/admin/auth/sso/start'
const CALLBACK = '/v1/admin/auth/sso/callback'
const signingKey = await createSigningKey('ES256', 'ec-1')

interface SsoTest {
  readonly test: AuthTestApplication
  readonly issuer: FakeIdentityIssuer
}

interface Flow {
  readonly cookie: string
  readonly state: string
  readonly nonce: string
  readonly challenge: string
  readonly url: URL
}

async function ssoApplication(
  options: { mfa?: 'required' | 'optional'; environment?: Record<string, string> } = {},
): Promise<SsoTest> {
  const issuer = createFakeIdentityIssuer([signingKey.published])
  const test = await createAuthTestApplication({
    mfa: options.mfa ?? 'optional',
    hasher: createFakePasswordHasher(),
    environment: {
      AYUMI_OIDC_ISSUER: TEST_ISSUER,
      AYUMI_OIDC_CLIENT_ID: TEST_CLIENT_ID,
      ...options.environment,
    },
    secrets: { oidcClientSecret: TEST_CLIENT_SECRET },
    identityIssuer: issuer,
  })
  return { test, issuer }
}

function flowCookieName(test: AuthTestApplication): string {
  return cookieName(test.config, 'sso')
}

async function startFlow(test: AuthTestApplication, address = nextTestAddress()): Promise<Flow> {
  test.clock.advance(6000)
  const response = await test.anonymous().post(START, undefined, { bindings: { socketAddress: address } })
  expect(response.status).toBe(200)
  const { authorizationUrl } = (await response.json()) as { authorizationUrl: string }
  const url = new URL(authorizationUrl)
  const value = cookieValue(response, flowCookieName(test)) ?? ''
  return {
    cookie: `${flowCookieName(test)}=${value}`,
    state: url.searchParams.get('state') ?? '',
    nonce: url.searchParams.get('nonce') ?? '',
    challenge: url.searchParams.get('code_challenge') ?? '',
    url,
  }
}

function answerWith(sso: SsoTest, flow: Flow, overrides: Record<string, unknown> = {}): void {
  sso.issuer.answer(() => signToken(signingKey, idTokenClaims(sso.test.clock.now(), flow.nonce, overrides)))
}

async function callback(
  test: AuthTestApplication,
  body: { code: string; state: string },
  options: { cookie?: string | null; address?: string } = {},
): Promise<Response> {
  test.clock.advance(6000)
  const cookie = options.cookie ?? null
  return test.anonymous().post(CALLBACK, body, {
    headers: cookie === null ? {} : { Cookie: cookie },
    bindings: { socketAddress: options.address ?? nextTestAddress() },
  })
}

async function complete(sso: SsoTest, flow: Flow, address?: string): Promise<Response> {
  return callback(
    sso.test,
    { code: 'code-0001', state: flow.state },
    {
      cookie: flow.cookie,
      ...(address === undefined ? {} : { address }),
    },
  )
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.clone().json()) as { error: { code: string } }).error.code
}

async function storedSession(test: AuthTestApplication, token: string) {
  const hash = await hashSecretToken(token)
  const found = hash === null ? null : await test.deps.repositories.sessions.find(hash)
  if (found === null) throw new Error('the session is not stored')
  return found.value
}

async function signInEntries(test: AuthTestApplication): Promise<AuditEntry[]> {
  return (await test.deps.auditLog.list({ action: 'auth.sign_in' }, { limit: 100 })).items
}

describe('single sign-on when it is not configured', () => {
  it('answers 404 and the meta response says it is off', async () => {
    const test = await createAuthTestApplication()
    expect(await errorCode(await test.anonymous().post(START))).toBe('not_found')
    expect((await callback(test, { code: 'c', state: 'a'.repeat(43) })).status).toBe(404)
    const meta = metaResponseSchema.parse(await (await test.request('/v1/admin/meta')).json())
    expect(meta).toMatchObject({ singleSignOn: 'off', passwordSignIn: 'on' })
  })
})

describe('POST /v1/admin/auth/sso/start', () => {
  it('answers the authorization address and a short flow cookie without reading storage', async () => {
    const { test } = await ssoApplication()
    const response = await test.anonymous().post(START)
    expect(response.status).toBe(200)
    expect(test.store.calls).toEqual([])
    expect(cookieLine(response, 'ayumi_sso')).toMatch(
      /^ayumi_sso=[A-Za-z0-9_-]{96}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=600$/,
    )
    const { authorizationUrl } = (await response.json()) as { authorizationUrl: string }
    const url = new URL(authorizationUrl)
    expect(`${url.origin}${url.pathname}`).toBe(`${TEST_ISSUER}/authorize`)
    expect(Object.fromEntries(url.searchParams)).toEqual({
      tenant: 'main',
      response_type: 'code',
      client_id: TEST_CLIENT_ID,
      redirect_uri: `${test.config.publicUrl}/admin/`,
      scope: 'openid email',
      state: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) as unknown,
      nonce: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) as unknown,
      code_challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) as unknown,
      code_challenge_method: 'S256',
    })
    const meta = metaResponseSchema.parse(await (await test.request('/v1/admin/meta')).json())
    expect(meta).toMatchObject({ singleSignOn: 'on', passwordSignIn: 'on' })
  })

  it('answers 503 while the issuer cannot be read', async () => {
    const { test, issuer } = await ssoApplication()
    issuer.fail(unavailableIssuer())
    const response = await test.anonymous().post(START)
    expect(response.status).toBe(503)
    expect(cookieLine(response, 'ayumi_sso')).toBeNull()
  })

  it('refuses a request from another origin (SEC-05)', async () => {
    const { test } = await ssoApplication()
    const response = await test.request(START, {
      method: 'POST',
      headers: { Origin: 'https://evil.example.org' },
    })
    expect(response.status).toBe(403)
  })
})

describe('POST /v1/admin/auth/sso/callback', () => {
  it('signs in an active operator without a second factor, not counting as recent authentication', async () => {
    const sso = await ssoApplication()
    const owner = await seedOperator(sso.test, { email: 'owner@example.com' })
    const flow = await startFlow(sso.test)
    answerWith(sso, flow, { email: 'Owner@Example.com' })
    const response = await complete(sso, flow)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ state: 'full' })
    expect(cookieLine(response, 'ayumi_sso')).toBe('ayumi_sso=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0')
    const [redemption] = sso.issuer.redemptions
    expect(redemption).toMatchObject({
      code: 'code-0001',
      redirectUri: `${sso.test.config.publicUrl}/admin/`,
    })
    expect(base64UrlEncode(await sha256(redemption?.codeVerifier ?? ''))).toBe(flow.challenge)
    const token = cookieValue(response, sessionCookieName(sso.test)) ?? ''
    const session = await describeSession(sso.test, token)
    expect(session).toMatchObject({ state: 'full', operatorId: owner.operator.id })
    expect((await storedSession(sso.test, token)).authenticatedAt).toBeNull()
    const entries = await signInEntries(sso.test)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ outcome: 'success', details: { method: 'sso' } })
    expect(JSON.stringify(sso.test.logs)).not.toContain('code-0001')
    expect(JSON.stringify(sso.test.logs)).not.toContain(flow.nonce)
  })

  it('asks for the enrolled second factor and then counts as recent authentication', async () => {
    const sso = await ssoApplication()
    const owner = await seedOperator(sso.test, { email: 'owner@example.com', secondFactor: true })
    const flow = await startFlow(sso.test)
    answerWith(sso, flow)
    const response = await complete(sso, flow)
    expect(await response.json()).toEqual({ state: 'pending_mfa' })
    const pending = await describeSession(sso.test, cookieValue(response, sessionCookieName(sso.test)) ?? '')
    const code = await nextTotpCode(sso.test, owner.totpSecret ?? '')
    const verified = await sso.test.operator(pending).post('/v1/admin/auth/mfa/verify', { code })
    expect(verified.status).toBe(200)
    const token = cookieValue(verified, sessionCookieName(sso.test)) ?? ''
    expect((await storedSession(sso.test, token)).authenticatedAt).toBe(sso.test.clock.now())
    expect((await signInEntries(sso.test))[0]).toMatchObject({ details: { method: 'totp' } })
  })

  it('asks for enrollment when the environment requires a second factor', async () => {
    const sso = await ssoApplication({ mfa: 'required' })
    await seedOperator(sso.test, { email: 'owner@example.com' })
    const flow = await startFlow(sso.test)
    answerWith(sso, flow)
    expect(await (await complete(sso, flow)).json()).toEqual({ state: 'pending_enrollment' })
  })

  it.each([
    ['no flow cookie', (flow: Flow) => ({ state: flow.state, cookie: null })],
    ['a state that does not match', (flow: Flow) => ({ state: 'b'.repeat(43), cookie: flow.cookie })],
    [
      'a changed flow cookie',
      (flow: Flow) => ({ state: flow.state, cookie: `${flow.cookie.slice(0, -2)}AA` }),
    ],
    ['two flow cookies', (flow: Flow) => ({ state: flow.state, cookie: `${flow.cookie}; ${flow.cookie}` })],
  ])('refuses %s before redeeming the code', async (_name, pick) => {
    const sso = await ssoApplication()
    await seedOperator(sso.test, { email: 'owner@example.com' })
    const flow = await startFlow(sso.test)
    answerWith(sso, flow)
    const { state, cookie } = pick(flow)
    const response = await callback(sso.test, { code: 'code-0001', state }, { cookie })
    expect(await errorCode(response)).toBe('unauthenticated')
    expect(cookieLine(response, 'ayumi_sso')).toContain('Max-Age=0')
    expect(sso.issuer.redemptions).toEqual([])
  })

  it('refuses a flow cookie older than ten minutes', async () => {
    const sso = await ssoApplication()
    await seedOperator(sso.test, { email: 'owner@example.com' })
    const flow = await startFlow(sso.test)
    answerWith(sso, flow)
    sso.test.clock.advance(600_000)
    expect((await complete(sso, flow)).status).toBe(401)
    expect(sso.issuer.redemptions).toEqual([])
  })

  it('refuses a callback that is sent again with the same cookie and state', async () => {
    const sso = await ssoApplication()
    await seedOperator(sso.test, { email: 'owner@example.com' })
    const flow = await startFlow(sso.test)
    answerWith(sso, flow)
    expect((await complete(sso, flow)).status).toBe(200)
    expect((await complete(sso, flow)).status).toBe(401)
  })

  it.each([
    ['an unverified e-mail address', 'owner@example.com', { email_verified: false }],
    ['another nonce', 'owner@example.com', { nonce: 'another-nonce' }],
    ['another audience', 'owner@example.com', { aud: 'another-client' }],
    ['another issuer', 'owner@example.com', { iss: 'https://id.example.org' }],
    ['an expired token', 'owner@example.com', { exp: 1 }],
    ['an unknown operator', 'nobody@example.com', { email: 'nobody@example.com' }],
  ])('refuses %s', async (_name, email, overrides) => {
    const sso = await ssoApplication()
    await seedOperator(sso.test, { email: 'owner@example.com' })
    const flow = await startFlow(sso.test)
    answerWith(sso, flow, { email, ...overrides })
    const response = await complete(sso, flow)
    expect(await errorCode(response)).toBe('unauthenticated')
    expect(cookieValue(response, sessionCookieName(sso.test))).toBeNull()
    expect(await signInEntries(sso.test)).toEqual([])
  })

  it('refuses a disabled operator and an address outside the allowed domains', async () => {
    const sso = await ssoApplication({ environment: { AYUMI_OIDC_ALLOWED_DOMAINS: 'corp.example.com' } })
    await seedOperator(sso.test, { email: 'owner@example.com' })
    await seedOperator(sso.test, { email: 'gone@corp.example.com', status: 'disabled' })
    await seedOperator(sso.test, { email: 'kept@corp.example.com' })
    for (const [email, status] of [
      ['owner@example.com', 401],
      ['gone@corp.example.com', 401],
      ['kept@corp.example.com', 200],
    ] as const) {
      const flow = await startFlow(sso.test)
      answerWith(sso, flow, { email })
      expect((await complete(sso, flow)).status).toBe(status)
    }
  })

  it('refuses a code that the issuer does not accept', async () => {
    const sso = await ssoApplication()
    await seedOperator(sso.test, { email: 'owner@example.com' })
    const flow = await startFlow(sso.test)
    sso.issuer.answer(() => Promise.reject(new IssuerRefusedError()))
    expect(await errorCode(await complete(sso, flow))).toBe('unauthenticated')
  })

  it('answers 503 and takes the count back while the issuer cannot be reached', async () => {
    const sso = await ssoApplication()
    await seedOperator(sso.test, { email: 'owner@example.com' })
    const address = nextTestAddress()
    const flow = await startFlow(sso.test, address)
    sso.issuer.fail(unavailableIssuer())
    const response = await complete(sso, flow, address)
    expect(response.status).toBe(503)
    expect(cookieLine(response, 'ayumi_sso')).toContain('Max-Age=0')
    expect(await sso.test.deps.repositories.throttles.count('login_address', address)).toBe(0)
  })

  it('counts refusals per address and blocks the twenty-first attempt (SEC-02)', async () => {
    const sso = await ssoApplication()
    const address = nextTestAddress()
    for (let attempt = 0; attempt < 20; attempt += 1) {
      expect((await callback(sso.test, { code: 'c', state: 'a'.repeat(43) }, { address })).status).toBe(401)
    }
    const blocked = await callback(sso.test, { code: 'c', state: 'a'.repeat(43) }, { address })
    expect(blocked.status).toBe(429)
    expect(cookieLine(blocked, 'ayumi_sso')).toContain('Max-Age=0')
  })

  it('blocks an operator whose pair counter is exhausted even with a valid token', async () => {
    const sso = await ssoApplication()
    const owner = await seedOperator(sso.test, { email: 'owner@example.com' })
    const address = nextTestAddress()
    for (let attempt = 0; attempt < 5; attempt += 1) {
      sso.test.clock.advance(6000)
      await submitPassword(sso.test, owner.email, 'wrong-password-value', { address })
    }
    const flow = await startFlow(sso.test, address)
    answerWith(sso, flow)
    expect((await complete(sso, flow, address)).status).toBe(429)
  })
})

describe('password sign-in switch (SEC-28)', () => {
  it('refuses every password but the recovery owner one while password sign-in is off', async () => {
    const sso = await ssoApplication({
      environment: { AYUMI_PASSWORD_SIGN_IN: 'off', AYUMI_RECOVERY_OWNER_EMAIL: 'rescue@example.com' },
    })
    const owner = await seedOperator(sso.test, { email: 'owner@example.com' })
    const rescue = await seedOperator(sso.test, { email: 'rescue@example.com' })
    const refused = await submitPassword(sso.test, owner.email, TEST_PASSWORD)
    expect(refused.response.status).toBe(401)
    expect((sso.test.hasher as ReturnType<typeof createFakePasswordHasher>).calls).toEqual([
      'hash',
      'hash',
      'dummy',
    ])
    expect((await submitPassword(sso.test, rescue.email, TEST_PASSWORD)).state).toBe('full')
    const meta = metaResponseSchema.parse(await (await sso.test.request('/v1/admin/meta')).json())
    expect(meta).toMatchObject({ singleSignOn: 'on', passwordSignIn: 'off' })
    const flow = await startFlow(sso.test)
    answerWith(sso, flow)
    expect((await complete(sso, flow)).status).toBe(200)
  })
})
