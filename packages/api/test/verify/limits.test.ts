import {
  MAX_ADMIN_BODY_BYTES,
  MAX_CAMPAIGN_BODY_BYTES,
  MAX_INGESTION_BODY_BYTES,
  MAX_LOCATION_RULES,
} from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { resolveRoutes } from '../../src/kernel/http/routes.js'
import { createModules } from '../../src/modules/index.js'
import { MAX_CAMPAIGN_RECORD_BYTES } from '../../src/storage/campaigns.js'
import { onlyVariant, variantOf } from '../ingestion/fixtures.js'
import { createAuthTestApplication } from '../support/auth.js'
import { campaignInput } from '../support/campaigns.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import { createVisitor, publishCampaign, readJson, uniqueId, warmUp } from '../support/ingestion.js'
import { SPEC_ROUTES, concretePath, routeKey } from './spec-routes.js'

interface ErrorBody {
  error: { code: string }
}

function paddedBody(bytes: number, fields: Record<string, unknown> = {}): string {
  const base = JSON.stringify({ ...fields, padding: '' })
  return JSON.stringify({ ...fields, padding: 'x'.repeat(bytes - Buffer.byteLength(base)) })
}

const BODY_CLASSES = [
  ['json', MAX_ADMIN_BODY_BYTES, 1_048_576],
  ['large-json', MAX_CAMPAIGN_BODY_BYTES, 4_194_304],
] as const

