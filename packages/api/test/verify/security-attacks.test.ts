import { describe, expect, it } from 'vitest'
import { corePasswordHasher } from '../../src/modules/auth/index.js'
import { onlyVariant } from '../ingestion/fixtures.js'
import {
  cookieLine,
  createAuthTestApplication,
  createFakePasswordHasher,
  describeSession,
  deviceCookieName,
  seedOperator,
  sessionCookieName,
  submitPassword,
} from '../support/auth.js'
import { TEST_WEB_ORIGIN, createTestApplication } from '../support/index.js'
import { createVisitor, publishCampaign, uniqueId } from '../support/ingestion.js'

function strip(text: string): string {
  return text.replace(/req_[0-9a-z]+/gu, 'req')
}

describe('attacks on sign-in', () => {
  it('SEC-01: a wrong password, an unknown address and a malformed-looking address cost one derivation each and read the same', async () => {
    const hasher = createFakePasswordHasher()
    const test = await createAuthTestApplication({ hasher })
    const seeded = await seedOperator(test, { role: 'owner', secondFactor: false })
    hasher.calls.length = 0
    const attempts: [string, string][] = [
      [seeded.email, 'not-the-right-passphrase-1'],
      ['nobody.here@example.org', 'not-the-right-passphrase-1'],
      [seeded.email.toUpperCase(), 'not-the-right-passphrase-1'],
      [`${seeded.email}.example`, seeded.password],
    ]
    const seen: string[] = []
    for (const [index, [email, password]] of attempts.entries()) {
      test.store.resetCalls()
      const response = await test
        .anonymous()
        .post(
          '/v1/admin/auth/login',
          { email, password },
          { bindings: { socketAddress: `203.0.113.${String(index + 60)}` } },
        )
      expect(response.status).toBe(401)
      expect(response.headers.has('set-cookie')).toBe(false)
      seen.push(strip(await response.text()))
    }
    expect(new Set(seen).size).toBe(1)
    expect(hasher.calls).toHaveLength(attempts.length)
    expect(hasher.calls.filter((call) => call === 'hash')).toEqual([])
  })

  it('SEC-01: with the real derivation an unknown address takes about as long as a wrong password', async () => {
    const test = await createAuthTestApplication({ hasher: corePasswordHasher })
    const seeded = await seedOperator(test, { role: 'owner', secondFactor: false })
    const time = async (email: string, address: string): Promise<number> => {
      const started = performance.now()
      const response = await test
        .anonymous()
        .post(
          '/v1/admin/auth/login',
          { email, password: 'not-the-right-passphrase-1' },
          { bindings: { socketAddress: address } },
        )
      expect(response.status).toBe(401)
      return performance.now() - started
    }
    await time('warm.up@example.org', '203.0.113.70')
    const known = [await time(seeded.email, '203.0.113.71'), await time(seeded.email, '203.0.113.72')]
    const unknown = [
      await time('nobody@example.org', '203.0.113.73'),
      await time('nobody@example.org', '203.0.113.74'),
    ]
    const fastest = (values: number[]): number => Math.min(...values)
    expect(fastest(known)).toBeGreaterThan(20)
    expect(fastest(unknown)).toBeGreaterThan(20)
    const ratio = fastest(known) / fastest(unknown)
    expect(ratio).toBeGreaterThan(0.5)
    expect(ratio).toBeLessThan(2)
  }, 60_000)

  it('SEC-04: the session and device cookies cannot be read by script, sent across sites or scoped by an attacker', async () => {
    const test = await createAuthTestApplication({ mfa: 'optional' })
    const seeded = await seedOperator(test, { role: 'owner', secondFactor: false })
    const step = await submitPassword(test, seeded.email, seeded.password)
    expect(step.response.status).toBe(200)
    for (const name of [sessionCookieName(test), deviceCookieName(test)]) {
      const line = cookieLine(step.response, name) ?? ''
      expect(line).toContain('HttpOnly')
      expect(line).toContain('SameSite=Strict')
      expect(line).toContain('Path=/')
      expect(line).not.toMatch(/Domain=/iu)
    }
    const body = await step.response.clone().text()
    expect(body).not.toContain(step.token ?? 'missing')
    const session = await describeSession(test, step.token ?? '', step.device)
    const elsewhere = await test.request('/v1/admin/auth/sessions', {
      headers: { cookie: session.cookie, origin: 'https://attacker.example.org' },
    })
    expect(elsewhere.headers.has('access-control-allow-origin')).toBe(false)
    const forged = await test.request('/v1/admin/auth/logout', {
      method: 'POST',
      headers: {
        cookie: session.cookie,
        origin: 'https://attacker.example.org',
        'content-type': 'application/json',
      },
      body: '{}',
    })
    expect(forged.status).toBe(403)
    const simple = await test.request('/v1/admin/auth/logout', {
      method: 'POST',
      headers: { cookie: session.cookie, 'content-type': 'text/plain' },
      body: '{}',
    })
    expect(simple.status).toBe(403)
    expect((await test.operator(session).get('/v1/admin/auth/session')).status).toBe(200)
  })

  it('SEC-04: a session token in a header, a query string or a body field authenticates nothing', async () => {
    const test = await createAuthTestApplication({ mfa: 'optional' })
    const seeded = await seedOperator(test, { role: 'owner', secondFactor: false })
    const step = await submitPassword(test, seeded.email, seeded.password)
    const token = step.token ?? ''
    const attempts = [
      await test.request('/v1/admin/auth/sessions', { headers: { authorization: `Bearer ${token}` } }),
      await test.request('/v1/admin/auth/sessions', { headers: { 'x-ayumi-session': token } }),
      await test.request(`/v1/admin/auth/sessions?${sessionCookieName(test)}=${token}`),
      await test.request('/v1/admin/auth/sessions', { headers: { cookie: `other=${token}` } }),
      await test.request('/v1/admin/auth/sessions', {
        headers: { cookie: `${sessionCookieName(test)}=${token}x` },
      }),
      await test.request('/v1/admin/auth/sessions', { headers: { cookie: `${sessionCookieName(test)}=` } }),
    ]
    for (const response of attempts) expect(response.status).toBe(401)
    const real = await test.request('/v1/admin/auth/sessions', {
      headers: { cookie: `${sessionCookieName(test)}=${token}` },
    })
    expect(real.status).toBe(200)
  })
})

