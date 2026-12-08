import type { CounterDelta } from '@ayumi-cx/core'
import { expect, it } from 'vitest'
import { TransientStoreError } from '../../src/kernel/ports/document-store.js'
import { createEventsRepository } from '../../src/storage/events.js'
import { StorageKeyError, keys } from '../../src/storage/keys.js'
import { createStatisticsRepository, shardOf } from '../../src/storage/statistics.js'
import { campaignId, eventId, storedEvent, userKey, variantId, visitorId } from './fixtures.js'
import { describeEachStore } from './harness.js'

const DAY_MS = 86_400_000
const SUBJECT = `v:${visitorId(1)}`

describeEachStore('events repository', (open) => {
  it('stores a batch with one call under the keys of the catalogue', async () => {
    const harness = await open()
    const events = createEventsRepository({ store: harness.store, retention: harness.config })
    const now = harness.clock.now()
    await events.store(SUBJECT, [storedEvent(1, now), storedEvent(2, now + 5)])
    expect(harness.store.counts()).toMatchObject({ batchPut: 1, put: 0, get: 0, query: 0 })
    const key = keys.event(SUBJECT, now, eventId(1))
    const stored = await harness.store.inner.get(key.pk, key.sk)
    expect(stored?.data).toEqual(storedEvent(1, now))
    expect(stored?.expiresAt).toBe((now + 180 * DAY_MS) / 1000)
  })

  it('does not call the store for an empty batch and overwrites on a retry', async () => {
    const harness = await open()
    const events = createEventsRepository({ store: harness.store, retention: harness.config })
    await events.store(SUBJECT, [])
    expect(harness.store.calls).toHaveLength(0)
    const now = harness.clock.now()
    await events.store(SUBJECT, [storedEvent(1, now)])
    await events.store(SUBJECT, [storedEvent(1, now)])
    expect((await events.history(SUBJECT, { limit: 10 })).items).toHaveLength(1)
  })

  it('derives the key from the client timestamp and the expiry from occurredAt', async () => {
    const harness = await open({ AYUMI_EVENT_RETENTION_DAYS: '30' })
    const events = createEventsRepository({ store: harness.store, retention: harness.config })
    const now = harness.clock.now()
    const occurredAt = new Date(now - DAY_MS).toISOString()
    await events.store(SUBJECT, [storedEvent(1, now, { occurredAt })])
    const key = keys.event(SUBJECT, now, eventId(1))
    expect((await harness.store.inner.get(key.pk, key.sk))?.expiresAt).toBe((now + 29 * DAY_MS) / 1000)
    harness.clock.set(now + 29 * DAY_MS)
    expect((await events.history(SUBJECT, { limit: 10 })).items).toEqual([])
  })

  it('refuses an event whose timestamp does not fit 13 digits', async () => {
    const harness = await open()
    const events = createEventsRepository({ store: harness.store, retention: harness.config })
    const late = storedEvent(1, harness.clock.now(), { timestamp: '2300-01-01T00:00:00.000Z' })
    await expect(events.store(SUBJECT, [late])).rejects.toBeInstanceOf(StorageKeyError)
    expect(harness.store.calls).toHaveLength(0)
  })

  it('pages the history of a subject newest first and keeps subjects apart', async () => {
    const harness = await open()
    const events = createEventsRepository({ store: harness.store, retention: harness.config })
    const now = harness.clock.now()
    await events.store(
      SUBJECT,
      [1, 2, 3].map((index) => storedEvent(index, now + index)),
    )
    await events.store(`u:${userKey('A')}`, [storedEvent(9, now)])
    const first = await events.history(SUBJECT, { limit: 2 })
    expect(first.items.map((event) => event.id)).toEqual([eventId(3), eventId(2)])
    const second = await events.history(SUBJECT, { limit: 2, cursor: first.cursor ?? '' })
    expect(second.items.map((event) => event.id)).toEqual([eventId(1)])
    expect(second.cursor).toBeNull()
    expect((await events.history(`u:${userKey('A')}`, { limit: 5 })).items).toHaveLength(1)
  })

  it('erases a partition in resumable pages, optionally only the selected events', async () => {
    const harness = await open()
    const events = createEventsRepository({ store: harness.store, retention: harness.config })
    const now = harness.clock.now()
    const mine = `u:${userKey('A')}`
    await events.store(SUBJECT, [
      storedEvent(1, now + 1, { profileId: mine }),
      storedEvent(2, now + 2),
      storedEvent(3, now + 3, { profileId: mine }),
      storedEvent(4, now + 4, { profileId: `u:${userKey('B')}` }),
    ])
    harness.store.resetCalls()
    const select = (event: { profileId: string }): boolean => event.profileId === mine
    const first = await events.erase(SUBJECT, { limit: 2, select })
    expect(first.erased).toBe(1)
    expect(harness.store.counts()).toMatchObject({ query: 1, batchDelete: 1 })
    const second = await events.erase(SUBJECT, { limit: 2, select, cursor: first.cursor ?? '' })
    expect(second).toEqual({ erased: 1, cursor: null })
    expect((await events.history(SUBJECT, { limit: 10 })).items.map((event) => event.id)).toEqual([
      eventId(4),
      eventId(2),
    ])
    const again = await events.erase(SUBJECT, { limit: 10, select })
    expect(again).toEqual({ erased: 0, cursor: null })
    expect(await events.erase(SUBJECT, { limit: 10 })).toEqual({ erased: 2, cursor: null })
    expect((await events.history(SUBJECT, { limit: 10 })).items).toEqual([])
  })

  it('erases a document it cannot read instead of keeping it', async () => {
    const harness = await open()
    const events = createEventsRepository({ store: harness.store, retention: harness.config })
    const key = keys.event(SUBJECT, harness.clock.now(), eventId(1))
    await harness.store.inner.put({ ...key, data: { broken: true } })
    await expect(events.history(SUBJECT, { limit: 10 })).rejects.toMatchObject({ name: 'StoredDataError' })
    expect(await events.erase(SUBJECT, { limit: 10, select: () => false })).toEqual({
      erased: 1,
      cursor: null,
    })
  })
})

