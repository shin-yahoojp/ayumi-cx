import { formatTimestamp } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import {
  TEST_CLIENT_KEYS,
  TEST_SECOND_ORIGIN,
  TEST_WEB_ORIGIN,
  createTestApplication,
} from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import {
  TEST_ADDRESS,
  TEST_PAGE_URL,
  createVisitor,
  publishCampaign,
  readJson,
  uniqueId,
} from '../support/ingestion.js'
import type { ErrorReply, TestVisitor } from '../support/ingestion.js'
import { onlyVariant } from './fixtures.js'

const UNKNOWN_KEY = 'pk_unknown_000000000000000000000000'
const PATHS = ['/v1/events', '/v1/decide'] as const

function statusWrites(test: TestApplication): number {
  return test.store.calls.filter((call) => call.pk === 'STATUS' && call.operation === 'put').length
}

function profileWrites(test: TestApplication): number {
  return test.store.calls.filter(
    (call) => call.pk?.startsWith('PROFILE#') === true && call.operation === 'put',
  ).length
}

function addressOf(index: number): string {
  return `198.51.100.${String(index)}`
}

async function codeOf(response: Response): Promise<string> {
  return (await readJson<ErrorReply>(response)).error.code
}

function decideBody(visitor: TestVisitor, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return visitor.envelope([], {
    sessionId: visitor.sessionId,
    location: { kind: 'page', page: { url: TEST_PAGE_URL } },
    ...fields,
  })
}

