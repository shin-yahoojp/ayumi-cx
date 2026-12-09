import { metaResponseSchema } from '@ayumi-cx/core'
import type { AuditEntry } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { HASHING_RETRY_AFTER_SECONDS } from '../../src/modules/auth/hashing.js'
import type { PasswordHasher } from '../../src/modules/auth/hashing.js'
import {
  TEST_PASSWORD,
  cookieLine,
  createAuthTestApplication,
  describeSession,
  deviceCookieName,
  enrollSecondFactor,
  fakePasswordHash,
  nextTestAddress,
  nextTotpCode,
  seedOperator,
  sessionCookieName,
  signInOperator,
  submitPassword,
} from '../support/auth.js'
import type { AuthTestApplication } from '../support/auth.js'

const LOGIN = '/v1/admin/auth/login'
const WINDOW_MS = 900_000

interface ErrorBody {
  error: { code: string; message: string; requestId: string; details?: unknown }
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.clone().json()) as ErrorBody).error.code
}

async function auditEntries(test: AuthTestApplication, action?: string): Promise<AuditEntry[]> {
  const result = await test.deps.auditLog.list(action === undefined ? {} : { action }, { limit: 100 })
  return result.items
}

async function failOnce(test: AuthTestApplication, email: string, address: string): Promise<Response> {
  test.clock.advance(6000)
  return (await submitPassword(test, email, 'wrong-password-value', { address })).response
}

describe('GET /v1/admin/meta', () => {
  it('describes the environment without authentication', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const response = await test.request('/v1/admin/meta')
    expect(response.status).toBe(200)
    expect(metaResponseSchema.parse(await response.json())).toEqual({
      environment: 'test',
      kind: 'test',
      version: '0.1.6',
      timezone: test.config.timezone,
      mfa: 'required',
      approval: 'required',
      singleSignOn: 'off',
      passwordSignIn: 'on',
      push: 'off',
    })
    expect(test.store.calls).toEqual([])
  })
})

