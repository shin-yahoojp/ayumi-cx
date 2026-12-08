import { formatTimestamp } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { ConditionFailedError } from '../../src/kernel/ports/document-store.js'
import { variantId } from '../storage/fixtures.js'
import { createTestApplication } from '../support/index.js'
import type { StoreCall, TestApplication } from '../support/index.js'
import { armTotals, createVisitor, dailyCounters, publishCampaign, warmUp } from '../support/ingestion.js'
import type { ErrorReply, TestVisitor } from '../support/ingestion.js'

type Call = Omit<StoreCall, 'failed'>

const isProfile = (call: Call): boolean => call.pk?.startsWith('PROFILE#') === true
const isStatus = (call: Call): boolean => call.pk === 'STATUS'

const FULL_SESSION = {
  activeProfiles: 1,
  newProfiles: 1,
  sessions: 1,
  'e:session_start': 1,
  'e:page_view': 1,
  'e:custom:_other': 1,
}

function batch(visitor: TestVisitor) {
  return [visitor.sessionStart(), visitor.pageView(), visitor.custom('signup')]
}

async function expectAppliedOnce(visitor: TestVisitor): Promise<void> {
  const profile = await visitor.profile()
  expect(profile?.sessionCount).toBe(1)
  expect(profile?.counters['custom:signup']?.total).toBe(1)
  expect(profile?.counters.page_view?.total).toBe(1)
  expect(profile?.recentEventIds).toHaveLength(3)
  expect(await visitor.history()).toHaveLength(3)
}

function oneVariant() {
  return {
    variants: [
      {
        id: variantId(1),
        name: 'Only',
        allocation: 10_000,
        enabled: true,
        content: {
          html: '<p>Hello</p>',
          css: '',
          layout: {
            position: 'bottom-right' as const,
            backdrop: false,
            dismissOnBackdrop: false,
            closeButton: true,
          },
        },
      },
    ],
  }
}