describe('SEC-38: request size classes', () => {
  it('SEC-38: gives every route that reads a body the limit of its class, and the large class only to campaign writes, import and image upload', async () => {
    const test = await createTestApplication()
    const classes = new Map<string, string[]>()
    for (const route of resolveRoutes(createModules(test.deps))) {
      const name = route.body === 'none' ? 'none' : `${route.routeClass}:${String(route.bodyLimit)}`
      classes.set(name, [...(classes.get(name) ?? []), routeKey(route)])
    }
    expect(classes.get(`public:${String(MAX_INGESTION_BODY_BYTES)}`)?.sort()).toEqual([
      'POST /v1/decide',
      'POST /v1/email/unsubscribe',
      'POST /v1/events',
      'POST /v1/push/devices',
    ])
    expect(classes.get(`server:${String(MAX_INGESTION_BODY_BYTES)}`)?.sort()).toEqual([
      'POST /v1/server/email/contacts',
      'POST /v1/server/events',
      'POST /v1/server/segments/match',
    ])
    expect(classes.get(`admin:${String(MAX_CAMPAIGN_BODY_BYTES)}`)?.sort()).toEqual([
      'POST /v1/admin/campaigns',
      'POST /v1/admin/images',
      'POST /v1/admin/import',
      'PUT /v1/admin/campaigns/:id',
    ])
    const known = [...classes.keys()].sort()
    expect(known).toEqual(
      [
        'none',
        `admin:${String(MAX_ADMIN_BODY_BYTES)}`,
        `admin:${String(MAX_CAMPAIGN_BODY_BYTES)}`,
        `public:${String(MAX_INGESTION_BODY_BYTES)}`,
        `server:${String(MAX_INGESTION_BODY_BYTES)}`,
      ].sort(),
    )
    expect(MAX_INGESTION_BODY_BYTES).toBe(262_144)
  })

  it.each(['/v1/events', '/v1/decide'])(
    'SEC-38: %s reads a body of exactly 256 KiB and refuses one byte more with 413',
    async (path) => {
      const test = await createTestApplication()
      const fields = { clientKey: test.config.clientKeys.web, platform: 'web' }
      const send = (bytes: number): Promise<Response> =>
        test.request(
          path,
          {
            method: 'POST',
            headers: {
              'content-type': 'text/plain;charset=UTF-8',
              origin: test.config.allowedOrigins[0] ?? '',
            },
            body: paddedBody(bytes, fields),
          },
          { socketAddress: '203.0.113.5' },
        )
      const fits = await send(MAX_INGESTION_BODY_BYTES)
      expect([fits.status, (await readJson<ErrorBody>(fits)).error.code]).toEqual([400, 'validation_failed'])
      const over = await send(MAX_INGESTION_BODY_BYTES + 1)
      expect([over.status, (await readJson<ErrorBody>(over)).error.code]).toEqual([413, 'payload_too_large'])
      expect(test.store.writes()).toBe(0)
    },
  )

  it('SEC-38: the server route has the ingestion limit', async () => {
    const test = await createTestApplication()
    const key = test.apiKey(test.addApiKey({ scopes: ['events:write'] }))
    const fits = await key.post('/v1/server/events', paddedBody(MAX_INGESTION_BODY_BYTES))
    expect(fits.status).toBe(400)
    const over = await key.post('/v1/server/events', paddedBody(MAX_INGESTION_BODY_BYTES + 1))
    expect(over.status).toBe(413)
  })

  it.each(
    SPEC_ROUTES.filter((route) => route.credential === 'operator').map(
      (route) => [routeKey(route), route] as const,
    ),
  )('SEC-38: %s refuses a body beyond the limit of its class', async (_key, route) => {
    const test = await createTestApplication()
    const registered = resolveRoutes(createModules(test.deps)).find(
      (candidate) => routeKey(candidate) === routeKey(route),
    )
    if (registered === undefined || registered.body === 'none') return
    const expected = BODY_CLASSES.find(([name]) => name === registered.body)
    expect(registered.bodyLimit).toBe(expected?.[2])
    const state = route.states.includes('full') ? 'full' : (route.states[0] ?? 'full')
    const owner = test.operator(await test.signIn({ role: 'owner', state }))
    const over = await owner.request(
      route.method,
      concretePath(route.path),
      paddedBody(registered.bodyLimit + 1),
    )
    expect([over.status, (await readJson<ErrorBody>(over)).error.code]).toEqual([413, 'payload_too_large'])
    const fits = await owner.request(route.method, concretePath(route.path), paddedBody(registered.bodyLimit))
    expect(fits.status).not.toBe(413)
  })

  it('SEC-38: stops reading a body without a declared length as soon as the limit is passed', async () => {
    const test = await createTestApplication()
    let pulled = 0
    const chunk = new Uint8Array(65_536).fill(0x20)
    const body = new ReadableStream<Uint8Array>({
      pull(controller): void {
        pulled += 1
        if (pulled > 200) controller.close()
        else controller.enqueue(chunk)
      },
    })
    const response = await test.request(
      '/v1/events',
      {
        method: 'POST',
        headers: { 'content-type': 'text/plain;charset=UTF-8' },
        body,
        duplex: 'half',
      } as RequestInit,
      { socketAddress: '203.0.113.6' },
    )
    expect(response.status).toBe(413)
    expect(pulled).toBeLessThanOrEqual(8)
  })

  it('SEC-38: refuses a declared length beyond the limit before it reads anything', async () => {
    const test = await createTestApplication()
    let pulled = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller): void {
        pulled += 1
        controller.close()
      },
    })
    const response = await test.request('/v1/events', {
      method: 'POST',
      headers: {
        'content-type': 'text/plain;charset=UTF-8',
        'content-length': String(MAX_INGESTION_BODY_BYTES + 1),
      },
      body,
      duplex: 'half',
    } as RequestInit)
    expect(response.status).toBe(413)
    expect(pulled).toBeLessThanOrEqual(1)
  })

  it.each([
    [16, 400, 'validation_failed'],
    [17, 400, 'validation_failed'],
  ] as const)(
    'SEC-38: JSON nested %i levels deep is not accepted as an envelope',
    async (depth, status, code) => {
      const test = await createTestApplication()
      const nested = `${'{"a":'.repeat(depth - 1)}1${'}'.repeat(depth - 1)}`
      const body = `{"clientKey":${JSON.stringify(test.config.clientKeys.web)},"platform":"web","deep":${nested}}`
      const response = await test.request('/v1/events', {
        method: 'POST',
        headers: { 'content-type': 'text/plain;charset=UTF-8', origin: test.config.allowedOrigins[0] ?? '' },
        body,
      })
      expect([response.status, (await readJson<ErrorBody>(response)).error.code]).toEqual([status, code])
    },
  )

  it('SEC-38: refuses JSON nested deeper than 16 levels before it is parsed, even at 100,000 levels', async () => {
    const test = await createTestApplication()
    const owner = test.operator(await test.signIn({ role: 'owner' }))
    const depth = 100_000
    const body = `${'['.repeat(depth)}${']'.repeat(depth)}`
    const response = await owner.post('/v1/admin/segments', body)
    expect([response.status, (await readJson<ErrorBody>(response)).error.code]).toEqual([
      400,
      'validation_failed',
    ])
    const exact = `{"name":"n","rule":${'{"a":'.repeat(14)}1${'}'.repeat(14)}}`
    const allowed = await owner.post('/v1/admin/segments', exact)
    expect(JSON.stringify(await readJson<unknown>(allowed))).not.toContain('nest')
  })
})