describe('sign-in state machine', () => {
  it('second factor optional and not enrolled: the password completes the sign-in', async () => {
    const test = await createAuthTestApplication({ mfa: 'optional' })
    const owner = await seedOperator(test, { email: 'owner@example.com' })
    const step = await submitPassword(test, owner.email, TEST_PASSWORD)
    expect(step.response.status).toBe(200)
    expect(await step.response.json()).toEqual({ state: 'full' })
    expect(cookieLine(step.response, sessionCookieName(test))).toMatch(
      /^ayumi_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict$/,
    )
    expect(cookieLine(step.response, deviceCookieName(test))).toMatch(
      /^ayumi_device=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=7776000$/,
    )
    const session = await describeSession(test, step.token ?? '', step.device)
    expect(session.state).toBe('full')
    expect(session.operatorId).toBe(owner.operator.id)
    const stored = await test.deps.repositories.operators.get(owner.operator.id)
    expect(stored?.operator.lastLoginAt).toBe('2026-12-01T00:00:00.000Z')
    expect(stored?.credentials.trustedDevices).toHaveLength(1)
    const entries = await auditEntries(test, 'auth.sign_in')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      actor: { type: 'operator', id: owner.operator.id, label: 'owner@example.com' },
      outcome: 'success',
    })
    expect(entries[0]?.details).toBeUndefined()
  })

  it('names the cookies with the host prefix and Secure outside a loopback public URL', async () => {
    const test = await createAuthTestApplication({
      environment: {
        AYUMI_CLOUD: 'aws',
        AYUMI_REGION: 'eu-central-1',
        AYUMI_PUBLIC_URL: 'https://ayumi.example.com',
        AYUMI_STORAGE: 'dynamodb',
        AYUMI_DYNAMODB_TABLE: 'ayumi-test',
        AYUMI_ALLOWED_ORIGINS: 'https://shop.example.com',
      },
    })
    const owner = await seedOperator(test)
    const step = await submitPassword(test, owner.email, TEST_PASSWORD)
    expect(step.response.status).toBe(200)
    expect(cookieLine(step.response, '__Host-ayumi_session')).toMatch(
      /^__Host-ayumi_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Secure$/,
    )
    expect(cookieLine(step.response, '__Host-ayumi_device')).toMatch(
      /^__Host-ayumi_device=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Secure; Max-Age=7776000$/,
    )
  })

  it('second factor optional and enrolled: the password gives a pending session that reaches only its endpoints', async () => {
    const test = await createAuthTestApplication({ mfa: 'optional' })
    const owner = await seedOperator(test, { secondFactor: true })
    const step = await submitPassword(test, owner.email, TEST_PASSWORD)
    expect(await step.response.json()).toEqual({ state: 'pending_mfa' })
    expect(cookieLine(step.response, deviceCookieName(test))).toBeNull()
    const pending = await describeSession(test, step.token ?? '')
    expect(pending.state).toBe('pending_mfa')
    const client = test.operator(pending)
    for (const [method, path] of [
      ['GET', '/v1/admin/auth/sessions'],
      ['GET', '/v1/admin/operators'],
      ['POST', '/v1/admin/auth/mfa/enroll'],
      ['POST', '/v1/admin/auth/reauth'],
      ['POST', '/v1/admin/auth/password'],
    ] as const) {
      const refused = await client.request(method, path, method === 'GET' ? undefined : {})
      expect([refused.status, await errorCode(refused)]).toEqual([403, 'mfa_required'])
    }
    expect(await auditEntries(test, 'auth.sign_in')).toHaveLength(0)
    const code = await nextTotpCode(test, owner.totpSecret ?? '')
    const verified = await client.post('/v1/admin/auth/mfa/verify', { code })
    expect(verified.status).toBe(200)
    expect(await verified.json()).toEqual({ state: 'full' })
    const token = cookieLine(verified, sessionCookieName(test))?.split(';')[0]?.split('=')[1] ?? ''
    expect(token).not.toBe(pending.token)
    const full = await describeSession(test, token)
    expect(full.state).toBe('full')
    expect(full.sessionId).toBe(pending.sessionId)
    expect(full.csrf).toBe(pending.csrf)
    expect(
      (await test.request('/v1/admin/auth/session', { headers: { Cookie: pending.cookie } })).status,
    ).toBe(401)
    const entries = await auditEntries(test, 'auth.sign_in')
    expect(entries).toHaveLength(1)
    expect(entries[0]?.details).toEqual({ method: 'totp' })
    expect(cookieLine(verified, deviceCookieName(test))).not.toBeNull()
  })

  it('second factor required and enrolled: the same two steps', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await signInOperator(test, owner)
    expect(session.state).toBe('full')
    expect((await test.operator(session).get('/v1/admin/auth/sessions')).status).toBe(200)
  })

  it('second factor required and not enrolled: enrollment is forced before anything else', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test)
    const step = await submitPassword(test, owner.email, TEST_PASSWORD)
    expect(await step.response.json()).toEqual({ state: 'pending_enrollment' })
    expect(cookieLine(step.response, deviceCookieName(test))).toBeNull()
    const pending = await describeSession(test, step.token ?? '')
    const client = test.operator(pending)
    for (const [method, path] of [
      ['GET', '/v1/admin/auth/sessions'],
      ['GET', '/v1/admin/audit-logs'],
      ['POST', '/v1/admin/auth/mfa/verify'],
      ['POST', '/v1/admin/auth/mfa/recovery-codes'],
    ] as const) {
      const refused = await client.request(method, path, method === 'GET' ? undefined : { code: '123456' })
      expect([refused.status, await errorCode(refused)]).toEqual([403, 'mfa_enrollment_required'])
    }
    const described = await client.get('/v1/admin/auth/session')
    expect(((await described.json()) as { permissions: string[] }).permissions).toEqual([])
    const enrolled = await enrollSecondFactor(test, pending)
    expect(enrolled.session.state).toBe('full')
    expect(enrolled.session.sessionId).toBe(pending.sessionId)
    expect(enrolled.recoveryCodes).toHaveLength(10)
    expect(enrolled.session.device).not.toBeNull()
    const stored = await test.deps.repositories.operators.get(owner.operator.id)
    expect(stored?.operator.mfaEnrolled).toBe(true)
    expect(stored?.operator.lastLoginAt).toBeDefined()
    expect(stored?.credentials.totpCandidate).toBeUndefined()
    expect(stored?.credentials.recoveryCodeHashes).toHaveLength(10)
    expect((await auditEntries(test, 'auth.sign_in')).map((entry) => entry.outcome)).toEqual(['success'])
    expect((await auditEntries(test, 'auth.mfa.enroll')).map((entry) => entry.details)).toEqual([
      { replaced: false },
    ])
    expect((await test.operator(enrolled.session).get('/v1/admin/operators')).status).toBe(200)
    const again = await signInOperator(test, { ...owner, totpSecret: enrolled.secret })
    expect(again.state).toBe('full')
  })

  it('second factor switched off by the operator in optional mode: the password is enough again', async () => {
    const test = await createAuthTestApplication({ mfa: 'optional' })
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await signInOperator(test, owner)
    const disabled = await test.operator(session).post('/v1/admin/auth/mfa/disable')
    expect(disabled.status).toBe(204)
    const step = await submitPassword(test, owner.email, TEST_PASSWORD)
    expect(await step.response.json()).toEqual({ state: 'full' })
  })

  it('ends a pending session after ten minutes', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const step = await submitPassword(test, owner.email, TEST_PASSWORD)
    const pending = await describeSession(test, step.token ?? '')
    test.clock.advance(600_000 - 1)
    expect((await test.operator(pending).get('/v1/admin/auth/session')).status).toBe(200)
    test.clock.advance(1)
    const expired = await test.operator(pending).get('/v1/admin/auth/session')
    expect([expired.status, await errorCode(expired)]).toEqual([401, 'unauthenticated'])
    const code = await nextTotpCode(test, owner.totpSecret ?? '')
    expect((await test.operator(pending).post('/v1/admin/auth/mfa/verify', { code })).status).toBe(401)
  })

  it('refuses a full session whose operator has no second factor once it is required', async () => {
    const store = (await createAuthTestApplication()).store.inner
    const optional = await createAuthTestApplication({ mfa: 'optional', store })
    const owner = await seedOperator(optional)
    const session = await signInOperator(optional, owner)
    expect((await optional.operator(session).get('/v1/admin/auth/session')).status).toBe(200)
    const required = await createAuthTestApplication({ mfa: 'required', store })
    expect((await required.operator(session).get('/v1/admin/auth/session')).status).toBe(401)
  })

  it('validates the body and refuses unknown fields', async () => {
    const test = await createAuthTestApplication()
    for (const body of [
      {},
      { email: 'owner@example.com' },
      { email: 'not-an-address', password: 'x' },
      { email: 'owner@example.com', password: '' },
      { email: 'owner@example.com', password: 'x'.repeat(129) },
      { email: 'owner@example.com', password: TEST_PASSWORD, remember: true },
    ]) {
      test.clock.advance(6000)
      const response = await test.anonymous().post(LOGIN, body)
      expect([response.status, await errorCode(response)]).toEqual([400, 'validation_failed'])
    }
    expect(test.store.calls).toEqual([])
  })

  it('requires the request forgery headers of SEC-05 although it is public', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const body = JSON.stringify({ email: owner.email, password: TEST_PASSWORD })
    const good = { 'Content-Type': 'application/json', Origin: test.config.publicUrl }
    const refused: Record<string, string>[] = [
      { 'Content-Type': 'application/json' },
      { 'Content-Type': 'application/json', Origin: 'https://attacker.example.org' },
      { 'Content-Type': 'text/plain', Origin: test.config.publicUrl },
      { ...good, 'Sec-Fetch-Site': 'cross-site' },
    ]
    for (const headers of refused) {
      const response = await test.request(LOGIN, { method: 'POST', headers, body })
      expect([response.status, await errorCode(response)]).toEqual([403, 'csrf_failed'])
    }
    expect((await test.request(LOGIN, { method: 'POST', headers: good, body })).status).toBe(200)
  })
})