describe('client key and origin', () => {
  it.each(PATHS)(
    'answers 401 for an unknown client key on %s and records the reason at most once in five minutes',
    async (path) => {
      const test = await createTestApplication()
      const visitor = createVisitor(test)
      const body = decideBody(visitor, { clientKey: UNKNOWN_KEY, events: [visitor.sessionStart()] })
      const first = await visitor.post(path, body)
      expect(first.status).toBe(401)
      expect(await codeOf(first)).toBe('invalid_client_key')
      const rejectedAt = formatTimestamp(test.clock.now())
      expect(await test.deps.repositories.installation.status()).toEqual({
        web: { lastRejectedAt: rejectedAt, lastRejectionReason: 'invalid_client_key' },
      })
      for (let index = 0; index < 20; index += 1) {
        test.clock.advance(1000)
        expect((await visitor.post(path, body)).status).toBe(401)
      }
      expect(statusWrites(test)).toBe(1)
      expect(test.store.writes()).toBe(1)
      test.clock.advance(5 * 60_000)
      await visitor.post(path, body)
      expect(statusWrites(test)).toBe(2)
      expect((await test.deps.repositories.installation.status()).web?.lastRejectedAt).toBe(
        formatTimestamp(test.clock.now()),
      )
      expect(await visitor.profile()).toBeNull()
    },
  )

  it('records nothing when the platform of an unknown key is not a platform, and answers 400', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    for (const platform of ['windows', '', 7, null, ['web'], '__proto__']) {
      const response = await visitor.post(
        '/v1/events',
        visitor.envelope([visitor.sessionStart()], { clientKey: UNKNOWN_KEY, platform }),
      )
      expect(response.status).toBe(400)
      expect(await codeOf(response)).toBe('validation_failed')
    }
    for (const clientKey of [undefined, '', 12, 'k'.repeat(129), { key: 'x' }]) {
      const response = await visitor.post(
        '/v1/events',
        visitor.envelope([visitor.sessionStart()], { clientKey }),
      )
      expect(response.status).toBe(400)
    }
    expect(test.store.calls).toEqual([])
  })

  it('does not record a rejection when the store fails, and still answers 401', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    test.store.failNext('put', { when: (call) => call.pk === 'STATUS' })
    const response = await visitor.post(
      '/v1/events',
      visitor.envelope([visitor.sessionStart()], { clientKey: UNKNOWN_KEY }),
    )
    expect(response.status).toBe(401)
    test.store.failNext('get', { when: (call) => call.pk === 'STATUS' })
    test.clock.advance(5 * 60_000)
    const again = await visitor.post(
      '/v1/events',
      visitor.envelope([visitor.sessionStart()], { clientKey: UNKNOWN_KEY }),
    )
    expect(again.status).toBe(401)
    expect(await test.deps.repositories.installation.status()).toEqual({})
  })

  it('answers platform_mismatch for the key of another platform and records it under the platform of the key', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const mismatch = await visitor.post(
      '/v1/events',
      visitor.envelope([visitor.sessionStart()], { clientKey: TEST_CLIENT_KEYS.ios }),
    )
    expect(mismatch.status).toBe(403)
    expect(await codeOf(mismatch)).toBe('platform_mismatch')
    const app = createVisitor(test, { platform: 'ios' })
    const reverse = await app.post(
      '/v1/decide',
      app.envelope([], {
        clientKey: TEST_CLIENT_KEYS.web,
        sessionId: app.sessionId,
        location: { kind: 'screen', screen: { name: 'Home' } },
      }),
    )
    expect(await codeOf(reverse)).toBe('platform_mismatch')
    const rejectedAt = formatTimestamp(test.clock.now())
    expect(await test.deps.repositories.installation.status()).toEqual({
      ios: { lastRejectedAt: rejectedAt, lastRejectionReason: 'platform_mismatch' },
      web: { lastRejectedAt: rejectedAt, lastRejectionReason: 'platform_mismatch' },
    })
    expect(test.store.writes()).toBe(2)
    expect(profileWrites(test)).toBe(0)
  })

  it('records origin_not_allowed under the platform of the key, sharing the five-minute budget of rejections', async () => {
    const test = await createTestApplication()
    const foreign = createVisitor(test, { origin: 'https://evil.example.org' })
    for (let index = 0; index < 5; index += 1) {
      test.clock.advance(1000)
      const refused = await foreign.send([foreign.sessionStart()])
      expect(refused.status).toBe(403)
    }
    expect(await test.deps.repositories.installation.status()).toEqual({
      web: {
        lastRejectedAt: formatTimestamp(test.clock.now() - 4000),
        lastRejectionReason: 'origin_not_allowed',
      },
    })
    const visitor = createVisitor(test)
    await visitor.post('/v1/events', visitor.envelope([visitor.sessionStart()], { clientKey: UNKNOWN_KEY }))
    expect(statusWrites(test)).toBe(1)
    test.clock.advance(5 * 60_000)
    await visitor.post('/v1/events', visitor.envelope([visitor.sessionStart()], { clientKey: UNKNOWN_KEY }))
    expect((await test.deps.repositories.installation.status()).web?.lastRejectionReason).toBe(
      'invalid_client_key',
    )
    expect(statusWrites(test)).toBe(2)
    expect(profileWrites(test)).toBe(0)
  })

  it('treats the key of a platform that has no key as unknown', async () => {
    const test = await createTestApplication({ environment: { AYUMI_CLIENT_KEY_ANDROID: undefined } })
    const visitor = createVisitor(test, { platform: 'android' })
    const response = await visitor.post(
      '/v1/events',
      visitor.envelope([visitor.sessionStart()], { clientKey: TEST_CLIENT_KEYS.android }),
    )
    expect(response.status).toBe(401)
    expect(await codeOf(response)).toBe('invalid_client_key')
    expect(profileWrites(test)).toBe(0)
  })

  it('requires an allowed origin for the web platform only', async () => {
    const test = await createTestApplication()
    for (const origin of [
      'https://evil.example.org',
      'https://shop.example.com.evil.example.org',
      'null',
      `${TEST_WEB_ORIGIN}/`,
      null,
    ]) {
      const visitor = createVisitor(test, { origin })
      const response = await visitor.post('/v1/events', visitor.envelope([visitor.sessionStart()]))
      expect(response.status).toBe(403)
      expect(await codeOf(response)).toBe('origin_not_allowed')
      expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
    }
    expect(statusWrites(test)).toBe(1)
    expect(test.store.writes()).toBe(1)
    const second = createVisitor(test, { origin: TEST_SECOND_ORIGIN })
    const allowed = await second.send([second.sessionStart()])
    expect(allowed.status).toBe(200)
    expect(allowed.response.headers.get('Access-Control-Allow-Origin')).toBe(TEST_SECOND_ORIGIN)
    expect(allowed.response.headers.get('Access-Control-Allow-Credentials')).toBeNull()
    for (const platform of ['ios', 'android'] as const) {
      const app = createVisitor(test, { platform })
      expect((await app.send([app.sessionStart()])).status).toBe(200)
      const withOrigin = createVisitor(test, { platform, origin: 'https://evil.example.org' })
      const sent = await withOrigin.send([withOrigin.sessionStart()])
      expect(sent.status).toBe(200)
      expect(sent.response.headers.get('Access-Control-Allow-Origin')).toBeNull()
    }
  })

  it('answers a preflight for an allowed origin and a public route only', async () => {
    const test = await createTestApplication()
    const preflight = (path: string, origin: string, method = 'POST'): Promise<Response> =>
      test.request(path, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': method },
      })
    for (const path of PATHS) {
      const allowed = await preflight(path, TEST_WEB_ORIGIN)
      expect(allowed.status).toBe(204)
      expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(TEST_WEB_ORIGIN)
      expect(allowed.headers.get('Access-Control-Allow-Methods')).toBe('POST')
      expect(allowed.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type')
      expect(allowed.headers.get('Access-Control-Allow-Credentials')).toBeNull()
      const refused = await preflight(path, 'https://evil.example.org')
      expect(refused.status).toBe(403)
      expect(refused.headers.get('Access-Control-Allow-Origin')).toBeNull()
      expect((await preflight(path, TEST_WEB_ORIGIN, 'DELETE')).status).toBe(403)
    }
    const server = await preflight('/v1/server/events', TEST_WEB_ORIGIN)
    expect(server.status).not.toBe(204)
    expect(server.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(test.store.calls).toEqual([])
  })

  it('answers the health check without touching the store', async () => {
    const test = await createTestApplication()
    const response = await test.request('/v1/health')
    expect(response.status).toBe(200)
    expect(await readJson(response)).toEqual({
      status: 'ok',
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
    })
    expect((await test.request('/v1/events')).status).toBe(404)
    expect(test.store.calls).toEqual([])
  })
})

