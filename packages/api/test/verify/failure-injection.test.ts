import { userKey } from '@ayumi-cx/core'
import type { ArmCounters, Campaign } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { onlyVariant } from '../ingestion/fixtures.js'
import { campaignId, variantId } from '../storage/fixtures.js'
import { addOperator, campaignInput, variantInput } from '../support/campaigns.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import { armTotals, createVisitor, dailyCounters, publishCampaign } from '../support/ingestion.js'
import type { EventFields, TestVisitor } from '../support/ingestion.js'

const VISITOR = 'bbbbbbbb-0000-4000-8000-00000000f001'
const SESSION = 'cccccccc-0000-4000-8000-00000000f001'
const USER = 'member-481'
const GOAL = { event: { type: 'custom' as const, name: 'purchase' }, window: '7d' as const }
const TIMINGS = ['before', 'after'] as const

function eventId(index: number): string {
  return `aaaaaaaa-0000-4000-8000-${String(index).padStart(12, '0')}`
}

interface Snapshot {
  readonly profiles: Record<string, unknown>
  readonly events: Record<string, string[]>
  readonly device: unknown
  readonly daily: Record<string, number>
  readonly arm: Partial<ArmCounters>
}

interface Scenario {
  readonly test: TestApplication
  readonly visitor: TestVisitor
  readonly send: () => Promise<number>
  readonly eventIds: readonly string[]
}

async function partitions(test: TestApplication): Promise<string[]> {
  return [`v:${VISITOR}`, `u:${await userKey(test.secrets.keys, USER)}`]
}

async function snapshot(test: TestApplication): Promise<Snapshot> {
  const profiles: Record<string, unknown> = {}
  const events: Record<string, string[]> = {}
  for (const subject of await partitions(test)) {
    profiles[subject] = (await test.deps.repositories.profiles.read(subject))?.value ?? null
    const history = await test.deps.repositories.events.history(subject, { limit: 200 })
    events[subject] = history.items.map((event) => event.id).sort()
  }
  const key = await userKey(test.secrets.keys, USER)
  return {
    profiles,
    events,
    device: await test.deps.repositories.profiles.device(key, VISITOR),
    daily: await dailyCounters(test),
    arm: await armTotals(test, campaignId(1), variantId(1)),
  }
}

function expectAtMost(actual: Record<string, number>, clean: Record<string, number>): void {
  for (const [field, value] of Object.entries(actual)) {
    expect([field, value >= 0 && value <= (clean[field] ?? 0)]).toEqual([field, true])
  }
}

async function campaignBatch(): Promise<Scenario> {
  const test = await createTestApplication()
  await publishCampaign(test, 1, { ...onlyVariant(), goal: GOAL })
  const visitor = createVisitor(test, { visitorId: VISITOR, sessionId: SESSION })
  const decided = await visitor.decide([
    visitor.event('session_start', { id: eventId(1) }),
    visitor.event('page_view', { id: eventId(2), page: { url: 'https://shop.example.com/tea' } }),
  ])
  const token = decided.body.messages[0]?.token ?? ''
  expect(token).not.toBe('')
  test.clock.advance(2_000)
  const events: EventFields[] = [
    visitor.event('campaign_impression', { id: eventId(3), token }),
    visitor.event('campaign_click', { id: eventId(4), token }),
    visitor.event('custom', { id: eventId(5), name: 'purchase' }),
    visitor.event('custom', { id: eventId(6), name: 'viewed' }),
  ]
  const envelope = visitor.envelope(events)
  return {
    test,
    visitor,
    send: async () => (await visitor.post('/v1/events', envelope)).status,
    eventIds: [3, 4, 5, 6].map(eventId),
  }
}

async function linkBatch(): Promise<Scenario> {
  const test = await createTestApplication()
  await publishCampaign(test, 1, { ...onlyVariant(), goal: GOAL })
  const visitor = createVisitor(test, { visitorId: VISITOR, sessionId: SESSION })
  await visitor.send([
    visitor.event('session_start', { id: eventId(1) }),
    visitor.event('custom', { id: eventId(2), name: 'viewed' }),
  ])
  test.clock.advance(2_000)
  const events: EventFields[] = [
    visitor.event('custom', { id: eventId(3), name: 'viewed' }),
    await visitor.userLink(USER, { id: eventId(4), profile: { plan: 'gold' } }),
    visitor.event('custom', { id: eventId(5), name: 'purchase' }),
  ]
  const envelope = visitor.envelope(events)
  return {
    test,
    visitor,
    send: async () => (await visitor.post('/v1/events', envelope)).status,
    eventIds: [3, 4, 5].map(eventId),
  }
}