describe('uniform failures (SEC-02)', () => {
  async function observe(
    test: AuthTestApplication,
    email: string,
    password: string,
  ): Promise<{ status: number; body: unknown; cookies: string[]; counts: unknown; hashing: unknown }> {
    test.clock.advance(6000)
    test.store.resetCalls()
    const hasher = test.hasher as PasswordHasher & { calls: string[] }
    hasher.calls.length = 0
    const { response } = await submitPassword(test, email, password)
    const body = (await response.json()) as ErrorBody
    return {
      status: response.status,
      body: { ...body.error, requestId: '' },
      cookies: response.headers.getSetCookie(),
      counts: test.store.counts(),
      hashing: hasher.calls.length,
    }
  }

  it('answers a wrong password, an unknown address, a disabled and an invited operator alike', async () => {
    const test = await createAuthTestApplication()
    const active = await seedOperator(test, { email: 'active@example.com' })
    const disabled = await seedOperator(test, { email: 'disabled@example.com', status: 'disabled' })
    const invited = await seedOperator(test, {
      email: 'invited@example.com',
      status: 'invited',
      password: null,
    })
    await submitPassword(test, 'warm-up@example.com', 'warm-up-password')
    const wrongPassword = await observe(test, active.email, 'wrong-password-value')
    const unknown = await observe(test, 'nobody@example.com', 'wrong-password-value')
    const disabledRight = await observe(test, disabled.email, TEST_PASSWORD)
    const disabledWrong = await observe(test, disabled.email, 'wrong-password-value')
    const notRedeemed = await observe(test, invited.email, TEST_PASSWORD)
    expect(wrongPassword).toEqual({
      status: 401,
      body: { code: 'unauthenticated', message: 'Authentication is required.', requestId: '' },
      cookies: [],
      counts: { get: 8, put: 0, delete: 0, query: 0, increment: 3, batchPut: 0, batchDelete: 0 },
      hashing: 1,
    })
    expect(unknown).toEqual(wrongPassword)
    expect(disabledRight).toEqual(wrongPassword)
    expect(disabledWrong).toEqual(wrongPassword)
    expect(notRedeemed).toEqual(wrongPassword)
    expect(await auditEntries(test)).toEqual([])
  })

  it('runs a dummy derivation when there is no password hash to verify against', async () => {
    const test = await createAuthTestApplication()
    const hasher = test.hasher as PasswordHasher & { calls: string[] }
    await submitPassword(test, 'nobody@example.com', 'some-password')
    expect(hasher.calls).toEqual(['dummy'])
  })

  it('writes the number of failures to the log and never an address, e-mail text or password', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { email: 'careful@example.com' })
    for (let attempt = 0; attempt < 3; attempt += 1) await failOnce(test, owner.email, '203.0.113.77')
    test.clock.advance(60_000)
    await failOnce(test, 'ghost@example.com', '203.0.113.78')
    const counts = test.logs.filter((entry) => entry.event === 'sign_in_failures')
    expect(counts.map((entry) => [entry.failures, entry.blocked])).toEqual([
      [1, 0],
      [3, 0],
    ])
    const text = JSON.stringify(test.logs)
    for (const secret of [
      'careful@example.com',
      'ghost@example.com',
      '203.0.113.7',
      'wrong-password-value',
    ]) {
      expect(text).not.toContain(secret)
    }
  })
})