async function burst(count: number, send: (index: number) => Promise<Response>): Promise<number[]> {
  const statuses: number[] = []
  for (let index = 0; index < count; index += 1) statuses.push((await send(index)).status)
  return statuses
}

function countOf(statuses: readonly number[], status: number): number {
  return statuses.filter((value) => value === status).length
}

function decideBody(test: TestApplication, visitorId: string): Record<string, unknown> {
  return {
    visitorId,
    sessionId: uniqueId('cccccccc'),
    clientVersion: '1.0.0',
    clientTime: new Date(test.clock.now()).toISOString(),
    events: [],
    location: { kind: 'page', page: { url: 'https://shop.example.com/' } },
  }
}

describe('SEC-32: every rate limit of 12.2, 12.3 and SEC-02', () => {
  it('SEC-32: requests of one client address: burst 240, then 20 per second, with Retry-After and no storage access', async () => {
    const test = await createTestApplication()
    const bindings = { socketAddress: '203.0.113.20' }
    const send = (index: number): Promise<Response> =>
      test
        .client('web')
        .post('/v1/decide', decideBody(test, uniqueId(`a${String(index % 10)}aaaaaa`)), { bindings })
    const first = await burst(241, send)
    expect([countOf(first, 200), countOf(first, 429)]).toEqual([240, 1])
    test.store.resetCalls()
    const refused = await send(0)
    expect(refused.status).toBe(429)
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(refused.headers.get('access-control-expose-headers')).toBe('Retry-After')
    expect(test.store.calls).toHaveLength(0)
    test.clock.advance(1_000)
    const refilled = await burst(21, send)
    expect([countOf(refilled, 200), countOf(refilled, 429)]).toEqual([20, 1])
    const other = await test
      .client('web')
      .post('/v1/decide', decideBody(test, uniqueId()), { bindings: { socketAddress: '203.0.113.21' } })
    expect(other.status).toBe(200)
  })

  it('SEC-32: an over-limit request is refused before its body is read', async () => {
    const test = await createTestApplication()
    const bindings = { socketAddress: '203.0.113.22' }
    await burst(240, () => test.client('web').post('/v1/decide', decideBody(test, uniqueId()), { bindings }))
    const response = await test.request(
      '/v1/events',
      { method: 'POST', headers: { 'content-type': 'application/xml' }, body: '<not-json/>' },
      bindings,
    )
    expect(response.status).toBe(429)
  })

  it('SEC-32: requests of one client key and visitor: burst 60, then 2 per second', async () => {
    const test = await createTestApplication()
    const visitorId = uniqueId()
    let address = 0
    const send = (): Promise<Response> => {
      address += 1
      const bindings = { socketAddress: `198.51.100.${String((address % 250) + 1)}` }
      return test.client('web').post('/v1/decide', decideBody(test, visitorId), { bindings })
    }
    const first = await burst(61, send)
    expect([countOf(first, 200), countOf(first, 429)]).toEqual([60, 1])
    test.clock.advance(1_000)
    const refilled = await burst(3, send)
    expect([countOf(refilled, 200), countOf(refilled, 429)]).toEqual([2, 1])
    const sameIdOtherPlatform = await test.client('ios').post('/v1/decide', {
      ...decideBody(test, visitorId),
      location: { kind: 'screen', screen: { name: 'Home' } },
    })
    expect(sameIdOtherPlatform.status).toBe(200)
  })

  it('SEC-32: new profiles of one client address: burst 30, then one per 2 seconds, and nothing is written beyond it', async () => {
    const test = await createTestApplication()
    await warmUp(test)
    const address = '203.0.113.30'
    const create = async (): Promise<number> => {
      const visitor = createVisitor(test, { address })
      return (await visitor.send([visitor.sessionStart()])).status
    }
    const statuses: number[] = []
    for (let index = 0; index < 31; index += 1) statuses.push(await create())
    expect([countOf(statuses, 200), countOf(statuses, 429)]).toEqual([30, 1])
    test.store.resetCalls()
    expect(await create()).toBe(429)
    expect(test.store.writes()).toBe(0)
    test.clock.advance(2_000)
    expect([await create(), await create()]).toEqual([200, 429])
    const known = createVisitor(test, { address })
    const elsewhere = createVisitor(test, { visitorId: known.visitorId, address: '203.0.113.31' })
    expect((await elsewhere.send([elsewhere.sessionStart()])).status).toBe(200)
    expect((await known.send([known.custom('viewed')])).status).toBe(200)
  })

  it('SEC-32: new profiles of the instance: burst 300 across addresses, then 10 per second', async () => {
    const test = await createTestApplication()
    let created = 0
    const create = async (): Promise<number> => {
      created += 1
      const address = `198.${String(18 + (created % 2))}.${String(Math.floor(created / 200))}.${String((created % 200) + 1)}`
      const visitor = createVisitor(test, { address })
      return (await visitor.send([visitor.sessionStart()])).status
    }
    const statuses: number[] = []
    for (let index = 0; index < 301; index += 1) statuses.push(await create())
    expect([countOf(statuses, 200), countOf(statuses, 429)]).toEqual([300, 1])
    test.clock.advance(1_000)
    const refilled: number[] = []
    for (let index = 0; index < 11; index += 1) refilled.push(await create())
    expect([countOf(refilled, 200), countOf(refilled, 429)]).toEqual([10, 1])
  })

  it('SEC-32: server ingestion of one API key: burst 600, then 20 per second', async () => {
    const test = await createTestApplication()
    const key = test.apiKey(test.addApiKey({ scopes: ['events:write'] }))
    const other = test.apiKey(test.addApiKey({ scopes: ['events:write'] }))
    const send = (index: number): Promise<Response> =>
      key.post(
        '/v1/server/events',
        { events: [] },
        { bindings: { socketAddress: `198.51.100.${String(index % 200)}` } },
      )
    const first = await burst(601, send)
    expect([countOf(first, 400), countOf(first, 429)]).toEqual([600, 1])
    expect((await other.post('/v1/server/events', { events: [] })).status).toBe(400)
    test.clock.advance(1_000)
    const refilled = await burst(21, send)
    expect([countOf(refilled, 400), countOf(refilled, 429)]).toEqual([20, 1])
  })

  it('§12.3: server ingestion takes the per-address limiter of §12.2 before the API key is looked up', async () => {
    const test = await createTestApplication()
    const key = test.apiKey(test.addApiKey({ scopes: ['events:write'] }))
    const bindings = { socketAddress: '203.0.113.90' }
    const first = await burst(241, () => key.post('/v1/server/events', { events: [] }, { bindings }))
    expect([countOf(first, 400), countOf(first, 429)]).toEqual([240, 1])
    const lookups = test.authenticators.apiKeyCalls.length
    expect((await key.post('/v1/server/events', { events: [] }, { bindings })).status).toBe(429)
    expect(test.authenticators.apiKeyCalls).toHaveLength(lookups)
    test.clock.advance(1_000)
    const refilled = await burst(21, () => key.post('/v1/server/events', { events: [] }, { bindings }))
    expect([countOf(refilled, 400), countOf(refilled, 429)]).toEqual([20, 1])
  })

  it('SEC-02: sign-in, token inspection and token redemption share burst 10 per client address, then one per 6 seconds, before any storage access', async () => {
    const test = await createAuthTestApplication()
    const bindings = { socketAddress: '203.0.113.40' }
    const paths = ['/v1/admin/auth/login', '/v1/admin/auth/token/inspect', '/v1/admin/auth/token/redeem']
    const send = (index: number): Promise<Response> =>
      test.anonymous().post(paths[index % paths.length] ?? '', {}, { bindings })
    const first = await burst(11, send)
    expect([countOf(first, 400), countOf(first, 429)]).toEqual([10, 1])
    test.store.resetCalls()
    const refused = await test
      .anonymous()
      .post(
        '/v1/admin/auth/login',
        { email: 'someone@example.com', password: 'whatever-it-may-be-1' },
        { bindings },
      )
    expect(refused.status).toBe(429)
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(test.store.calls).toHaveLength(0)
    test.clock.advance(6_000)
    expect((await burst(2, send)).sort()).toEqual([400, 429])
    const elsewhere = await test
      .anonymous()
      .post(paths[0] ?? '', {}, { bindings: { socketAddress: '203.0.113.41' } })
    expect(elsewhere.status).toBe(400)
  })

  it('SEC-32: limiter state holds at most 50,000 keys and forgets the least recently used', async () => {
    const test = await createTestApplication()
    const limiter = test.deps.rateLimiter.get('verify:bounded', { burst: 1, refillPerSecond: 0.001 })
    for (let index = 0; index < 50_001; index += 1) limiter.take(`key-${String(index)}`)
    expect(limiter.size).toBe(50_000)
    expect(limiter.take('key-50000').allowed).toBe(false)
    expect(limiter.take('key-0').allowed).toBe(true)
  })
})

