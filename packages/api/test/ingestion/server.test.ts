import { formatTimestamp, userKey } from '@ayumi-cx/core'
import type { IngestResult, Profile, StoredEvent } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { apiKeyCreateResponseSchema } from '@ayumi-cx/core'
import { createIngestionModule } from '../../src/modules/ingestion/index.js'
import { variantId } from '../storage/fixtures.js'
import { createAuthTestApplication, seedOperator, signInOperator } from '../support/auth.js'
import { createTestApplication } from '../support/index.js'
import type { CredentialRequests, TestApplication } from '../support/index.js'
import {
  armTotals,
  createVisitor,
  dailyCounters,
  publishCampaign,
  readJson,
  uniqueId,
} from '../support/ingestion.js'
import type { ErrorReply, EventFields, Reply } from '../support/ingestion.js'
import { onlyVariant } from './fixtures.js'

const PATH = '/v1/server/events'

interface Backend {
  readonly test: TestApplication
  readonly requests: CredentialRequests
  event(type: string, subject: EventFields, fields?: EventFields): EventFields
  send(events: readonly unknown[]): Promise<Reply<IngestResult>>
}

function backendOf(test: TestApplication): Backend {
  const requests = test.apiKey(test.addApiKey())
  return {
    test,
    requests,
    event: (type, subject, fields = {}) => ({
      id: uniqueId('dddddddd'),
      timestamp: formatTimestamp(test.clock.now()),
      type,
      subject,
      ...fields,
    }),
    async send(events): Promise<Reply<IngestResult>> {
      const response = await requests.post(PATH, { events })
      return { status: response.status, body: await readJson<IngestResult>(response), response }
    },
  }
}

async function userProfile(test: TestApplication, userId: string): Promise<Profile | null> {
  const record = await test.deps.repositories.profiles.read(`u:${await userKey(test.secrets.keys, userId)}`)
  return record === null || record.value.kind === 'link' ? null : record.value
}

async function userEvents(test: TestApplication, userId: string): Promise<StoredEvent[]> {
  const partition = `u:${await userKey(test.secrets.keys, userId)}`
  return (await test.deps.repositories.events.history(partition, { limit: 200 })).items
}