describe('throttles (SEC-02)', () => {
  it('blocks an account and address pair after five failures, for fifteen minutes', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const address = '203.0.113.10'
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await failOnce(test, owner.email, address)).status).toBe(401)
    }
    test.clock.advance(6000)
    const blocked = await submitPassword(test, owner.email, TEST_PASSWORD, { address })
    expect([blocked.response.status, await errorCode(blocked.response)]).toEqual([429, 'rate_limited'])
    expect(blocked.response.headers.get('Retry-After')).toBe('900')
    const elsewhere = await submitPassword(test, owner.email, TEST_PASSWORD, { address: '203.0.113.11' })
    expect(elsewhere.response.status).toBe(200)
    const other = await seedOperator(test)
    test.clock.advance(6000)
    expect((await submitPassword(test, other.email, TEST_PASSWORD, { address })).response.status).toBe(200)
    test.clock.advance(WINDOW_MS)
    expect((await submitPassword(test, owner.email, TEST_PASSWORD, { address })).response.status).toBe(200)
  })

  it('SEC-02: parallel failures of one account and address check at most five passwords', async () => {
    const test = await createAuthTestApplication()
    const hasher = test.hasher as PasswordHasher & { calls: string[] }
    const owner = await seedOperator(test)
    const address = '203.0.113.40'
    hasher.calls.length = 0
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        submitPassword(test, owner.email, 'wrong-password-value', { address }).then((step) => step.response),
      ),
    )
    expect(hasher.calls.length).toBeLessThanOrEqual(5)
    expect(responses.filter((response) => response.status === 401)).toHaveLength(hasher.calls.length)
    expect(responses.filter((response) => response.status === 429).length).toBeGreaterThanOrEqual(5)
    let status = 401
    while (status === 401) status = (await failOnce(test, owner.email, address)).status
    expect(status).toBe(429)
    expect(hasher.calls).toHaveLength(5)
    test.clock.advance(6000)
    const blocked = await submitPassword(test, owner.email, TEST_PASSWORD, { address })
    expect(blocked.response.status).toBe(429)
  })

  it('SEC-02: a successful sign-in does not count towards the blocks', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const address = '203.0.113.41'
    for (let attempt = 0; attempt < 4; attempt += 1) await failOnce(test, owner.email, address)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      test.clock.advance(6000)
      expect((await submitPassword(test, owner.email, TEST_PASSWORD, { address })).response.status).toBe(200)
    }
    expect((await failOnce(test, owner.email, address)).status).toBe(401)
    expect((await failOnce(test, owner.email, address)).status).toBe(429)
  })

  it('does not hash while a block holds', async () => {
    const test = await createAuthTestApplication()
    const hasher = test.hasher as PasswordHasher & { calls: string[] }
    const owner = await seedOperator(test)
    for (let attempt = 0; attempt < 5; attempt += 1) await failOnce(test, owner.email, '203.0.113.12')
    hasher.calls.length = 0
    test.store.resetCalls()
    expect((await failOnce(test, owner.email, '203.0.113.12')).status).toBe(429)
    expect(hasher.calls).toEqual([])
    expect(test.store.writes()).toBe(0)
  })

  it('records the start of a pair block once per operator, without the address or the e-mail text', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { email: 'target@example.com' })
    for (const address of ['203.0.113.20', '203.0.113.21']) {
      for (let attempt = 0; attempt < 5; attempt += 1) await failOnce(test, owner.email, address)
    }
    for (let attempt = 0; attempt < 5; attempt += 1) await failOnce(test, 'ghost@example.com', '203.0.113.22')
    const blocks = await auditEntries(test, 'auth.block')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({
      actor: { type: 'system', id: 'system', label: 'system' },
      target: { type: 'operator', id: owner.operator.id },
      outcome: 'denied',
      details: { counter: 'account_address' },
    })
    expect(blocks[0]?.target?.label).toBeUndefined()
    const text = JSON.stringify(blocks)
    expect(text).not.toContain('target@example.com')
    expect(text).not.toContain('203.0.113')
    test.clock.advance(WINDOW_MS)
    for (let attempt = 0; attempt < 5; attempt += 1) await failOnce(test, owner.email, '203.0.113.23')
    expect(await auditEntries(test, 'auth.block')).toHaveLength(2)
  })

  it('blocks an address after twenty failures across accounts, without an audit entry', async () => {
    const test = await createAuthTestApplication()
    const address = '203.0.113.30'
    const owner = await seedOperator(test)
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const email = `person${String(Math.floor(attempt / 4))}@example.com`
      expect((await failOnce(test, email, address)).status).toBe(401)
    }
    test.clock.advance(6000)
    const blocked = await submitPassword(test, owner.email, TEST_PASSWORD, { address })
    expect(blocked.response.status).toBe(429)
    expect(blocked.response.headers.get('Retry-After')).toBe('900')
    expect((await submitPassword(test, owner.email, TEST_PASSWORD)).response.status).toBe(200)
    expect(await auditEntries(test, 'auth.block')).toEqual([])
    test.clock.advance(WINDOW_MS)
    expect((await submitPassword(test, owner.email, TEST_PASSWORD, { address })).response.status).toBe(200)
  })

  it('treats requests without a client address as one address', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    for (let attempt = 0; attempt < 20; attempt += 1) {
      test.clock.advance(6000)
      const email = `person${String(Math.floor(attempt / 4))}@example.com`
      const response = await test.anonymous().post(LOGIN, { email, password: 'wrong-password-value' })
      expect(response.status).toBe(401)
    }
    test.clock.advance(6000)
    const blocked = await test.anonymous().post(LOGIN, { email: owner.email, password: TEST_PASSWORD })
    expect(blocked.status).toBe(429)
  })

  async function floodAccount(test: AuthTestApplication, email: string, failures: number): Promise<void> {
    for (let attempt = 0; attempt < failures; attempt += 1) {
      const address = `203.0.${String(120 + Math.floor(attempt / 4))}.9`
      const response = await failOnce(test, email, address)
      expect(response.status).toBe(401)
    }
  }

  it('blocks an account after thirty failures only for browsers without its trusted-device cookie', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { email: 'flooded@example.com' })
    const other = await seedOperator(test)
    const trusted = await signInOperator(test, owner)
    const foreign = await signInOperator(test, other)
    expect(trusted.device).not.toBeNull()
    await floodAccount(test, owner.email, 30)
    test.clock.advance(6000)
    const stranger = await submitPassword(test, owner.email, TEST_PASSWORD)
    expect(stranger.response.status).toBe(429)
    expect(stranger.response.headers.get('Retry-After')).toBe('900')
    const withForeignCookie = await submitPassword(test, owner.email, TEST_PASSWORD, {
      device: foreign.device,
    })
    expect(withForeignCookie.response.status).toBe(429)
    const withCookie = await submitPassword(test, owner.email, TEST_PASSWORD, { device: trusted.device })
    expect(withCookie.response.status).toBe(200)
    expect(cookieLine(withCookie.response, deviceCookieName(test))).toBeNull()
    const blocks = await auditEntries(test, 'auth.block')
    expect(blocks.map((entry) => entry.details)).toEqual([{ counter: 'account' }])
    expect(blocks[0]?.target).toEqual({ type: 'operator', id: owner.operator.id })
    test.clock.advance(WINDOW_MS)
    expect((await submitPassword(test, owner.email, TEST_PASSWORD)).response.status).toBe(200)
  })

  it('SEC-02: a stored trusted-device cookie stops counting after 90 days on the server', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { email: 'aged@example.com' })
    const old = await signInOperator(test, owner)
    expect(old.device).not.toBeNull()
    test.clock.advance(90 * 86_400_000)
    const fresh = await signInOperator(test, owner)
    expect(fresh.device).not.toBeNull()
    expect(fresh.device).not.toBe(old.device)
    const stored = await test.deps.repositories.operators.get(owner.operator.id)
    expect(stored?.credentials.trustedDevices).toHaveLength(1)
    await floodAccount(test, owner.email, 30)
    test.clock.advance(6000)
    const withOldCookie = await submitPassword(test, owner.email, TEST_PASSWORD, { device: old.device })
    expect(withOldCookie.response.status).toBe(429)
    const withFreshCookie = await submitPassword(test, owner.email, TEST_PASSWORD, { device: fresh.device })
    expect(withFreshCookie.response.status).toBe(200)
  })

  it('SEC-02: keeps the account block once a cookie was ever stored, also when it expired or was deleted', async () => {
    const test = await createAuthTestApplication()
    const aged = await seedOperator(test, { email: 'expired@example.com' })
    const cleared = await seedOperator(test, { email: 'cleared@example.com' })
    await signInOperator(test, aged)
    await signInOperator(test, cleared)
    await test.deps.repositories.trustedDevices.clear(cleared.operator.id)
    test.clock.advance(90 * 86_400_000)
    for (const operator of [aged, cleared]) {
      await floodAccount(test, operator.email, 30)
      test.clock.advance(6000)
      expect((await submitPassword(test, operator.email, TEST_PASSWORD)).response.status).toBe(429)
    }
  })

  it('does not count failures of a browser that holds the trusted-device cookie for the account', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const trusted = await signInOperator(test, owner)
    for (let attempt = 0; attempt < 32; attempt += 1) {
      test.clock.advance(6000)
      const address = `203.0.${String(140 + Math.floor(attempt / 4))}.9`
      const step = await submitPassword(test, owner.email, 'wrong-password-value', {
        address,
        device: trusted.device,
      })
      expect(step.response.status).toBe(401)
    }
    expect((await submitPassword(test, owner.email, TEST_PASSWORD)).response.status).toBe(200)
  })

  it('does not apply the account block while the operator has no stored cookie at all', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    await floodAccount(test, owner.email, 31)
    test.clock.advance(6000)
    expect((await submitPassword(test, owner.email, TEST_PASSWORD)).response.status).toBe(200)
    expect(await auditEntries(test, 'auth.block')).toEqual([])
  })

  it('applies the account block to an unknown address, so it reads like an account with cookies', async () => {
    const test = await createAuthTestApplication()
    await floodAccount(test, 'nobody@example.com', 30)
    test.clock.advance(6000)
    const response = (await submitPassword(test, 'nobody@example.com', 'wrong-password-value')).response
    expect(response.status).toBe(429)
    expect(await auditEntries(test, 'auth.block')).toEqual([])
  })

  it('limits each address in memory before any storage access (burst 10, one per 6 seconds)', async () => {
    const test = await createAuthTestApplication()
    const address = '203.0.113.40'
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const email = `burst${String(attempt)}@example.com`
      expect((await submitPassword(test, email, 'wrong-password-value', { address })).response.status).toBe(
        401,
      )
    }
    test.store.resetCalls()
    const limited = await submitPassword(test, 'burst@example.com', 'wrong-password-value', { address })
    expect([limited.response.status, await errorCode(limited.response)]).toEqual([429, 'rate_limited'])
    expect(limited.response.headers.get('Retry-After')).toBe('6')
    expect(test.store.calls).toEqual([])
    const invalid = await test
      .anonymous()
      .post(LOGIN, { nonsense: true }, { bindings: { socketAddress: address } })
    expect(invalid.status).toBe(429)
    const inspect = await test
      .anonymous()
      .post(
        '/v1/admin/auth/token/inspect',
        { token: 'A'.repeat(43) },
        { bindings: { socketAddress: address } },
      )
    expect(inspect.status).toBe(429)
    const redeem = await test
      .anonymous()
      .post(
        '/v1/admin/auth/token/redeem',
        { token: 'A'.repeat(43), password: TEST_PASSWORD },
        { bindings: { socketAddress: address } },
      )
    expect(redeem.status).toBe(429)
    expect(test.store.calls).toEqual([])
    const elsewhere = await submitPassword(test, 'burst@example.com', 'wrong-password-value')
    expect(elsewhere.response.status).toBe(401)
    test.clock.advance(6000)
    const later = await submitPassword(test, 'later@example.com', 'wrong-password-value', { address })
    expect(later.response.status).toBe(401)
  })
})