describe('installation status of accepted requests', () => {
  it('records the last accepted request and the client version per platform, at most once in five minutes', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test, { clientVersion: '2.3.4' })
    const startedAt = formatTimestamp(test.clock.now())
    await visitor.send([visitor.sessionStart()])
    expect(await test.deps.repositories.installation.status()).toEqual({
      web: { lastAcceptedAt: startedAt, clientVersion: '2.3.4' },
    })
    for (let index = 0; index < 10; index += 1) {
      test.clock.advance(10_000)
      await visitor.send([visitor.custom('browse')])
    }
    expect(statusWrites(test)).toBe(1)
    const app = createVisitor(test, { platform: 'android', clientVersion: '0.9.0' })
    await app.decide([])
    expect(statusWrites(test)).toBe(2)
    test.clock.advance(5 * 60_000)
    await visitor.post('/v1/events', visitor.envelope([visitor.sessionStart()], { clientKey: UNKNOWN_KEY }))
    const rejectedAt = formatTimestamp(test.clock.now())
    const newer = createVisitor(test, { clientVersion: '2.4.0' })
    await newer.decide([])
    expect(await test.deps.repositories.installation.status()).toEqual({
      web: {
        lastAcceptedAt: rejectedAt,
        clientVersion: '2.4.0',
        lastRejectedAt: rejectedAt,
        lastRejectionReason: 'invalid_client_key',
      },
      android: { lastAcceptedAt: expect.any(String), clientVersion: '0.9.0' },
    })
  })

  it('does not record a request that fails validation or a limiter', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    expect(
      (
        await visitor.post(
          '/v1/events',
          visitor.envelope([visitor.sessionStart()], { visitorId: 'not-a-uuid' }),
        )
      ).status,
    ).toBe(400)
    expect(statusWrites(test)).toBe(0)
    expect(await test.deps.repositories.installation.status()).toEqual({})
  })

  it('answers 200 when the status cannot be written', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    test.store.failNext('put', { when: (call) => call.pk === 'STATUS' })
    const sent = await visitor.send([visitor.sessionStart()])
    expect(sent.status).toBe(200)
    expect(sent.body.accepted).toBe(1)
    expect((await visitor.profile())?.sessionCount).toBe(1)
  })
})

