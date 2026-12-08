import { buildDecisionTokenPayload, signDecisionToken } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { onlyVariant } from '../ingestion/fixtures.js'
import { createAuthTestApplication } from '../support/auth.js'
import {
  TEST_CLIENT_KEYS,
  TEST_SECOND_ORIGIN,
  TEST_SECRET_VALUES,
  TEST_WEB_ORIGIN,
  createTestApplication,
  testSecret,
} from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import { armTotals, createVisitor, publishCampaign, readJson, uniqueId } from '../support/ingestion.js'
import type { ErrorReply, TestVisitor } from '../support/ingestion.js'
import { scannedApplication } from './scan.js'

const USER = 'customer-4411'
const CORS_HEADERS = [
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-expose-headers',
  'access-control-max-age',
]

async function shown(visitor: TestVisitor): Promise<{ token: string; campaignId: string }> {
  const decided = await visitor.decide([visitor.sessionStart()])
  const message = decided.body.messages[0]
  if (message === undefined) throw new Error(`no message was decided: ${JSON.stringify(decided.body)}`)
  return { token: message.token, campaignId: message.campaignId }
}

function raw(
  test: TestApplication,
  path: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return test.request(
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin: TEST_WEB_ORIGIN, ...headers },
      body,
    },
    { socketAddress: '203.0.113.90' },
  )
}