describe('POST /v1/server/events: access', () => {
  it('needs an API key with the scope events:write', async () => {
    const test = await createTestApplication()
    const body = { events: [backendOf(test).event('custom', { userId: 'user-1' }, { name: 'purchase' })] }
    const anonymous = await test.request(PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    expect(anonymous.status).toBe(401)
    expect((await readJson<ErrorReply>(anonymous)).error.code).toBe('invalid_api_key')

    const unknown = await test.request(PATH, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ayk_${'0'.repeat(26)}_${'a'.repeat(43)}`,
      },
      body: JSON.stringify(body),
    })
    expect(unknown.status).toBe(401)

    const reader = test.apiKey(
      test.addApiKey({ scopes: ['analytics:read', 'campaign:read', 'segment:read'] }),
    )
    const forbidden = await reader.post(PATH, body)
    expect(forbidden.status).toBe(403)
    expect((await readJson<ErrorReply>(forbidden)).error.code).toBe('forbidden')

    const session = test.operator(await test.signIn({ role: 'owner' }))
    expect((await session.post(PATH, body)).status).toBe(401)
    expect(test.store.writes()).toBe(0)

    const writer = test.apiKey(test.addApiKey({ scopes: ['events:write'] }))
    const accepted = await writer.post(PATH, body)
    expect(accepted.status).toBe(200)
    expect(accepted.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  it('accepts JSON only and refuses a client key', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const body = JSON.stringify({
      events: [backend.event('custom', { userId: 'user-1' }, { name: 'purchase' })],
    })
    const key = test.addApiKey()
    const text = await test.request(PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', Authorization: `Bearer ${key.secret}` },
      body,
    })
    expect(text.status).toBe(415)
    const client = await test.client('web').post(PATH, { events: [] })
    expect(client.status).toBe(401)
  })

  it('limits one key to a burst of 600 requests and refills 20 per second', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const other = backendOf(test)
    const body = { events: [] }
    const spread = (index: number) => ({ bindings: { socketAddress: `198.51.100.${String(index % 200)}` } })
    for (let index = 0; index < 600; index += 1) {
      const response = await backend.requests.post(PATH, body, spread(index))
      expect(response.status).toBe(400)
    }
    const limited = await backend.requests.post(PATH, body, spread(600))
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('1')
    expect((await readJson<ErrorReply>(limited)).error.code).toBe('rate_limited')
    expect((await other.requests.post(PATH, body)).status).toBe(400)
    test.clock.advance(1000)
    for (let index = 0; index < 20; index += 1) {
      expect((await backend.requests.post(PATH, body)).status).toBe(400)
    }
    expect((await backend.requests.post(PATH, body)).status).toBe(429)
    expect(test.store.writes()).toBe(0)
  })

  it('limits one address to a burst of 240 requests before the API key is looked up', async () => {
    const test = await createTestApplication()
    const address = { bindings: { socketAddress: '203.0.113.77' } }
    const unknown = test.apiKey({
      secret: `ayk_${'0'.repeat(26)}_${'A'.repeat(43)}`,
      keyId: 'key_none',
      scopes: [],
    })
    for (let index = 0; index < 240; index += 1) {
      expect((await unknown.post(PATH, { events: [] }, address)).status).toBe(401)
    }
    test.store.resetCalls()
    const apiKeyCalls = test.authenticators.apiKeyCalls.length
    const limited = await unknown.post(PATH, { events: [] }, address)
    expect(limited.status).toBe(429)
    expect((await readJson<ErrorReply>(limited)).error.code).toBe('rate_limited')
    expect(test.authenticators.apiKeyCalls).toHaveLength(apiKeyCalls)
    expect(test.store.calls).toEqual([])
    const valid = backendOf(test)
    expect((await valid.requests.post(PATH, { events: [] }, address)).status).toBe(429)
    expect((await valid.requests.post(PATH, { events: [] })).status).toBe(400)
  })

  it('SEC-32: writes the day of use of the key only after a request that passed validation and the limiters', async () => {
    const test = await createAuthTestApplication({ extraModules: (deps) => [createIngestionModule(deps)] })
    const owner = await signInOperator(test, await seedOperator(test))
    const created = await test
      .operator(owner)
      .post('/v1/admin/api-keys', { name: 'Backend', scopes: ['events:write'], expiresInDays: 30 })
    const { apiKey, secret } = apiKeyCreateResponseSchema.parse(await created.json())
    const post = (body: unknown, index: number): Promise<Response> =>
      test.request(
        PATH,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
          body: JSON.stringify(body),
        },
        { socketAddress: `198.51.100.${String(index % 200)}` },
      )
    const keyWrites = (): number =>
      test.store.calls.filter((call) => call.pk === 'APIKEY' && call.operation === 'put').length
    test.store.resetCalls()
    for (let index = 0; index < 600; index += 1) {
      expect((await post({ events: [] }, index)).status).toBe(400)
    }
    expect((await post({ events: [] }, 600)).status).toBe(429)
    expect(test.store.writes()).toBe(0)
    expect((await test.deps.repositories.apiKeys.get(apiKey.id))?.value.key.lastUsedDay).toBeUndefined()
    test.clock.advance(60_000)
    const event = (id: string) => ({
      id,
      timestamp: formatTimestamp(test.clock.now()),
      type: 'custom',
      name: 'purchase',
      subject: { userId: 'customer-1' },
    })
    expect((await post({ events: [event(uniqueId('dddddddd'))] }, 1)).status).toBe(200)
    expect(keyWrites()).toBe(1)
    expect((await test.deps.repositories.apiKeys.get(apiKey.id))?.value.key.lastUsedDay).toBe('20261201')
    expect((await post({ events: [event(uniqueId('dddddddd'))] }, 2)).status).toBe(200)
    expect(keyWrites()).toBe(1)
  })
})

describe('POST /v1/server/events: validation and limits', () => {
  it.each([
    ['no events', 0, 400],
    ['one event', 1, 200],
    ['100 events for two subjects', 100, 200],
    ['101 events', 101, 400],
  ])('answers %s with the expected status', async (_label, count, status) => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const events = Array.from({ length: count }, (_, index) =>
      backend.event(
        'custom',
        { userId: `user-${String(index % 3 === 2 ? 0 : index % 2)}` },
        { name: 'purchase' },
      ),
    )
    const adjusted = events.map((event, index) => ({
      ...event,
      subject: { userId: `user-${String(index % 2)}` },
    }))
    const sent = await backend.send(adjusted)
    expect(sent.status).toBe(status)
    if (status === 200) {
      expect(sent.body).toEqual({ accepted: count, rejected: [], warnings: [] })
      const total =
        ((await userProfile(test, 'user-0'))?.counters['custom:purchase']?.total ?? 0) +
        ((await userProfile(test, 'user-1'))?.counters['custom:purchase']?.total ?? 0)
      expect(total).toBe(count)
    } else {
      expect((sent.body as unknown as ErrorReply).error.code).toBe('validation_failed')
      expect(test.store.writes()).toBe(0)
    }
  })

  it('refuses more than 50 events for one subject, counted after trimming the user id', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const fifty = Array.from({ length: 50 }, () =>
      backend.event('custom', { userId: 'user-1' }, { name: 'purchase' }),
    )
    const one = backend.event('custom', { userId: 'user-1' }, { name: 'purchase' })
    const tooMany = await backend.send([...fifty, one])
    expect(tooMany.status).toBe(400)
    expect((tooMany.body as unknown as ErrorReply).error.details).toEqual([
      { path: 'events', message: 'holds more than 50 events for one subject' },
    ])
    const padded = await backend.send([...fifty, { ...one, subject: { userId: ' user-1 ' } }])
    expect(padded.status).toBe(400)
    const visitorSubject = Array.from({ length: 51 }, () =>
      backend.event('custom', { visitorId: 'bbbbbbbb-0000-4000-8000-123456789012' }, { name: 'purchase' }),
    )
    expect((await backend.send(visitorSubject)).status).toBe(400)
    const outdated = { ...one, timestamp: formatTimestamp(test.clock.now() - 8 * 86_400_000) }
    expect((await backend.send([...fifty, outdated])).status).toBe(400)
    expect(test.store.writes()).toBe(0)
    expect((await backend.send(fifty)).body.accepted).toBe(50)
  })

  it('counts the subjects that resolve to one profile together, from the request and from a stored link', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const visitorId = 'bbbbbbbb-0000-4000-8000-000000000027'
    const forVisitor = (count: number) =>
      Array.from({ length: count }, () => backend.event('custom', { visitorId }, { name: 'purchase' }))
    const forUser = (count: number) =>
      Array.from({ length: count }, () =>
        backend.event('custom', { userId: 'user-27' }, { name: 'purchase' }),
      )
    const link = backend.event('user_link', { visitorId }, { userId: 'user-27' })
    const together = await backend.send([link, ...forVisitor(29), ...forUser(30)])
    expect(together.status).toBe(400)
    expect((together.body as unknown as ErrorReply).error.details).toEqual([
      { path: 'events', message: 'holds more than 50 events for subjects of one profile' },
    ])
    expect(test.store.writes()).toBe(0)
    expect((await backend.send([link, ...forVisitor(29)])).status).toBe(200)
    expect((await backend.send(forUser(30))).status).toBe(200)
    const stored = await backend.send([...forVisitor(30), ...forUser(30)])
    expect(stored.status).toBe(400)
    expect((await backend.send([...forVisitor(25), ...forUser(25)])).status).toBe(200)
    const other = backend.event(
      'custom',
      { visitorId: 'bbbbbbbb-0000-4000-8000-000000000028' },
      { name: 'x' },
    )
    expect((await backend.send([...forUser(50), other])).status).toBe(200)
  })

  it('refuses unknown fields of the request and rejects an event with unknown fields', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const good = backend.event('custom', { userId: 'user-1' }, { name: 'purchase' })
    const strict = await backend.requests.post(PATH, { events: [good], clientKey: 'x' })
    expect(strict.status).toBe(400)
    const extra = backend.event('custom', { userId: 'user-1' }, { name: 'purchase', sessionId: 'x' })
    const sent = await backend.send([good, extra])
    expect(sent.body).toEqual({
      accepted: 1,
      rejected: [{ id: extra.id, reason: 'invalid_event' }],
      warnings: [],
    })
  })

  it('addresses a subject by exactly one of visitorId and userId', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const visitorId = 'bbbbbbbb-0000-4000-8000-123456789012'
    const both = backend.event('custom', { visitorId, userId: 'user-1' }, { name: 'purchase' })
    const neither = backend.event('custom', {}, { name: 'purchase' })
    const missing = {
      id: uniqueId(),
      timestamp: formatTimestamp(test.clock.now()),
      type: 'custom',
      name: 'purchase',
    }
    const linkToUser = backend.event('user_link', { userId: 'user-1' }, { userId: 'user-2' })
    const clientOnly = backend.event('session_start', { visitorId })
    const reserved = backend.event('custom', { userId: 'user-1' }, { name: 'ayumi_x' })
    const old = backend.event(
      'custom',
      { userId: 'user-1' },
      {
        name: 'purchase',
        timestamp: formatTimestamp(test.clock.now() - 8 * 86_400_000),
      },
    )
    const sent = await backend.send([both, neither, missing, linkToUser, clientOnly, reserved, old])
    expect(sent.status).toBe(200)
    expect(sent.body.accepted).toBe(0)
    expect(sent.body.rejected).toEqual([
      { id: both.id, reason: 'invalid_event' },
      { id: neither.id, reason: 'invalid_event' },
      { id: missing.id, reason: 'invalid_event' },
      { id: linkToUser.id, reason: 'invalid_event' },
      { id: clientOnly.id, reason: 'invalid_event' },
      { id: reserved.id, reason: 'reserved_name' },
      { id: old.id, reason: 'timestamp_out_of_range' },
    ])
    expect(test.store.writes()).toBe(0)
  })
})

describe('POST /v1/server/events: effects', () => {
  it('creates the identified profile of a user and stores the events in the partition of the user', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    test.clock.advance(2 * 3_600_000)
    const occurred = test.clock.now() - 3_600_000
    const purchase = backend.event(
      'custom',
      { userId: 'user-1' },
      {
        name: 'purchase',
        properties: { amount_class: 'high' },
        timestamp: formatTimestamp(occurred),
      },
    )
    const sent = await backend.send([
      purchase,
      backend.event(
        'profile_set',
        { userId: ' user-1 ' },
        { profile: { tier: 'gold', email: 'person@example.com' } },
      ),
    ])
    expect(sent.body).toEqual({ accepted: 2, rejected: [], warnings: [] })
    const profile = await userProfile(test, 'user-1')
    expect(profile).toMatchObject({ kind: 'identified', sessionCount: 0, platforms: [] })
    expect([...(profile?.serverKeys ?? [])].sort()).toEqual(['email', 'tier'])
    expect(profile?.properties.tier).toBe('gold')
    expect(profile?.properties.email).toEqual({ hashed: expect.stringMatching(/^k1\./) })
    expect(profile?.counters['custom:purchase']?.total).toBe(1)
    const events = await userEvents(test, 'user-1')
    expect(events).toHaveLength(2)
    const stored = events.find((event) => event.id === purchase.id)
    expect(stored).toMatchObject({
      platform: 'server',
      source: 'server',
      profileId: profile?.id,
      occurredAt: formatTimestamp(occurred),
      timestamp: formatTimestamp(occurred),
      receivedAt: formatTimestamp(test.clock.now()),
      properties: { amount_class: 'high' },
    })
    expect(stored).not.toHaveProperty('visitorId')
    expect(JSON.stringify([profile, events])).not.toContain('user-1')
    expect(await dailyCounters(test)).toEqual({
      activeProfiles: 1,
      newProfiles: 1,
      'e:custom:_other': 1,
      'e:profile_set': 1,
    })
    const names = await test.deps.repositories.eventNames.list()
    expect(names).toEqual([
      { name: 'purchase', source: 'server', firstSeenAt: formatTimestamp(test.clock.now()) },
    ])
  })

  it('applies events for a visitor to the profile the visitor resolves to and keeps server properties owned', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.profileSet({ tier: 'basic' })])
    const sent = await backend.send([
      backend.event('profile_set', { visitorId: visitor.visitorId }, { profile: { tier: 'gold' } }),
    ])
    expect(sent.body.accepted).toBe(1)
    expect(await visitor.profile()).toMatchObject({
      properties: { tier: 'gold' },
      serverKeys: ['tier'],
      platforms: ['web'],
    })
    const refused = await visitor.send([visitor.profileSet({ tier: 'platinum' })])
    expect(refused.body.warnings).toEqual([{ id: expect.any(String), reason: 'server_owned_property' }])
    expect((await visitor.profile())?.properties.tier).toBe('gold')
    const updated = await backend.send([
      backend.event('profile_set', { visitorId: visitor.visitorId }, { profile: { tier: 'silver' } }),
    ])
    expect(updated.body.warnings).toEqual([])
    expect((await visitor.profile())?.properties.tier).toBe('silver')
    const serverEvent = (await visitor.history()).find((event) => event.source === 'server')
    expect(serverEvent).toMatchObject({ platform: 'server', visitorId: visitor.visitorId })
  })

  it('links a visitor to a user without a proof and merges the anonymous profile', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.custom('browse')])
    const sent = await backend.send([
      backend.event('custom', { visitorId: visitor.visitorId }, { name: 'support_call' }),
      backend.event(
        'user_link',
        { visitorId: visitor.visitorId },
        { userId: 'user-1', profile: { tier: 'gold' } },
      ),
      backend.event('custom', { userId: 'user-1' }, { name: 'purchase' }),
    ])
    expect(sent.body).toEqual({ accepted: 3, rejected: [], warnings: [] })
    const profile = await userProfile(test, 'user-1')
    expect(await visitor.profileId()).toBe(profile?.id)
    expect(profile).toMatchObject({
      sessionCount: 1,
      properties: { tier: 'gold' },
      serverKeys: ['tier'],
      mergedVisitors: [visitor.visitorId],
    })
    expect(Object.keys(profile?.counters ?? {}).sort()).toEqual([
      'custom:browse',
      'custom:purchase',
      'custom:support_call',
      'session_start',
      'user_link',
    ])
  })

  it('satisfies a goal and returns no messages', async () => {
    const test = await createTestApplication()
    const goal = { event: { type: 'custom' as const, name: 'purchase' }, window: '7d' as const }
    const campaign = await publishCampaign(test, 1, { ...onlyVariant(), goal })
    const backend = backendOf(test)
    const visitor = createVisitor(test)
    const token = (await visitor.decide([visitor.sessionStart()])).body.messages[0]?.token
    test.clock.advance(1000)
    await visitor.send([visitor.event('campaign_impression', { token })])
    test.clock.advance(60_000)
    const sent = await backend.send([
      backend.event('custom', { visitorId: visitor.visitorId }, { name: 'purchase' }),
    ])
    expect(sent.body).toEqual({ accepted: 1, rejected: [], warnings: [] })
    expect(sent.body).not.toHaveProperty('messages')
    expect((await visitor.profile())?.campaigns[campaign.id]).toMatchObject({ converted: true })
    expect((await armTotals(test, campaign.id, variantId(1))).conversions).toBe(1)
  })

  it('is idempotent by event id within a subject', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const events = [
      backend.event('custom', { userId: 'user-1' }, { name: 'purchase' }),
      backend.event('custom', { userId: 'user-2' }, { name: 'purchase' }),
    ]
    await backend.send(events)
    test.clock.advance(1000)
    test.store.resetCalls()
    const again = await backend.send(events)
    expect(again.body).toEqual({ accepted: 2, rejected: [], warnings: [] })
    expect(test.store.writes()).toBe(0)
    expect((await userProfile(test, 'user-1'))?.counters['custom:purchase']?.total).toBe(1)
    expect((await dailyCounters(test))['e:custom:_other']).toBe(2)
  })

  it('fails the whole request with 503 on a storage failure and counts nothing twice on the retry', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const events = [
      backend.event('custom', { userId: 'user-1' }, { name: 'purchase' }),
      backend.event('custom', { userId: 'user-2' }, { name: 'purchase' }),
      backend.event('custom', { userId: 'user-3' }, { name: 'purchase' }),
    ]
    await test.deps.liveSet.get()
    test.store.failNext('put', { skip: 1, when: (call) => call.pk?.startsWith('PROFILE#') === true })
    const failed = await backend.send(events)
    expect(failed.status).toBe(503)
    expect((failed.body as unknown as ErrorReply).error.code).toBe('unavailable')
    expect(await userProfile(test, 'user-1')).not.toBeNull()
    expect(await userProfile(test, 'user-2')).toBeNull()
    expect((await dailyCounters(test))['e:custom:_other']).toBe(1)
    const retried = await backend.send(events)
    expect(retried.body.accepted).toBe(3)
    for (const user of ['user-1', 'user-2', 'user-3']) {
      expect((await userProfile(test, user))?.counters['custom:purchase']?.total).toBe(1)
    }
    const counters = await dailyCounters(test)
    expect((counters['e:custom:_other'] ?? 0) + (counters['e:custom:purchase'] ?? 0)).toBe(3)
    expect(counters.newProfiles).toBe(3)
  })

  it('does not apply the public new-profile limiters and records no installation status', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const events = Array.from({ length: 40 }, (_, index) =>
      backend.event('profile_set', { userId: `user-${String(index)}` }, { profile: { tier: 'gold' } }),
    )
    const sent = await backend.send(events)
    expect(sent.body.accepted).toBe(40)
    expect(test.store.calls.filter((call) => call.pk === 'STATUS')).toEqual([])
  })
})