describe('rate limits of the public endpoints', () => {
  it('limits one address to a burst of 240 requests before the body is read', async () => {
    const test = await createTestApplication()
    const address = addressOf(1)
    for (let index = 0; index < 240; index += 1) {
      const visitor = createVisitor(test, { address })
      const response = await visitor.post(
        index % 2 === 0 ? '/v1/decide' : '/v1/events',
        decideBody(visitor, index % 4 === 0 ? {} : { clientKey: UNKNOWN_KEY }),
      )
      expect([200, 400, 401]).toContain(response.status)
    }
    test.store.resetCalls()
    const blocked = createVisitor(test, { address })
    const limited = await blocked.post('/v1/decide', decideBody(blocked))
    expect(limited.status).toBe(429)
    expect(await codeOf(limited)).toBe('rate_limited')
    expect(limited.headers.get('Retry-After')).toBe('1')
    expect(limited.headers.get('Access-Control-Allow-Origin')).toBe(TEST_WEB_ORIGIN)
    expect(limited.headers.get('Access-Control-Expose-Headers')).toBe('Retry-After')

    const unreadable = await test.request(
      '/v1/events',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/xml', Origin: TEST_WEB_ORIGIN },
        body: '{"not json',
      },
      { socketAddress: address },
    )
    expect(unreadable.status).toBe(429)
    const unknownKey = await blocked.post('/v1/events', decideBody(blocked, { clientKey: UNKNOWN_KEY }))
    expect(unknownKey.status).toBe(429)
    expect(test.store.calls).toEqual([])

    const elsewhere = createVisitor(test, { address: addressOf(2) })
    expect((await elsewhere.decide([])).status).toBe(200)
    test.clock.advance(1000)
    for (let index = 0; index < 20; index += 1) {
      const visitor = createVisitor(test, { address })
      expect((await visitor.decide([])).status).toBe(200)
    }
    expect((await blocked.decide([])).status).toBe(429)
  })

  it('shares one bucket between requests whose address is unknown', async () => {
    const test = await createTestApplication()
    for (let index = 0; index < 240; index += 1) {
      const visitor = createVisitor(test, { address: null })
      expect((await visitor.decide([])).status).toBe(200)
    }
    const visitor = createVisitor(test, { address: null })
    expect((await visitor.decide([])).status).toBe(429)
    const known = createVisitor(test)
    expect((await known.decide([])).status).toBe(200)
  })

  it('limits one visitor of one platform to a burst of 60 requests, whatever the address', async () => {
    const test = await createTestApplication()
    const visitorId = uniqueId('bbbbbbbb')
    const from = (index: number, platform: 'web' | 'ios' = 'web'): TestVisitor =>
      createVisitor(test, { visitorId, platform, address: addressOf(index % 200) })
    for (let index = 0; index < 60; index += 1) {
      expect((await from(index).decide([])).status).toBe(200)
    }
    test.store.resetCalls()
    const limited = await from(61).decide([from(61).sessionStart()])
    expect(limited.status).toBe(429)
    expect(limited.response.headers.get('Retry-After')).toBe('1')
    expect(test.store.calls).toEqual([])
    expect((await from(62, 'ios').decide([])).status).toBe(200)
    expect((await createVisitor(test, { address: addressOf(61) }).decide([])).status).toBe(200)
    test.clock.advance(1000)
    expect((await from(63).decide([])).status).toBe(200)
    expect((await from(64).decide([])).status).toBe(200)
    expect((await from(65).decide([])).status).toBe(429)
  })

  it('limits the profiles one address can create to a burst of 30 and refills one in two seconds', async () => {
    const test = await createTestApplication()
    const address = addressOf(7)
    const first = createVisitor(test, { address })
    expect((await first.send([first.sessionStart()])).status).toBe(200)
    for (let index = 1; index < 30; index += 1) {
      const visitor = createVisitor(test, { address })
      expect((await visitor.send([visitor.sessionStart()])).status).toBe(200)
    }
    test.store.resetCalls()
    const blocked = createVisitor(test, { address })
    const limited = await blocked.send([blocked.sessionStart()])
    expect(limited.status).toBe(429)
    expect(limited.response.headers.get('Retry-After')).toBe('2')
    expect(test.store.writes()).toBe(0)
    expect(await blocked.profile()).toBeNull()
    expect(await blocked.history()).toEqual([])

    expect((await blocked.decide([])).status).toBe(200)
    expect((await first.send([first.custom('browse')])).status).toBe(200)
    const elsewhere = createVisitor(test, { address: addressOf(8) })
    expect((await elsewhere.send([elsewhere.sessionStart()])).status).toBe(200)

    test.clock.advance(1999)
    expect((await blocked.send([blocked.sessionStart()])).status).toBe(429)
    test.clock.advance(1)
    expect((await blocked.send([blocked.sessionStart()])).status).toBe(200)
    expect((await blocked.profile())?.sessionCount).toBe(1)
  })

  it('charges a new profile once, also when the request is repeated after the profile exists', async () => {
    const test = await createTestApplication()
    const address = addressOf(9)
    const visitor = createVisitor(test, { address })
    for (let index = 0; index < 40; index += 1) {
      test.clock.advance(10)
      expect((await visitor.send([visitor.custom('browse')])).status).toBe(200)
    }
    for (let index = 0; index < 29; index += 1) {
      const other = createVisitor(test, { address })
      expect((await other.send([other.sessionStart()])).status).toBe(200)
    }
    const last = createVisitor(test, { address })
    expect((await last.send([last.sessionStart()])).status).toBe(429)
  })

  it('limits the profiles all addresses together can create to a burst of 300', async () => {
    const test = await createTestApplication()
    for (let index = 0; index < 300; index += 1) {
      const visitor = createVisitor(test, { address: addressOf(Math.floor(index / 25) + 10) })
      expect((await visitor.send([visitor.sessionStart()])).status).toBe(200)
    }
    const blocked = createVisitor(test, { address: addressOf(100) })
    const limited = await blocked.send([blocked.sessionStart()])
    expect(limited.status).toBe(429)
    expect(limited.response.headers.get('Retry-After')).toBe('1')
    expect(await blocked.profile()).toBeNull()
    test.clock.advance(100)
    expect((await blocked.send([blocked.sessionStart()])).status).toBe(200)
  })

  it('does not charge a new profile for a decision without events', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, onlyVariant())
    await test.deps.liveSet.get()
    test.store.resetCalls()
    for (let index = 0; index < 60; index += 1) {
      const visitor = createVisitor(test)
      const decided = await visitor.decide([])
      expect(decided.status).toBe(200)
      expect(decided.body.messages).toHaveLength(1)
    }
    expect(profileWrites(test)).toBe(0)
    const visitor = createVisitor(test)
    expect((await visitor.send([visitor.sessionStart()])).status).toBe(200)
  })
})