async function serverBatch(): Promise<Scenario> {
  const test = await createTestApplication()
  await publishCampaign(test, 1, { ...onlyVariant(), goal: GOAL })
  const visitor = createVisitor(test, { visitorId: VISITOR, sessionId: SESSION })
  await visitor.send([visitor.event('session_start', { id: eventId(1) })])
  test.clock.advance(2_000)
  const key = test.apiKey(test.addApiKey({ scopes: ['events:write'] }))
  const timestamp = new Date(test.clock.now()).toISOString()
  const body = {
    events: [
      { id: eventId(3), timestamp, type: 'custom', subject: { visitorId: VISITOR }, name: 'viewed' },
      {
        id: eventId(4),
        timestamp,
        type: 'profile_set',
        subject: { userId: USER },
        profile: { plan: 'gold' },
      },
      { id: eventId(5), timestamp, type: 'custom', subject: { userId: USER }, name: 'purchase' },
    ],
  }
  return {
    test,
    visitor,
    send: async () => (await key.post('/v1/server/events', body)).status,
    eventIds: [3, 4, 5].map(eventId),
  }
}

interface Clean {
  readonly calls: number
  readonly snapshot: Snapshot
}

async function cleanRun(build: () => Promise<Scenario>): Promise<Clean> {
  const scenario = await build()
  scenario.test.store.resetCalls()
  expect(await scenario.send()).toBe(200)
  const calls = scenario.test.store.calls.length
  const first = await snapshot(scenario.test)
  expect(await scenario.send()).toBe(200)
  expect(await snapshot(scenario.test)).toEqual(first)
  return { calls, snapshot: first }
}

interface SweepResult {
  readonly refused: number
  readonly undercounted: number
}

async function sweep(build: () => Promise<Scenario>, clean: Clean): Promise<SweepResult> {
  let refused = 0
  let undercounted = 0
  for (const timing of TIMINGS) {
    for (let index = 0; index < clean.calls; index += 1) {
      const scenario = await build()
      const { test } = scenario
      test.store.resetCalls()
      test.store.failNext('any', { skip: index, timing })
      const status = await scenario.send()
      test.store.clearFailures()
      expect([timing, index, [200, 503].includes(status)]).toEqual([timing, index, true])
      if (status === 503) {
        refused += 1
        expect([timing, index, await scenario.send()]).toEqual([timing, index, 200])
      }
      const after = await snapshot(test)
      expect([timing, index, after.profiles]).toEqual([timing, index, clean.snapshot.profiles])
      expect([timing, index, after.device]).toEqual([timing, index, clean.snapshot.device])
      for (const stored of Object.values(clean.snapshot.events)) {
        const subject = Object.keys(clean.snapshot.events).find(
          (key) => clean.snapshot.events[key] === stored,
        )
        expect([timing, index, after.events[subject ?? '']]).toEqual([timing, index, stored])
      }
      expectAtMost(after.daily, clean.snapshot.daily)
      expectAtMost(after.arm, clean.snapshot.arm)
      if (JSON.stringify(after.daily) !== JSON.stringify(clean.snapshot.daily)) undercounted += 1
      expect(await scenario.send()).toBe(200)
      expect([timing, index, await snapshot(test)]).toEqual([timing, index, after])
    }
  }
  return { refused, undercounted }
}

describe('SPEC 4.4: ingestion under a storage failure before and after every single call', () => {
  it('keeps profile state exactly-once, events complete and counters at-most-once for a batch with campaign events', async () => {
    const clean = await cleanRun(campaignBatch)
    expect(clean.calls).toBeGreaterThanOrEqual(4)
    expect(clean.snapshot.arm).toMatchObject({ impressions: 1, clicks: 1, conversions: 1 })
    expect(clean.snapshot.events[`v:${VISITOR}`]).toEqual([1, 2, 3, 4, 5, 6].map(eventId))
    const result = await sweep(campaignBatch, clean)
    expect(result.refused).toBeGreaterThan(0)
    expect(result.undercounted).toBeGreaterThan(0)
  })

  it('keeps the same guarantees through the identity merge of a batch that contains user_link', async () => {
    const clean = await cleanRun(linkBatch)
    expect(clean.calls).toBeGreaterThanOrEqual(8)
    const [anonymous = '', identified = ''] = Object.keys(clean.snapshot.profiles)
    expect(clean.snapshot.profiles[anonymous]).toMatchObject({ kind: 'link' })
    expect(clean.snapshot.profiles[anonymous]).not.toHaveProperty('pending')
    expect(clean.snapshot.profiles[identified]).toMatchObject({ properties: { plan: 'gold' } })
    expect(clean.snapshot.device).toMatchObject({ visitorId: VISITOR, merged: true })
    const result = await sweep(linkBatch, clean)
    expect(result.refused).toBeGreaterThan(0)
  })

  it('keeps the same guarantees for a server request that addresses two subjects', async () => {
    const clean = await cleanRun(serverBatch)
    const [anonymous = '', identified = ''] = Object.keys(clean.snapshot.profiles)
    expect(clean.snapshot.events[anonymous]).toEqual([1, 3].map(eventId))
    expect(clean.snapshot.events[identified]).toEqual([4, 5].map(eventId))
    const result = await sweep(serverBatch, clean)
    expect(result.refused).toBeGreaterThan(0)
  })
})