function daily(day: string, fields: Record<string, number>): CounterDelta {
  return { kind: 'daily', day, fields }
}

function campaign(day: string, arm: string, fields: Record<string, number>, revision = 1): CounterDelta {
  return { kind: 'campaign', campaignId: campaignId(1), revision, arm, day, fields }
}

describeEachStore('statistics repository', (open) => {
  it('coalesces the deltas of a request into one increment per counter document', async () => {
    const harness = await open()
    const statistics = createStatisticsRepository({ store: harness.store, shards: 4 })
    const outcome = await statistics.increment([
      {
        profileId: SUBJECT,
        deltas: [
          daily('20261201', { 'e:page_view': 2, sessions: 1 }),
          daily('20261201', { 'e:page_view': 1, activeProfiles: 1 }),
          daily('20261202', { 'e:custom:signup': 1 }),
          campaign('20261201', variantId(1), { impressions: 1, exposures: 1 }),
          campaign('20261202', variantId(1), { clicks: 1 }),
          campaign('20261201', variantId(1), { impressions: 2 }),
        ],
      },
    ])
    expect(outcome).toEqual({ documents: 5, failed: 0 })
    expect(harness.store.counts()).toMatchObject({ increment: 5, put: 0, get: 0, query: 0, batchPut: 0 })
    const shard = shardOf(SUBJECT, 4)
    const day = keys.dailyCounters('20261201', shard)
    expect((await harness.store.inner.get(day.pk, day.sk))?.data).toEqual({
      'e:page_view': 3,
      sessions: 1,
      activeProfiles: 1,
    })
    const total = keys.campaignRevisionCounters(campaignId(1), 1, variantId(1), shard)
    expect((await harness.store.inner.get(total.pk, total.sk))?.data).toEqual({
      impressions: 3,
      exposures: 1,
      clicks: 1,
    })
  })

  it('stays within 2 + 3 x arms increments for events on two days', async () => {
    const harness = await open()
    const statistics = createStatisticsRepository({ store: harness.store, shards: 4 })
    const arms = [variantId(1), 'holdout']
    const deltas = [daily('20261201', { sessions: 1 }), daily('20261202', { sessions: 1 })]
    for (const arm of arms) {
      deltas.push(campaign('20261201', arm, { exposures: 1 }), campaign('20261202', arm, { exposures: 1 }))
    }
    const outcome = await statistics.increment([{ profileId: SUBJECT, deltas }])
    expect(outcome.documents).toBe(2 + 3 * arms.length)
    expect(harness.store.count('increment')).toBe(8)
  })

  it('writes nothing for empty deltas', async () => {
    const harness = await open()
    const statistics = createStatisticsRepository({ store: harness.store, shards: 4 })
    expect(await statistics.increment([])).toEqual({ documents: 0, failed: 0 })
    expect(await statistics.increment([{ profileId: SUBJECT, deltas: [daily('20261201', {})] }])).toEqual({
      documents: 0,
      failed: 0,
    })
    expect(harness.store.calls).toHaveLength(0)
  })

  it('spreads profiles over shards and sums the shards when reading', async () => {
    const harness = await open({ AYUMI_COUNTER_SHARDS: '8' })
    const statistics = createStatisticsRepository({
      store: harness.store,
      shards: harness.config.counterShards,
    })
    const shards = new Set<number>()
    for (let index = 1; index <= 40; index += 1) {
      const profileId = `v:${visitorId(index)}`
      shards.add(shardOf(profileId, 8))
      await statistics.increment([
        {
          profileId,
          deltas: [
            daily('20261130', { 'e:page_view': 1 }),
            daily('20261201', { 'e:page_view': 2, newProfiles: 1 }),
            campaign('20261201', variantId(1), { impressions: 1, exposedProfiles: 1 }),
            campaign('20261201', 'holdout', { exposures: 1 }),
            campaign('20261202', variantId(1), { clicks: 1 }, 2),
          ],
        },
      ])
    }
    expect(shards.size).toBeGreaterThan(1)
    expect([...shards].every((shard) => shard >= 0 && shard < 8)).toBe(true)
    expect(await statistics.daily('20261130', '20261201')).toEqual([
      { day: '20261130', fields: { 'e:page_view': 40 } },
      { day: '20261201', fields: { 'e:page_view': 80, newProfiles: 40 } },
    ])
    expect(await statistics.daily('20261201', '20261201')).toEqual([
      { day: '20261201', fields: { 'e:page_view': 80, newProfiles: 40 } },
    ])
    expect(await statistics.daily('20261202', '20270115')).toEqual([])
    const totals = await statistics.campaignTotals(campaignId(1), 1)
    expect(totals).toHaveLength(2)
    expect(totals).toContainEqual({ arm: variantId(1), counters: { impressions: 40, exposedProfiles: 40 } })
    expect(totals).toContainEqual({ arm: 'holdout', counters: { exposures: 40 } })
    expect(await statistics.campaignTotals(campaignId(1), 2)).toEqual([
      { arm: variantId(1), counters: { clicks: 40 } },
    ])
    expect(await statistics.campaignTotals(campaignId(1), 3)).toEqual([])
    const days = await statistics.campaignDaily(campaignId(1), 1, '20261201', '20261231')
    expect(days).toHaveLength(2)
    expect(days).toContainEqual({ day: '20261201', arm: 'holdout', counters: { exposures: 40 } })
    expect(await statistics.campaignDaily(campaignId(1), 1, '20261202', '20261231')).toEqual([])
    expect(await statistics.campaignDaily(campaignId(1), 2, '20261101', '20261202')).toEqual([
      { day: '20261202', arm: variantId(1), counters: { clicks: 40 } },
    ])
  })

  it('reports a failed increment without repeating it, so that nothing is counted twice', async () => {
    const harness = await open()
    const statistics = createStatisticsRepository({ store: harness.store, shards: 1 })
    harness.store.failNext('increment', { timing: 'after' })
    const outcome = await statistics.increment([
      {
        profileId: SUBJECT,
        deltas: [daily('20261201', { sessions: 1 }), daily('20261202', { sessions: 1 })],
      },
    ])
    expect(outcome).toEqual({ documents: 2, failed: 1 })
    expect(harness.store.count('increment')).toBe(2)
    expect(await statistics.daily('20261201', '20261202')).toEqual([
      { day: '20261201', fields: { sessions: 1 } },
      { day: '20261202', fields: { sessions: 1 } },
    ])
  })

  it('refuses a malformed range, an unknown shard count and a store that keeps failing a read', async () => {
    const harness = await open()
    const statistics = createStatisticsRepository({ store: harness.store, shards: 2 })
    await expect(statistics.daily('20261202', '20261201')).rejects.toBeInstanceOf(RangeError)
    await expect(statistics.daily('2026-12-01', '20261201')).rejects.toBeInstanceOf(RangeError)
    await expect(statistics.daily('20200101', '20261201')).rejects.toBeInstanceOf(RangeError)
    expect(() => createStatisticsRepository({ store: harness.store, shards: 0 })).toThrow(RangeError)
    expect(() => createStatisticsRepository({ store: harness.store, shards: 257 })).toThrow(RangeError)
    harness.store.failNext('query')
    await expect(statistics.campaignTotals(campaignId(1), 1)).rejects.toBeInstanceOf(TransientStoreError)
  })
})