describe('hostile bodies', () => {
  function nested(depth: number): unknown {
    let value: unknown = 'leaf'
    for (let level = 0; level < depth; level += 1) value = { a: value }
    return value
  }

  it('refuses a body nested deeper than 16 levels before it is validated', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const deep = await visitor.post(
      '/v1/events',
      visitor.envelope([visitor.event('custom', { name: 'browse', properties: nested(14) })]),
    )
    expect(deep.status).toBe(400)
    expect(await codeOf(deep)).toBe('validation_failed')
    expect(test.store.calls).toEqual([])
    const allowed = await visitor.send([visitor.event('custom', { name: 'browse', properties: nested(13) })])
    expect(allowed.status).toBe(200)
    expect(allowed.body.accepted).toBe(0)
    expect(allowed.body.rejected).toHaveLength(1)
  })

  it('never lets a dangerous key reach a profile, an event or a prototype', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const hostile = (name: string): Record<string, unknown> =>
      JSON.parse(`{"${name}": {"polluted": "yes"}, "plan": "pro"}`) as Record<string, unknown>
    const events = ['__proto__', 'constructor', 'prototype'].flatMap((name) => [
      visitor.event('custom', { name: 'browse', properties: hostile(name) }),
      visitor.event('profile_set', { profile: hostile(name) }),
      { ...visitor.event('custom', { name: 'browse' }), ...hostile(name) },
    ])
    const sent = await visitor.send([visitor.sessionStart(), ...events])
    expect(sent.status).toBe(200)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.prototype).not.toHaveProperty('polluted')
    const profile = await visitor.profile()
    const stored = await visitor.history()
    for (const record of [profile?.properties ?? {}, ...stored.map((event) => event.properties ?? {})]) {
      for (const name of ['__proto__', 'constructor', 'prototype']) {
        expect(Object.prototype.hasOwnProperty.call(record, name)).toBe(false)
      }
    }
    expect(JSON.stringify([profile, stored])).not.toContain('polluted')
    expect(sent.body.accepted).toBe(4)
    expect(sent.body.rejected.map((issue) => issue.reason)).toEqual(
      Array.from({ length: 6 }, () => 'invalid_property'),
    )

    const envelope = await visitor.post('/v1/events', {
      ...visitor.envelope([visitor.custom('browse')]),
      ...hostile('__proto__'),
    })
    expect(envelope.status).toBe(200)
    expect(await readJson(envelope)).toEqual({ accepted: 1, rejected: [], warnings: [] })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('refuses a body that is not a JSON object', async () => {
    const test = await createTestApplication()
    for (const body of ['', 'null', '[]', '"text"', '{"clientKey":', '\u0000']) {
      const response = await test.request(
        '/v1/events',
        {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=UTF-8', Origin: TEST_WEB_ORIGIN },
          body,
        },
        { socketAddress: TEST_ADDRESS },
      )
      expect(response.status).toBe(400)
    }
    expect(test.store.calls).toEqual([])
  })

  it('writes no visitor id, address, key, user id, proof, token, URL or property value to the log', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, onlyVariant())
    const address = '203.0.113.77'
    const visitor = createVisitor(test, { address })
    const proof = await visitor.proof('user-secret-id')
    const decided = await visitor.decide([
      visitor.sessionStart(),
      visitor.pageView('https://shop.example.com/private-path?q=1'),
      visitor.profileSet({ favorite: 'confidential-value' }),
      visitor.event('user_link', { userId: 'user-secret-id', proof }),
      visitor.unprovenLink('other-secret-id'),
    ])
    expect(decided.status).toBe(200)
    const token = decided.body.messages[0]?.token ?? 'missing'
    await visitor.send([
      visitor.event('campaign_impression', { token }),
      visitor.event('campaign_click', { token: `${token}x` }),
    ])
    await visitor.post('/v1/events', visitor.envelope([visitor.sessionStart()], { clientKey: UNKNOWN_KEY }))
    await visitor.post(
      '/v1/events',
      visitor.envelope([visitor.sessionStart()], { visitorId: 'Broken Visitor Id!' }),
    )
    test.store.failNext('put', { when: (call) => call.pk?.startsWith('PROFILE#') === true })
    test.clock.advance(1000)
    expect((await visitor.send([visitor.custom('browse', { note: 'confidential-value' })])).status).toBe(503)
    for (let index = 0; index < 70; index += 1) await visitor.decide([])

    expect(test.logs.length).toBeGreaterThan(70)
    const text = JSON.stringify(test.logs)
    for (const secret of [
      visitor.visitorId,
      visitor.sessionId,
      address,
      TEST_CLIENT_KEYS.web,
      UNKNOWN_KEY,
      'user-secret-id',
      'other-secret-id',
      proof,
      token,
      'private-path',
      'confidential-value',
      'Broken Visitor Id!',
    ]) {
      expect(text.includes(secret), secret).toBe(false)
    }
    const statuses = new Set(
      test.logs.filter((entry) => entry.event === 'request').map((entry) => entry.status),
    )
    expect([...statuses].sort()).toEqual([200, 400, 401, 429, 503])
  })
})