describe('attacks through headers', () => {
  it('SEC-59: nothing a client sends in a header is reflected into a response header', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, onlyVariant())
    const hostile = {
      'x-request-id': 'attacker-request-id',
      'x-forwarded-host': 'attacker.example.org',
      'x-forwarded-proto': 'http',
      host: 'attacker.example.org',
      referer: 'https://attacker.example.org/page',
      'x-ayumi-csrf': 'attacker-csrf',
      'x-http-method-override': 'GET',
      'access-control-request-headers': 'x-attacker-header',
      'access-control-request-method': 'DELETE',
      accept: 'text/html, attacker/type',
      'accept-language': 'attacker-language',
    }
    const visitor = createVisitor(test)
    const responses = [
      await visitor.post(
        '/v1/decide',
        visitor.envelope([], {
          sessionId: visitor.sessionId,
          location: { kind: 'page', page: { url: `${TEST_WEB_ORIGIN}/` } },
        }),
        { headers: hostile },
      ),
      await test.request('/v1/events', {
        method: 'OPTIONS',
        headers: { ...hostile, origin: TEST_WEB_ORIGIN },
      }),
      await test.request('/v1/health', { headers: hostile }),
      await test.request('/v1/admin/meta', { headers: hostile }),
      await test.request('/v1/admin/campaigns', { headers: hostile }),
      await test.request('/v1/missing', { headers: hostile }),
    ]
    for (const response of responses) {
      const headers = JSON.stringify([...response.headers.entries()]).toLowerCase()
      expect(headers).not.toContain('attacker')
      expect(response.headers.get('x-request-id')).toMatch(/^req_[0-9a-z]{26}$/u)
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      expect(await response.text()).not.toContain('attacker')
    }
    expect(responses[1]?.headers.get('access-control-allow-methods') ?? '').not.toContain('DELETE')
  })

  it('SEC-59: an identifier in a path is validated before it is used, so it cannot shape a header or a storage key', async () => {
    const test = await createTestApplication()
    const owner = test.operator(await test.signIn({ role: 'owner' }))
    const ids = [
      'cmp_x%22%0d%0aSet-Cookie:%20a=b',
      'cmp_01HZZZZZZZZZZZZZZZZZZZZZZZ%0d%0aX-Injected:%201',
      '..%2f..%2fMETA',
      'cmp_01HZZZZZZZZZZZZZZZZZZZZZZZ%23P',
      '%00',
      'cmp_' + 'Z'.repeat(4000),
    ]
    for (const id of ids) {
      for (const path of [
        `/v1/admin/campaigns/${id}`,
        `/v1/admin/analytics/campaigns/${id}?format=csv`,
        `/v1/admin/segments/${id}`,
      ]) {
        test.store.resetCalls()
        const response = await owner.get(path)
        expect([path.slice(0, 60), [400, 404].includes(response.status)]).toEqual([path.slice(0, 60), true])
        expect(response.headers.has('set-cookie')).toBe(false)
        expect(response.headers.has('x-injected')).toBe(false)
        expect(response.headers.has('content-disposition')).toBe(false)
        expect(
          test.store.calls.filter(
            (call) => call.pk?.includes('META') === true || call.pk?.includes('..') === true,
          ),
        ).toEqual([])
      }
    }
  })

  it('SEC-09: an API key is accepted in the Authorization header only, and a session cookie is not accepted on the server route', async () => {
    const test = await createTestApplication()
    const key = test.addApiKey({ scopes: ['events:write'] })
    const session = await test.signIn({ role: 'owner' })
    const body = JSON.stringify({
      events: [
        {
          id: uniqueId('dddddddd'),
          timestamp: new Date(test.clock.now()).toISOString(),
          type: 'custom',
          name: 'purchase',
          subject: { userId: 'someone' },
        },
      ],
    })
    const send = (headers: Record<string, string>, path = '/v1/server/events'): Promise<Response> =>
      test.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
      })
    expect((await send({ authorization: `Bearer ${key.secret}` })).status).toBe(200)
    const refused = [
      await send({ 'x-api-key': key.secret }),
      await send({ cookie: `key=${key.secret}` }),
      await send({}, `/v1/server/events?key=${key.secret}`),
      await send({ authorization: key.secret }),
      await send({ authorization: `Basic ${Buffer.from(`${key.keyId}:${key.secret}`).toString('base64')}` }),
      await send({ authorization: `Bearer ${key.secret} extra` }),
      await send({ authorization: `Bearer ${key.secret.slice(0, -1)}` }),
      await send({ cookie: session.cookie, 'x-ayumi-csrf': session.csrf, origin: test.config.publicUrl }),
    ]
    for (const response of refused) expect(response.status).toBe(401)
    expect(JSON.stringify(test.logs)).not.toContain(key.secret)
  })
})