describe('16.5 public API: input', () => {
  it('SEC-30: a validation failure names the path and never echoes the offending value', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const canary = 'canary-7f3a9c-value'
    const bodies = [
      visitor.envelope([visitor.sessionStart()], { visitorId: `${canary} !` }),
      visitor.envelope([visitor.sessionStart()], { clientVersion: `${canary} !` }),
      visitor.envelope([visitor.sessionStart()], { clientTime: canary }),
      visitor.envelope([visitor.sessionStart()], { platform: canary }),
      visitor.envelope(canary as unknown as unknown[]),
    ]
    for (const body of bodies) {
      for (const path of ['/v1/events', '/v1/decide']) {
        const response = await visitor.post(path, body)
        const text = await response.text()
        expect([path, response.status]).toEqual([path, 400])
        expect(text).not.toContain(canary)
        expect(text).not.toContain(visitor.visitorId)
      }
    }
    const rejected = await visitor.send([
      visitor.custom(`${canary} name!`),
      visitor.event('page_view', { page: { url: ['java', `script:${canary}`].join('') } }),
      visitor.profileSet({ [`${canary} key!`]: 'x' }),
      { ...visitor.custom('viewed'), id: `${canary} <id>` },
    ])
    expect(rejected.status).toBe(200)
    expect(rejected.body.accepted).toBe(0)
    expect(rejected.body.rejected.map((item) => item.reason)).toEqual([
      'invalid_event',
      'invalid_event',
      'invalid_property',
      'invalid_event',
    ])
    expect(JSON.stringify(rejected.body)).not.toContain(canary)
    expect(JSON.stringify(test.store.calls)).not.toContain(canary)
    expect(JSON.stringify(await visitor.history())).not.toContain(['java', 'script:'].join(''))
  })

  it('SEC-30: unknown envelope and event fields are ignored and never stored (4.2)', async () => {
    const { test, everythingStored } = await scannedApplication()
    const visitor = createVisitor(test)
    const canary = 'canary-unknown-field'
    const reply = await visitor.send(
      [{ ...visitor.sessionStart(), [canary]: canary, extra: { deep: canary } }],
      {
        [canary]: canary,
        admin: true,
        profileId: 'u:someone-else',
      },
    )
    expect([reply.status, reply.body.accepted]).toEqual([200, 1])
    const text = await everythingStored()
    expect(text).toContain(visitor.visitorId)
    expect(text).not.toContain(canary)
    expect(text).not.toContain('someone-else')
    expect(await visitor.profileId()).toBe(`v:${visitor.visitorId}`)
  })

  it.each([
    [
      'a duplicate key that would replace the visitor after the checks',
      (key: string, id: string) =>
        `{"clientKey":"${key}","platform":"web","visitorId":"${id}","visitorId":"${id}x","events":[]}`,
    ],
    [
      'a duplicate client key',
      (key: string, id: string) =>
        `{"clientKey":"unknown","clientKey":"${key}","platform":"web","visitorId":"${id}","events":[]}`,
    ],
    [
      'a __proto__ key',
      (key: string, id: string) =>
        `{"clientKey":"${key}","platform":"web","visitorId":"${id}","events":[],"__proto__":{"polluted":true}}`,
    ],
    [
      'a constructor key',
      (key: string, id: string) =>
        `{"clientKey":"${key}","platform":"web","visitorId":"${id}","events":[],"constructor":{"prototype":{"polluted":true}}}`,
    ],
    ['an array', () => '[]'],
    ['a number', () => '1e400'],
    ['a string', () => '"x"'],
    ['null', () => 'null'],
    ['invalid UTF-8 escapes', () => '{"clientKey":"\\ud800"}'],
    ['a byte order mark and trailing data', () => '﻿{} {}'],
    ['an empty body', () => ''],
  ])('SEC-30: refuses %s without a storage write', async (_title, build) => {
    const test = await createTestApplication()
    const body = build(TEST_CLIENT_KEYS.web, uniqueId())
    for (const path of ['/v1/events', '/v1/decide']) {
      const response = await raw(test, path, body)
      expect([path, response.status]).toEqual([path, response.status === 401 ? 401 : 400])
    }
    expect(test.store.writes()).toBe(0)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('SEC-54: the keys __proto__, prototype and constructor are refused as property and profile keys', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const parsed = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>
    const reply = await visitor.send([
      visitor.sessionStart(),
      visitor.custom('viewed', parsed('{"__proto__":{"polluted":true}}')),
      visitor.custom('viewed', { constructor: 1 }),
      visitor.custom('viewed', { prototype: 1 }),
      visitor.profileSet(parsed('{"__proto__":"x"}')),
      visitor.profileSet({ constructor: 'x' }),
      visitor.profileSet({ prototype: 'x' }),
      visitor.custom('__proto__'),
    ])
    expect(reply.status).toBe(200)
    expect(reply.body.accepted).toBe(1)
    expect(reply.body.rejected.map((item) => item.reason)).toEqual([
      'invalid_property',
      'invalid_property',
      'invalid_property',
      'invalid_property',
      'invalid_property',
      'invalid_property',
      'invalid_event',
    ])
    const profile = await visitor.profile()
    expect(Object.keys(profile?.properties ?? {})).toEqual([])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false)
  })

  it('SEC-54: the event names constructor and prototype, which the name pattern of 3.2 admits, reach no prototype', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const before = Object.getOwnPropertyNames(Object.prototype).sort()
    const reply = await visitor.send([
      visitor.sessionStart(),
      visitor.custom('constructor'),
      visitor.custom('prototype'),
      visitor.custom('toString'),
      visitor.custom('hasOwnProperty'),
      visitor.custom('valueOf'),
    ])
    expect([reply.status, reply.body.accepted]).toEqual([200, 6])
    const decided = await visitor.decide([visitor.custom('constructor')])
    expect(decided.status).toBe(200)
    expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(before)
    expect(typeof {}.toString).toBe('function')
    const owner = test.operator(await test.signIn({ role: 'owner' }))
    expect((await owner.get('/v1/admin/event-names')).status).toBe(200)
    expect((await owner.get('/v1/admin/analytics/overview')).status).toBe(200)
  })
})