async function turns(count: number): Promise<void> {
  for (let turn = 0; turn < count; turn += 1) await new Promise((resolve) => setImmediate(resolve))
}

describe('hashing queue under overload (SEC-01)', () => {
  it('answers 429 with Retry-After once one derivation runs and eight wait', async () => {
    const releases: (() => void)[] = []
    const hasher: PasswordHasher = {
      hash: (password) => Promise.resolve(fakePasswordHash(password)),
      verify: (password, hash) =>
        new Promise<boolean>((resolve) => {
          releases.push(() => {
            resolve(fakePasswordHash(password) === hash)
          })
        }),
      verifyDummy: () =>
        new Promise<false>((resolve) => {
          releases.push(() => {
            resolve(false)
          })
        }),
    }
    const test = await createAuthTestApplication({ hasher })
    const owner = await seedOperator(test)
    await test.request('/v1/admin/meta')
    const waiting = Array.from({ length: 9 }, (_, index) =>
      submitPassword(test, index === 0 ? owner.email : `queued${String(index)}@example.com`, TEST_PASSWORD),
    )
    await turns(50)
    expect(releases).toHaveLength(1)
    const refused = await submitPassword(test, owner.email, TEST_PASSWORD, { address: nextTestAddress() })
    expect([refused.response.status, await errorCode(refused.response)]).toEqual([429, 'rate_limited'])
    expect(refused.response.headers.get('Retry-After')).toBe(String(HASHING_RETRY_AFTER_SECONDS))
    for (let released = 0; released < 9; released += 1) {
      while (releases.length <= released) await turns(1)
      releases[released]?.()
    }
    const statuses = (await Promise.all(waiting)).map((step) => step.response.status)
    expect(statuses).toEqual([200, 401, 401, 401, 401, 401, 401, 401, 401])
  })
})