interface ActionRun {
  readonly test: TestApplication
  readonly campaignId: string
  readonly act: () => Promise<Response>
}

type Action = 'publish' | 'pause' | 'archive'

async function actionRun(action: Action): Promise<ActionRun> {
  const test = await createTestApplication({ environment: { AYUMI_PUBLISH_APPROVAL: 'off' } })
  const owner = await addOperator(test, 'owner')
  const created = await owner.http.post(
    '/v1/admin/campaigns',
    campaignInput({ definition: { variants: [variantInput({ allocation: 10_000 })] } }),
  )
  let campaign = ((await created.json()) as { campaign: Campaign }).campaign
  if (action !== 'publish') {
    const published = await owner.http.post(`/v1/admin/campaigns/${campaign.id}/publish`, {
      version: campaign.version,
    })
    campaign = ((await published.json()) as { campaign: Campaign }).campaign
    expect(campaign.status).toBe('published')
  }
  const version = campaign.version
  return {
    test,
    campaignId: campaign.id,
    act: () => owner.http.post(`/v1/admin/campaigns/${campaign.id}/${action}`, { version }),
  }
}

let probes = 0

async function isDelivered(test: TestApplication): Promise<boolean> {
  probes += 1
  const visitor = createVisitor(test, { address: `198.51.100.${String((probes % 200) + 1)}` })
  const decided = await visitor.decide([visitor.sessionStart()])
  expect(decided.status).toBe(200)
  return decided.body.messages.length > 0
}

interface RawRecord {
  campaign: { status: string }
}

async function storedStatus(test: TestApplication, id: string): Promise<string | null> {
  const active = await test.store.inner.get<RawRecord>('CAMPAIGN', id)
  const archived = await test.store.inner.get<RawRecord>('CAMPAIGN_ARCHIVE', id)
  return active?.data.campaign.status ?? archived?.data.campaign.status ?? null
}

async function liveStatus(test: TestApplication, id: string): Promise<string | null> {
  return (await test.store.inner.get<{ status: string }>('LIVE', id))?.data.status ?? null
}

describe.each(['publish', 'pause', 'archive'] as const)(
  'SPEC 15.3: %s under a storage failure before every single call',
  (action) => {
    const target = { publish: 'published', pause: 'paused', archive: 'archived' }[action]

    it('SEC-57: never answers success for a half-done action, and an admin read completes it', async () => {
      const clean = await actionRun(action)
      clean.test.store.resetCalls()
      expect((await clean.act()).status).toBe(200)
      const calls = clean.test.store.calls.length
      expect(calls).toBeGreaterThanOrEqual(3)
      expect(await storedStatus(clean.test, clean.campaignId)).toBe(target)
      expect(await isDelivered(clean.test)).toBe(action === 'publish')

      let interrupted = 0
      for (let index = 0; index < calls; index += 1) {
        const run = await actionRun(action)
        const { test, campaignId: id } = run
        test.store.resetCalls()
        test.store.failNext('any', { skip: index })
        const response = await run.act()
        test.store.clearFailures()
        expect([index, [200, 503].includes(response.status)]).toEqual([index, true])
        const record = await storedStatus(test, id)
        const live = await liveStatus(test, id)
        const expectedLive = record === 'published' || record === 'paused' ? record : null
        const consistent = live === expectedLive
        if (response.status === 200) {
          expect([index, record, consistent]).toEqual([index, target, true])
        }
        if (!consistent) {
          interrupted += 1
          expect([index, response.status]).toEqual([index, 503])
        }
        const delivered = await isDelivered(test)
        if (action === 'publish') {
          expect([index, delivered && record !== 'published']).toEqual([index, false])
        }
        if (delivered && record !== 'published') expect([index, consistent]).toEqual([index, false])

        const owner = await addOperator(test, 'owner')
        const read = await owner.http.get(`/v1/admin/campaigns/${id}`)
        expect(read.status).toBe(200)
        const seen = ((await read.json()) as { campaign: Campaign }).campaign
        expect([index, seen.status]).toEqual([index, record])
        expect([index, await liveStatus(test, id)]).toEqual([index, expectedLive])
        test.clock.advance(31_000)
        expect([index, await isDelivered(test)]).toEqual([index, seen.status === 'published'])

        if (seen.status !== target) {
          const retried = await owner.http.post(`/v1/admin/campaigns/${id}/${action}`, {
            version: seen.version,
          })
          expect([index, retried.status]).toEqual([index, 200])
          expect([index, await storedStatus(test, id)]).toEqual([index, target])
        }
        const chain = await test.deps.auditLog.verify({})
        expect([index, chain.valid]).toEqual([index, true])
      }
      expect(interrupted).toBeGreaterThan(0)
    })
  },
)