describe('16.5 public API: keys, origins and tokens', () => {
  it('SEC-31: a client key of one platform, of another environment or with a changed letter case records nothing', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const body = (fields: Record<string, unknown>): Record<string, unknown> =>
      visitor.envelope([visitor.sessionStart()], fields)
    const attempts: [Record<string, unknown>, number][] = [
      [{ clientKey: TEST_CLIENT_KEYS.ios, platform: 'web' }, 403],
      [{ clientKey: TEST_CLIENT_KEYS.web, platform: 'ios' }, 403],
      [{ clientKey: TEST_CLIENT_KEYS.web.toUpperCase() }, 401],
      [{ clientKey: `${TEST_CLIENT_KEYS.web} ` }, 401],
      [{ clientKey: TEST_CLIENT_KEYS.web.slice(0, -1) }, 401],
      [{ clientKey: '' }, 400],
    ]
    for (const [fields, status] of attempts) {
      const response = await visitor.post('/v1/events', body(fields))
      expect([fields, response.status]).toEqual([fields, status])
    }
    expect(await visitor.profile()).toBeNull()
  })

  it('SEC-31: the web key works only from an allowed origin, and the origin is compared exactly', async () => {
    const test = await createTestApplication()
    const origins = [
      'https://shop.example.com.attacker.example.org',
      'https://attacker.example.org/https://shop.example.com',
      'https://shop.example.com:444',
      'http://shop.example.com',
      'https://SHOP.example.com.',
      'null',
      '',
      'https://shop.example.com, https://attacker.example.org',
    ]
    for (const origin of origins) {
      const visitor = createVisitor(test, { origin })
      const response = await visitor.post('/v1/events', visitor.envelope([visitor.sessionStart()]))
      expect([origin, response.status]).toEqual([origin, 403])
      expect(response.headers.get('access-control-allow-origin')).toBeNull()
      expect(await visitor.profile()).toBeNull()
    }
    const absent = createVisitor(test, { origin: null })
    expect((await absent.post('/v1/events', absent.envelope([absent.sessionStart()]))).status).toBe(403)
    const app = createVisitor(test, { platform: 'ios', origin: 'https://attacker.example.org' })
    const fromPage = await app.post('/v1/events', app.envelope([app.sessionStart()]))
    expect(fromPage.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('SEC-33: by default a user_link without a valid proof links nothing, whatever the client claims', async () => {
    const test = await createTestApplication()
    expect(test.config.identityVerification).toBe('required')
    const owner = createVisitor(test)
    const attacker = createVisitor(test)
    await owner.send([owner.sessionStart(), await owner.userLink(USER), owner.profileSet({ plan: 'gold' })])
    const ownerProof = await owner.proof(USER, { bound: true })
    const attempts = [
      attacker.unprovenLink(USER),
      attacker.event('user_link', { userId: USER, proof: ownerProof }),
      attacker.event('user_link', { userId: USER, proof: await attacker.proof('someone-else') }),
      attacker.event('user_link', {
        userId: USER,
        proof: await attacker.proof(USER, { secret: TEST_SECRET_VALUES.token }),
      }),
      attacker.event('user_link', {
        userId: USER,
        proof: await attacker.proof(USER, { secret: TEST_SECRET_VALUES.master }),
      }),
      attacker.event('user_link', {
        userId: USER,
        proof: await attacker.proof(USER, { environment: 'another' }),
      }),
      attacker.event('user_link', {
        userId: USER,
        proof: await attacker.proof(USER, { expiresInSeconds: -1 }),
      }),
      attacker.event('user_link', { userId: USER, proof: `${(await attacker.proof(USER)).slice(0, -2)}AA` }),
      attacker.event('user_link', { userId: USER, proof: '' }),
      attacker.event('user_link', { userId: USER, proof: 'v1.0..' }),
    ]
    const reply = await attacker.send([attacker.sessionStart(), ...attempts])
    expect(reply.body.accepted).toBe(1)
    expect(reply.body.rejected).toHaveLength(attempts.length)
    expect(await attacker.profileId()).toBe(`v:${attacker.visitorId}`)
    expect((await attacker.profile())?.properties).toEqual({})
  })

  it('SEC-33: a proof bound to one visitor cannot be replayed by another, while the visitor it was made for can use it again', async () => {
    const test = await createTestApplication()
    const first = createVisitor(test)
    const second = createVisitor(test)
    const proof = await first.proof(USER, { bound: true })
    const link = (visitor: TestVisitor): Record<string, unknown> =>
      visitor.event('user_link', { userId: USER, proof })
    expect((await first.send([first.sessionStart(), link(first)])).body.accepted).toBe(2)
    expect((await first.send([link(first)])).body.rejected).toEqual([])
    const replayed = await second.send([second.sessionStart(), link(second)])
    expect(replayed.body.rejected).toEqual([{ id: expect.any(String) as string, reason: 'invalid_proof' }])
    expect(await second.profileId()).toBe(`v:${second.visitorId}`)
  })

  it('SEC-33: the identity and token secrets are not interchangeable, and the previous value of each is still accepted', async () => {
    const test = await createTestApplication({
      secrets: {
        identity: `${testSecret(0x21)},${testSecret(0x22)}`,
        token: `${testSecret(0x31)},${testSecret(0x32)}`,
      },
    })
    const campaign = await publishCampaign(test, 1, onlyVariant())
    const visitor = createVisitor(test)
    const { token } = await shown(visitor)
    const previousKey = test.secrets.tokenKeys[1]
    if (previousKey === undefined) throw new Error('two token keys are expected')
    const olderToken = await signDecisionToken(
      previousKey,
      await buildDecisionTokenPayload({
        campaignId: campaign.id,
        variantId: campaign.definition.variants[0]?.id ?? null,
        revision: campaign.live?.experimentRevision ?? 1,
        visitorId: visitor.visitorId,
        issuedAt: test.clock.now() + 1000,
      }),
    )
    const withTokenSecret = await visitor.proof(USER, { secret: testSecret(0x31) })
    const withPrevious = await visitor.proof(USER, { secret: testSecret(0x22) })
    const reply = await visitor.send([
      visitor.event('user_link', { userId: USER, proof: withTokenSecret }),
      visitor.event('campaign_impression', { token }),
      visitor.event('campaign_click', { token: olderToken }),
    ])
    expect(reply.body.rejected.map((item) => item.reason)).toEqual(['invalid_proof'])
    expect(reply.body.accepted).toBe(2)
    expect(
      (await visitor.send([visitor.event('user_link', { userId: USER, proof: withPrevious })])).body.accepted,
    ).toBe(1)
  })

  it('SEC-34: a forged, altered, foreign or re-signed decision token records nothing', async () => {
    const test = await createTestApplication({
      secrets: { token: `${testSecret(0x31)},${testSecret(0x32)}` },
    })
    const campaign = await publishCampaign(test, 1, onlyVariant())
    const variantId = campaign.definition.variants[0]?.id ?? ''
    const victim = createVisitor(test)
    const attacker = createVisitor(test)
    const { token } = await shown(victim)
    await attacker.send([attacker.sessionStart()])
    const forgedPayload = await buildDecisionTokenPayload({
      campaignId: campaign.id,
      variantId,
      revision: campaign.live?.experimentRevision ?? 1,
      visitorId: attacker.visitorId,
      issuedAt: test.clock.now(),
    })
    const importKey = (secret: string): Promise<CryptoKey> =>
      crypto.subtle.importKey(
        'raw',
        Buffer.from(secret, 'base64'),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      )
    const withRawSecret = await signDecisionToken(await importKey(testSecret(0x31)), forgedPayload).catch(
      () => 'unsigned',
    )
    const identityKey = test.secrets.identityKeys[0]
    const withIdentityKey =
      identityKey === undefined
        ? 'unsigned'
        : await signDecisionToken(identityKey as never, forgedPayload).catch(() => 'unsigned')
    const [head, ...rest] = token.split('.')
    const tokens = [
      token,
      `${token}A`,
      token.slice(0, -1),
      [head, ...rest.slice(0, -1), 'A'.repeat(rest.at(-1)?.length ?? 43)].join('.'),
      token.replace(/\.[^.]+$/u, '.'),
      withRawSecret,
      withIdentityKey,
      'not-a-token',
      '',
      'x'.repeat(4096),
    ]
    const events = tokens.flatMap((value) => [
      attacker.event('campaign_impression', { token: value }),
      attacker.event('campaign_click', { token: value }),
    ])
    const reply = await attacker.send(events)
    expect(reply.status).toBe(200)
    expect(reply.body.accepted).toBe(0)
    expect(reply.body.rejected).toHaveLength(events.length)
    expect(await armTotals(test, campaign.id, variantId)).toEqual({})
    expect((await attacker.history()).filter((item) => item.type.startsWith('campaign_'))).toEqual([])
  })

  it('SEC-34: a real token counts for one exposure however often it is replayed, and a repeated event counts once', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, onlyVariant())
    const variantId = campaign.definition.variants[0]?.id ?? ''
    const visitor = createVisitor(test)
    const { token } = await shown(visitor)
    const click = visitor.event('campaign_click', { token })
    for (let round = 0; round < 5; round += 1) {
      const reply = await visitor.send([
        visitor.event('campaign_impression', { token }),
        visitor.event('campaign_exposure', { token }),
        click,
      ])
      expect(reply.status).toBe(200)
      test.clock.advance(1_000)
    }
    const totals = await armTotals(test, campaign.id, variantId)
    expect([
      totals.exposures,
      totals.impressions,
      totals.clicks,
      totals.exposedProfiles,
      totals.clickedProfiles,
    ]).toEqual([1, 1, 1, 1, 1])
  })

  it('SEC-34: a decision token expires', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, onlyVariant())
    const variantId = campaign.definition.variants[0]?.id ?? ''
    const visitor = createVisitor(test)
    const { token } = await shown(visitor)
    test.clock.advance(8 * 24 * 60 * 60 * 1000)
    const reply = await visitor.send([visitor.event('campaign_impression', { token })])
    expect(reply.body.accepted).toBe(0)
    expect(await armTotals(test, campaign.id, variantId)).toEqual({})
  })

  it('SEC-35: CORS answers name the one allowed origin, never a wildcard and never credentials', async () => {
    const test = await createTestApplication()
    for (const origin of [TEST_WEB_ORIGIN, TEST_SECOND_ORIGIN]) {
      const visitor = createVisitor(test, { origin })
      const response = await visitor.post(
        '/v1/decide',
        visitor.envelope([], {
          sessionId: visitor.sessionId,
          location: { kind: 'page', page: { url: `${TEST_WEB_ORIGIN}/` } },
        }),
      )
      expect(response.status).toBe(200)
      expect(response.headers.get('access-control-allow-origin')).toBe(origin)
      expect(response.headers.get('access-control-allow-credentials')).toBeNull()
      expect(response.headers.get('vary')?.toLowerCase()).toContain('origin')
      const preflight = await test.request('/v1/events', {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      })
      expect(preflight.headers.get('access-control-allow-origin')).toBe(origin)
      expect(preflight.headers.get('access-control-allow-credentials')).toBeNull()
    }
    const foreign = await test.request('/v1/events', {
      method: 'OPTIONS',
      headers: { origin: 'https://attacker.example.org', 'access-control-request-method': 'POST' },
    })
    for (const header of CORS_HEADERS) expect(foreign.headers.has(header)).toBe(false)
  })

  it('SEC-35: the admin API and the server route send no CORS headers, also to an allowed origin', async () => {
    const test = await createTestApplication()
    const session = await test.signIn({ role: 'owner' })
    const responses = [
      await test.request('/v1/admin/meta', { headers: { origin: TEST_WEB_ORIGIN } }),
      await test.request('/v1/admin/campaigns', {
        headers: { origin: TEST_WEB_ORIGIN, cookie: session.cookie },
      }),
      await test.request('/v1/admin/auth/login', {
        method: 'OPTIONS',
        headers: { origin: TEST_WEB_ORIGIN, 'access-control-request-method': 'POST' },
      }),
      await test.request('/v1/server/events', {
        method: 'OPTIONS',
        headers: { origin: TEST_WEB_ORIGIN, 'access-control-request-method': 'POST' },
      }),
      await test.request('/v1/health', { headers: { origin: 'https://attacker.example.org' } }),
    ]
    for (const response of responses) {
      for (const header of CORS_HEADERS) expect(response.headers.has(header)).toBe(false)
    }
    const health = await test.request('/v1/health', { headers: { origin: TEST_WEB_ORIGIN } })
    expect(health.headers.get('access-control-allow-origin')).toBe(TEST_WEB_ORIGIN)
    expect(health.headers.has('access-control-allow-credentials')).toBe(false)
  })
})