describe('SEC-37: the size of a decision response is bounded (9.2)', () => {
  it('SEC-37: returns at most ten messages and at most 256 KiB of content, whatever is published', async () => {
    const test = await createTestApplication()
    const paragraph = `<p>${'offer '.repeat(9_000)}</p>`
    for (let index = 1; index <= 12; index += 1) {
      await publishCampaign(test, index, {
        ...onlyVariant(),
        variants: [variantOf(1, paragraph)],
        coexistence: 'parallel',
        priority: 1000 - index,
      })
    }
    const visitor = createVisitor(test)
    const decided = await visitor.decide([visitor.sessionStart()], {})
    expect(decided.status).toBe(200)
    const messages = decided.body.messages
    expect(messages.length).toBeGreaterThanOrEqual(1)
    expect(messages.length).toBeLessThanOrEqual(10)
    const content = messages.reduce(
      (sum, message) => sum + Buffer.byteLength(JSON.stringify(message.content)),
      0,
    )
    expect(content).toBeLessThanOrEqual(262_144)
  })
})

describe('7.9 size of a stored campaign record', () => {
  function rules(
    field: 'path' | 'screen',
    count: number,
    fill: string,
  ): { field: string; operator: string; value: string }[] {
    return Array.from({ length: count }, (_, index) => ({
      field,
      operator: 'contains',
      value: `${String(index).padStart(3, '0')}${fill.repeat(509)}`,
    }))
  }

  function targeting(count: number, fill: string): Record<string, unknown> {
    return {
      platforms: ['web', 'ios'],
      audience: 'all',
      segments: { include: [], includeMode: 'any', exclude: [] },
      pages: { include: rules('path', count, fill), exclude: rules('path', count, fill) },
      screens: { include: rules('screen', count, fill), exclude: rules('screen', count, fill) },
    }
  }

  it('stores a draft with the largest targeting the schema admits, which stays below the 300 KiB record limit', async () => {
    const test = await createTestApplication()
    const owner = test.operator(await test.signIn({ role: 'owner' }))
    const base = campaignInput()
    const input = {
      ...base,
      definition: { ...base.definition, targeting: targeting(MAX_LOCATION_RULES, '\u3042') },
    }
    const created = await owner.post('/v1/admin/campaigns', input)
    expect(created.status).toBe(201)
    const bytes = Buffer.byteLength(JSON.stringify(input.definition.targeting))
    expect(bytes).toBeGreaterThan(100 * 1024)
    expect(bytes).toBeLessThan(MAX_CAMPAIGN_RECORD_BYTES)
    const oneMore = {
      ...base,
      definition: { ...base.definition, targeting: targeting(MAX_LOCATION_RULES + 1, 'a') },
    }
    const refused = await owner.post('/v1/admin/campaigns', oneMore)
    expect([refused.status, (await readJson<ErrorBody>(refused)).error.code]).toEqual([
      400,
      'validation_failed',
    ])
  })
})