describe('ingestion is idempotent by event id', () => {
  it('changes nothing when the same request is sent twice', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const events = batch(visitor)
    const first = await visitor.send(events)
    const stateAfterFirst = await visitor.profile()
    test.clock.advance(2000)
    test.store.resetCalls()
    const second = await visitor.send(events)
    expect(first.body).toEqual({ accepted: 3, rejected: [], warnings: [] })
    expect(second.body).toEqual({ accepted: 3, rejected: [], warnings: [] })
    expect(await visitor.profile()).toEqual(stateAfterFirst)
    expect(test.store.writes()).toBe(0)
    await expectAppliedOnce(visitor)
    expect(await dailyCounters(test)).toEqual(FULL_SESSION)
  })

  it('skips an event that is repeated inside one batch', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const event = visitor.custom('signup')
    const sent = await visitor.send([event, { ...event }, event])
    expect(sent.body.accepted).toBe(3)
    expect((await visitor.profile())?.counters['custom:signup']?.total).toBe(1)
    expect(await visitor.history()).toHaveLength(1)
    expect((await dailyCounters(test))['e:custom:_other']).toBe(1)
  })

  it('recovers when the profile cannot be read (step 1)', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const events = batch(visitor)
    await test.deps.liveSet.get()
    test.store.failNext('get', { when: isProfile })
    const failed = await visitor.send(events)
    expect(failed.status).toBe(503)
    expect((failed.body as unknown as ErrorReply).error.code).toBe('unavailable')
    expect(await visitor.history()).toHaveLength(0)
    expect((await visitor.send(events)).status).toBe(200)
    await expectAppliedOnce(visitor)
    expect(await dailyCounters(test)).toEqual(FULL_SESSION)
  })

  it('recovers when the event batch fails (step 3): nothing is committed or counted', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const events = batch(visitor)
    test.store.failNext('batchPut')
    expect((await visitor.send(events)).status).toBe(503)
    expect(await visitor.profile()).toBeNull()
    expect(await dailyCounters(test)).toEqual({})
    expect((await visitor.send(events)).status).toBe(200)
    await expectAppliedOnce(visitor)
    expect(await dailyCounters(test)).toEqual(FULL_SESSION)
  })

  it('recovers when the events are stored but the profile is not committed (between steps 3 and 4)', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const events = batch(visitor)
    test.store.failNext('put', { when: isProfile })
    expect((await visitor.send(events)).status).toBe(503)
    expect(await visitor.history()).toHaveLength(3)
    expect(await visitor.profile()).toBeNull()
    expect(await dailyCounters(test)).toEqual({})
    expect((await visitor.send(events)).status).toBe(200)
    await expectAppliedOnce(visitor)
    expect(await dailyCounters(test)).toEqual(FULL_SESSION)
  })

  it('never counts twice when the profile was committed but the answer was lost (between steps 4 and 5)', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const events = batch(visitor)
    test.store.failNext('put', { when: isProfile, timing: 'after' })
    expect((await visitor.send(events)).status).toBe(503)
    await expectAppliedOnce(visitor)
    expect(await dailyCounters(test)).toEqual({})
    const retried = await visitor.send(events)
    expect(retried.body).toEqual({ accepted: 3, rejected: [], warnings: [] })
    await expectAppliedOnce(visitor)
    expect(await dailyCounters(test)).toEqual({})
  })

  it('answers 200 and under-counts when a counter increment fails (step 5), and never counts on the retry', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const events = batch(visitor)
    test.store.failNext('increment')
    const sent = await visitor.send(events)
    expect(sent.status).toBe(200)
    expect(test.logs.some((entry) => entry.event === 'counters_incomplete' && entry.failed === 1)).toBe(true)
    expect(await dailyCounters(test)).toEqual({})
    expect((await visitor.send(events)).status).toBe(200)
    expect(await dailyCounters(test)).toEqual({})
    await expectAppliedOnce(visitor)
  })

  it('counts campaign events once when the commit fails and the request is retried', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, oneVariant())
    const visitor = createVisitor(test)
    const decided = await visitor.decide([visitor.sessionStart()])
    const token = decided.body.messages[0]?.token
    test.clock.advance(1000)
    const events = [
      visitor.event('campaign_impression', { token }),
      visitor.event('campaign_click', { token }),
    ]
    test.store.failNext('put', { when: isProfile })
    expect((await visitor.send(events)).status).toBe(503)
    expect(await armTotals(test, campaign.id, variantId(1))).toEqual({})
    expect((await visitor.send(events)).status).toBe(200)
    expect((await visitor.send(events)).status).toBe(200)
    expect(await armTotals(test, campaign.id, variantId(1))).toEqual({
      exposures: 1,
      impressions: 1,
      clicks: 1,
      exposedProfiles: 1,
      clickedProfiles: 1,
    })
    expect((await visitor.profile())?.campaigns[campaign.id]).toMatchObject({ impressions: 1, clicks: 1 })
  })

  it('still answers 200 when the live feed or the installation status cannot be written', async () => {
    const test = await createTestApplication()
    await test.deps.repositories.feed.watch()
    const visitor = createVisitor(test)
    test.store.failNext('batchPut', { skip: 1 })
    test.store.failNext('put', { when: isStatus })
    const sent = await visitor.send(batch(visitor))
    expect(sent.status).toBe(200)
    await expectAppliedOnce(visitor)
    expect(await dailyCounters(test)).toEqual(FULL_SESSION)
    expect(test.logs.some((entry) => entry.event === 'ingestion_step_skipped' && entry.step === 'feed')).toBe(
      true,
    )
  })
})

describe('concurrent requests for one visitor', () => {
  it('applies two different batches of a new visitor through a conflict and a restart', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const [first, second] = await Promise.all([
      visitor.send([visitor.sessionStart(), visitor.custom('signup')]),
      visitor.send([visitor.pageView(), visitor.custom('signup')]),
    ])
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    const conflicts = test.store.calls.filter(
      (call) => call.operation === 'put' && isProfile(call) && call.failed,
    )
    expect(conflicts.length).toBeGreaterThanOrEqual(1)
    const profile = await visitor.profile()
    expect(profile?.counters['custom:signup']?.total).toBe(2)
    expect(profile?.sessionCount).toBe(1)
    expect(profile?.recentEventIds).toHaveLength(4)
    expect(await visitor.history()).toHaveLength(4)
    expect(await dailyCounters(test)).toEqual({
      activeProfiles: 1,
      newProfiles: 1,
      sessions: 1,
      'e:session_start': 1,
      'e:page_view': 1,
      'e:custom:_other': 2,
    })
  })

  it('applies one batch once when it is sent three times at the same moment', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const events = batch(visitor)
    const replies = await Promise.all([visitor.send(events), visitor.send(events), visitor.send(events)])
    expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200])
    await expectAppliedOnce(visitor)
    expect(await dailyCounters(test)).toEqual(FULL_SESSION)
  })

  it('restarts after four lost commits and answers 503 after the fifth', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    test.store.failNext('put', { when: isProfile, error: new ConditionFailedError(), times: 4 })
    const sent = await visitor.send(batch(visitor))
    expect(sent.status).toBe(200)
    expect(test.store.calls.filter((call) => call.operation === 'put' && isProfile(call))).toHaveLength(5)
    await expectAppliedOnce(visitor)
    expect(await dailyCounters(test)).toEqual(FULL_SESSION)

    const other = createVisitor(test)
    const events = batch(other)
    test.store.resetCalls()
    test.store.failNext('put', { when: isProfile, error: new ConditionFailedError(), times: 5 })
    const failed = await other.send(events)
    expect(failed.status).toBe(503)
    expect((failed.body as unknown as ErrorReply).error.code).toBe('unavailable')
    expect(test.store.calls.filter((call) => call.operation === 'put' && isProfile(call))).toHaveLength(5)
    expect(await other.profile()).toBeNull()
    expect((await other.send(events)).status).toBe(200)
    await expectAppliedOnce(other)
  })
})