describe('16.5 public API: client address', () => {
  const login = (
    test: TestApplication,
    headers: Record<string, string>,
    socketAddress: string,
  ): Promise<Response> =>
    test.anonymous().post('/v1/admin/auth/login', {}, { headers, bindings: { socketAddress } })

  async function attempts(count: number, send: (index: number) => Promise<Response>): Promise<number[]> {
    const statuses: number[] = []
    for (let index = 0; index < count; index += 1) statuses.push((await send(index)).status)
    return statuses
  }

  it('SEC-36: without trusted hops a forwarded header is ignored, so it cannot be used to escape a limiter', async () => {
    const test = await createAuthTestApplication()
    const statuses = await attempts(11, (index) =>
      login(
        test,
        {
          'x-forwarded-for': `198.51.100.${String(index + 1)}`,
          forwarded: `for=198.51.100.${String(index + 1)}`,
          'x-real-ip': `198.51.100.${String(index + 1)}`,
        },
        '203.0.113.50',
      ),
    )
    expect(statuses.filter((status) => status === 429)).toHaveLength(1)
  })

  it('SEC-36: with one trusted hop the address is the last entry of X-Forwarded-For, whatever the client put in front of it', async () => {
    const test = await createAuthTestApplication({ environment: { AYUMI_TRUSTED_PROXY_HOPS: '1' } })
    const sameClient = await attempts(11, (index) =>
      login(
        test,
        { 'x-forwarded-for': `198.51.100.${String(index + 1)}, 192.0.2.7` },
        `10.0.0.${String(index + 1)}`,
      ),
    )
    expect(sameClient.filter((status) => status === 429)).toHaveLength(1)
    const otherClient = await login(test, { 'x-forwarded-for': '192.0.2.7, 192.0.2.8' }, '10.0.0.1')
    expect(otherClient.status).toBe(400)
  })

  it('SEC-36: a port is removed and an IPv6 address counts as its /64 prefix', async () => {
    const test = await createAuthTestApplication({ environment: { AYUMI_TRUSTED_PROXY_HOPS: '1' } })
    const ports = await attempts(11, (index) =>
      login(test, { 'x-forwarded-for': `192.0.2.9:${String(40_000 + index)}` }, '10.0.0.1'),
    )
    expect(ports.filter((status) => status === 429)).toHaveLength(1)
    const prefix = await attempts(11, (index) =>
      login(
        test,
        { 'x-forwarded-for': `[2001:db8:1:2:${index.toString(16)}::${(index + 1).toString(16)}]:443` },
        '10.0.0.1',
      ),
    )
    expect(prefix.filter((status) => status === 429)).toHaveLength(1)
    const next = await login(test, { 'x-forwarded-for': '2001:db8:1:3::1' }, '10.0.0.1')
    expect(next.status).toBe(400)
  })

  it('SEC-36: behind an edge the address comes from the edge header and only after the edge secret was verified', async () => {
    const secret = testSecret(0x51)
    const test = await createAuthTestApplication({
      environment: { AYUMI_EDGE: 'required', AYUMI_CLIENT_ADDRESS_HEADER: 'X-Edge-Client' },
      secrets: { edge: secret },
    })
    const unverified = await login(test, { 'x-edge-client': '192.0.2.30' }, '10.0.0.1')
    expect(unverified.status).toBe(403)
    expect((await readJson<ErrorReply>(unverified)).error.code).toBe('edge_required')
    const wrong = await login(
      test,
      { 'x-edge-client': '192.0.2.30', 'x-ayumi-edge-auth': testSecret(0x52) },
      '10.0.0.1',
    )
    expect(wrong.status).toBe(403)
    const statuses = await attempts(11, (index) =>
      login(
        test,
        {
          'x-edge-client': '192.0.2.30',
          'x-ayumi-edge-auth': secret,
          'x-forwarded-for': `198.51.100.${String(index + 1)}`,
        },
        `10.0.0.${String(index + 1)}`,
      ),
    )
    expect(statuses.filter((status) => status === 429)).toHaveLength(1)
    const other = await login(
      test,
      { 'x-edge-client': '192.0.2.31', 'x-ayumi-edge-auth': secret },
      '10.0.0.1',
    )
    expect(other.status).toBe(400)
  })

  it('SEC-36, PRIV-02: the client address and the user agent appear in no log record and in no stored document', async () => {
    const { test, everythingStored } = await scannedApplication({
      environment: { AYUMI_TRUSTED_PROXY_HOPS: '1' },
      logLevel: 'debug',
    })
    await publishCampaign(test, 1, onlyVariant())
    const address = '192.0.2.123'
    const visitor = createVisitor(test, { address: '10.9.8.7' })
    const body = visitor.envelope([visitor.sessionStart()], {
      sessionId: visitor.sessionId,
      location: { kind: 'page', page: { url: `${TEST_WEB_ORIGIN}/` } },
    })
    const headers = { 'x-forwarded-for': address, 'user-agent': 'ExampleBrowser/1.0 (canary-agent)' }
    expect((await visitor.post('/v1/decide', body, { headers })).status).toBe(200)
    expect(
      (await visitor.post('/v1/events', visitor.envelope([visitor.custom('viewed')]), { headers })).status,
    ).toBe(200)
    expect((await visitor.post('/v1/events', { broken: true }, { headers })).status).toBe(400)
    const stored = await everythingStored()
    expect(stored).toContain(visitor.visitorId)
    for (const text of [JSON.stringify(test.logs), stored]) {
      for (const fragment of [address, '192.0.2', '10.9.8.7', 'canary-agent', 'ExampleBrowser']) {
        expect(text).not.toContain(fragment)
      }
    }
  })
})