describe('storage budget of one request (SPEC 4.4)', () => {
  async function prepared(): Promise<{ test: TestApplication; visitor: TestVisitor }> {
    const test = await createTestApplication()
    await warmUp(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    await test.deps.repositories.eventNames.register(['signup'], 'server')
    await test.deps.liveSet.get()
    test.clock.advance(1000)
    test.store.resetCalls()
    return { test, visitor }
  }

  it('spends one read, one event batch, one profile write and one increment on a plain batch', async () => {
    const { test, visitor } = await prepared()
    const sent = await visitor.send([visitor.pageView(), visitor.custom('signup'), visitor.custom('signup')])
    expect(sent.body.accepted).toBe(3)
    expect(test.store.counts()).toEqual({
      get: 1,
      put: 1,
      delete: 0,
      query: 0,
      increment: 1,
      batchPut: 1,
      batchDelete: 0,
    })
  })

  it('spends one read and three writes on the first batch of a new visitor', async () => {
    const { test } = await prepared()
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.pageView()])
    expect(test.store.counts()).toMatchObject({ get: 1, put: 1, query: 0, increment: 1, batchPut: 1 })
  })

  it('adds one daily increment for a second calendar day and the installation write after five minutes', async () => {
    const { test, visitor } = await prepared()
    test.clock.advance(5 * 60_000)
    await test.deps.liveSet.get()
    test.store.resetCalls()
    const yesterday = formatTimestamp(test.clock.now() - 86_400_000)
    await visitor.send([
      visitor.event('custom', { name: 'signup', timestamp: yesterday }),
      visitor.custom('signup'),
    ])
    expect(test.store.counts()).toMatchObject({ get: 1, put: 2, query: 0, increment: 2, batchPut: 1 })
    expect(test.store.calls.filter((call) => isStatus(call))).toHaveLength(1)
  })

  it('adds one feed batch while the feed is watched', async () => {
    const { test, visitor } = await prepared()
    await test.deps.repositories.feed.watch()
    test.store.resetCalls()
    await visitor.send([visitor.custom('signup')])
    expect(test.store.counts()).toMatchObject({ get: 1, put: 1, increment: 1, batchPut: 2 })
  })

  it('spends at most 2 + 3 x arms increments on campaign events', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, oneVariant())
    await warmUp(test)
    const visitor = createVisitor(test)
    const decided = await visitor.decide([visitor.sessionStart()])
    const token = decided.body.messages[0]?.token
    test.clock.advance(1000)
    test.store.resetCalls()
    await visitor.send([
      visitor.event('campaign_impression', { token }),
      visitor.event('campaign_click', { token }),
    ])
    expect(test.store.counts()).toEqual({
      get: 1,
      put: 1,
      delete: 0,
      query: 0,
      increment: 3,
      batchPut: 1,
      batchDelete: 0,
    })
  })

  it('spends one read and no write on a decide request without events, with a warm cache', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, oneVariant())
    await warmUp(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    test.store.resetCalls()
    const decided = await visitor.decide([])
    expect(decided.body.messages).toHaveLength(1)
    expect(test.store.counts()).toEqual({
      get: 1,
      put: 0,
      delete: 0,
      query: 0,
      increment: 0,
      batchPut: 0,
      batchDelete: 0,
    })
  })

  it('spends the budget of a plain batch on a decide request that carries events', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, oneVariant())
    await warmUp(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    test.store.resetCalls()
    const decided = await visitor.decide([visitor.pageView()])
    expect(decided.body.accepted).toBe(1)
    expect(decided.body.messages).toHaveLength(1)
    expect(test.store.counts()).toEqual({
      get: 1,
      put: 1,
      delete: 0,
      query: 0,
      increment: 1,
      batchPut: 1,
      batchDelete: 0,
    })
  })

  it('spends two reads for a visitor that is linked to a user', async () => {
    const test = await createTestApplication()
    await warmUp(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), await visitor.userLink('user-1')])
    test.clock.advance(1000)
    test.store.resetCalls()
    await visitor.send([visitor.pageView()])
    expect(test.store.counts()).toMatchObject({ get: 2, put: 1, query: 0, increment: 1, batchPut: 1 })
  })
})
