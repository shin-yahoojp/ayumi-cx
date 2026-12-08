import type { Campaign } from '@ayumi-cx/core'
import { expect, it } from 'vitest'
import { TransientStoreError } from '../../src/kernel/ports/document-store.js'
import { createStorage } from '../../src/storage/index.js'
import type { Storage } from '../../src/storage/index.js'
import { keys } from '../../src/storage/keys.js'
import { LIVE_SET_REFRESH_MS } from '../../src/storage/live-set.js'
import {
  PAUSE_EFFECTS,
  PUBLISH_EFFECTS,
  campaignId,
  campaignOf,
  contentOf,
  createRecordingLogger,
  definitionOf,
  published,
  variantId,
} from './fixtures.js'
import type { RecordingLogger } from './fixtures.js'
import { describeEachStore } from './harness.js'
import type { StorageHarness } from './harness.js'

interface Instance {
  readonly storage: Storage
  readonly logger: RecordingLogger
}

function instanceOf(harness: StorageHarness): Instance {
  const logger = createRecordingLogger()
  const storage = createStorage({
    store: harness.store,
    config: harness.config,
    secrets: harness.secrets,
    clock: harness.clock,
    random: harness.random,
    logger,
  })
  return { storage, logger }
}

async function publish(storage: Storage, campaign: Campaign): Promise<void> {
  const created = await storage.repositories.campaigns.create(campaign)
  await storage.repositories.campaigns.commit(created, published(campaign), PUBLISH_EFFECTS, { segments: {} })
}

async function current(storage: Storage, index: number): Promise<Campaign> {
  return { ...campaignOf(index), sanitizer: await storage.sanitizerStamp() }
}

describeEachStore('live set cache', (open) => {
  it('loads the live snapshots with their compiled content and the event-name registry', async () => {
    const harness = await open()
    const { storage } = instanceOf(harness)
    await publish(storage, {
      ...(await current(storage, 1)),
      definition: definitionOf({
        priority: 100,
        variants: [
          {
            id: variantId(1),
            name: 'First',
            allocation: 5000,
            enabled: true,
            content: contentOf('<p>Hello {{profile.plan}}</p>'),
          },
          {
            id: variantId(2),
            name: 'Second',
            allocation: 5000,
            enabled: false,
            content: contentOf('<p>Hi {{profile.city}}</p>'),
          },
        ],
      }),
    })
    await publish(storage, { ...(await current(storage, 2)), definition: definitionOf({ priority: 900 }) })
    await storage.repositories.campaigns.create(campaignOf(3))
    await storage.repositories.eventNames.register(['signup'], 'server')
    const liveSet = await storage.liveSet.get()
    expect(liveSet.campaigns.map((campaign) => campaign.campaignId)).toEqual([campaignId(2), campaignId(1)])
    expect(liveSet.campaigns.map((campaign) => campaign.status)).toEqual(['published', 'published'])
    expect(liveSet.campaigns[1]?.requiredVariables).toEqual(['plan'])
    expect(liveSet.campaigns[1]?.live.experimentRevision).toBe(1)
    expect([...(liveSet.compiled.get(campaignId(1))?.keys() ?? [])]).toEqual([variantId(1), variantId(2)])
    expect(liveSet.compiled.has(campaignId(3))).toBe(false)
    expect([...liveSet.registeredEventNames]).toEqual(['signup'])
    expect(liveSet.resanitized.size).toBe(0)
    expect(liveSet.loadedAt).toBe(harness.clock.now())
    expect(Object.isFrozen(liveSet)).toBe(true)
  })

  it('answers from memory for 30 seconds, then refreshes with two queries and reloads nothing unchanged', async () => {
    const harness = await open()
    const { storage } = instanceOf(harness)
    await publish(storage, await current(storage, 1))
    await publish(storage, await current(storage, 2))
    harness.store.resetCalls()
    const first = await storage.liveSet.get()
    expect(harness.store.counts()).toMatchObject({ query: 4, get: 3 })
    expect(harness.store.writes()).toBe(0)
    harness.store.resetCalls()
    harness.clock.advance(LIVE_SET_REFRESH_MS - 1)
    expect(await storage.liveSet.get()).toBe(first)
    expect(harness.store.calls).toHaveLength(0)
    harness.clock.advance(1)
    const second = await storage.liveSet.get()
    expect(second).not.toBe(first)
    expect(second.loadedAt).toBe(harness.clock.now())
    expect(harness.store.calls.map((call) => `${call.operation} ${call.pk}`).sort()).toEqual([
      'get META',
      'query EVENT_NAME',
      'query LIVE',
    ])
    expect(second.compiled.get(campaignId(1))).toBe(first.compiled.get(campaignId(1)))
    expect(harness.store.writes()).toBe(0)
  })

  it('shares one refresh between requests that arrive together', async () => {
    const harness = await open()
    const { storage } = instanceOf(harness)
    await publish(storage, await current(storage, 1))
    harness.store.resetCalls()
    const [left, right] = await Promise.all([storage.liveSet.get(), storage.liveSet.get()])
    expect(left).toBe(right)
    expect(harness.store.count('query')).toBe(3)
  })

  it('sees a campaign write of its own instance at once and reloads only that campaign', async () => {
    const harness = await open()
    const here = instanceOf(harness).storage
    const elsewhere = instanceOf(harness).storage
    await publish(here, await current(here, 1))
    await publish(here, await current(here, 2))
    const before = await here.liveSet.get()
    expect((await elsewhere.liveSet.get()).campaigns.map((campaign) => campaign.status)).toEqual([
      'published',
      'published',
    ])
    harness.clock.advance(1000)
    const loaded = await here.repositories.campaigns.get(campaignId(1))
    if (loaded === null) throw new Error('the campaign is missing')
    await here.repositories.campaigns.commit(loaded, { ...loaded.campaign, status: 'paused' }, PAUSE_EFFECTS)
    harness.store.resetCalls()
    const after = await here.liveSet.get()
    expect(after.campaigns.map((campaign) => campaign.status)).toEqual(['paused', 'published'])
    expect(harness.store.calls.map((call) => `${call.operation} ${call.pk}`).sort()).toEqual([
      `get CAMPAIGN`,
      'get META',
      `query CAMPAIGN_CONTENT#${campaignId(1)}`,
      'query EVENT_NAME',
      'query LIVE',
    ])
    expect(after.compiled.get(campaignId(2))).toBe(before.compiled.get(campaignId(2)))
    const stale = await elsewhere.liveSet.get()
    expect(stale.campaigns.map((campaign) => campaign.status)).toEqual(['published', 'published'])
    harness.clock.advance(LIVE_SET_REFRESH_MS - 1000)
    const fresh = await elsewhere.liveSet.get()
    expect(fresh.campaigns.map((campaign) => campaign.status)).toEqual(['paused', 'published'])
  })

  it('drops a campaign whose live entry is gone and picks up a new event name of its own instance', async () => {
    const harness = await open()
    const { storage } = instanceOf(harness)
    await publish(storage, await current(storage, 1))
    expect((await storage.liveSet.get()).campaigns).toHaveLength(1)
    await storage.repositories.eventNames.register(['purchase'], 'referenced')
    expect([...(await storage.liveSet.get()).registeredEventNames]).toEqual(['purchase'])
    await harness.store.inner.delete(keys.liveEntry(campaignId(1)).pk, keys.liveEntry(campaignId(1)).sk)
    expect((await storage.liveSet.get()).campaigns).toHaveLength(1)
    storage.liveSet.invalidate()
    const liveSet = await storage.liveSet.get()
    expect(liveSet.campaigns).toEqual([])
    expect(liveSet.compiled.size).toBe(0)
  })

  it('sanitizes content again in memory when its stamp is outdated, and never writes', async () => {
    const harness = await open()
    const { storage } = instanceOf(harness)
    const unsafe = '<p onclick="go()">Offer</p><script>go()</script>'
    const variants = [
      { id: variantId(1), name: 'First', allocation: 10000, enabled: true, content: contentOf(unsafe) },
    ]
    await publish(storage, { ...campaignOf(1), definition: definitionOf({ variants }) })
    await publish(storage, { ...(await current(storage, 2)), definition: definitionOf({ variants }) })
    const stored = await harness.store.inner.query(`CAMPAIGN_CONTENT#${campaignId(1)}`)
    harness.store.resetCalls()
    const liveSet = await storage.liveSet.get()
    expect([...liveSet.resanitized]).toEqual([campaignId(1)])
    const outdated = liveSet.campaigns.find((campaign) => campaign.campaignId === campaignId(1))
    const html = outdated?.definition.variants[0]?.content.html ?? ''
    expect(html).toContain('Offer')
    expect(html).not.toContain('script')
    expect(html).not.toContain('onclick')
    const trusted = liveSet.campaigns.find((campaign) => campaign.campaignId === campaignId(2))
    expect(trusted?.definition.variants[0]?.content.html).toBe(unsafe)
    expect(harness.store.writes()).toBe(0)
    expect(await harness.store.inner.query(`CAMPAIGN_CONTENT#${campaignId(1)}`)).toEqual(stored)
  })

  it('leaves out a campaign whose record cannot be read and says so in the log', async () => {
    const harness = await open()
    const { storage, logger } = instanceOf(harness)
    await publish(storage, await current(storage, 1))
    await publish(storage, await current(storage, 2))
    const key = keys.campaign(campaignId(1))
    const record = await harness.store.inner.get(key.pk, key.sk)
    await harness.store.inner.put({ ...key, data: { campaign: 'broken' } })
    const liveSet = await storage.liveSet.get()
    expect(liveSet.campaigns.map((campaign) => campaign.campaignId)).toEqual([campaignId(2)])
    expect(logger.records.filter((entry) => entry.event === 'live_campaign_skipped')).toHaveLength(1)
    expect(logger.records.every((entry) => entry.level !== 'error')).toBe(true)
    await harness.store.inner.put({ ...key, data: record?.data })
    harness.clock.advance(LIVE_SET_REFRESH_MS)
    expect((await storage.liveSet.get()).campaigns).toHaveLength(2)
  })

  it('fails the refresh when the database is unavailable and recovers on the next request', async () => {
    const harness = await open()
    const { storage } = instanceOf(harness)
    await publish(storage, await current(storage, 1))
    harness.store.failNext('query', { error: new TransientStoreError(), when: (call) => call.pk === 'LIVE' })
    await expect(storage.liveSet.get()).rejects.toBeInstanceOf(TransientStoreError)
    expect((await storage.liveSet.get()).campaigns).toHaveLength(1)
    harness.clock.advance(LIVE_SET_REFRESH_MS)
    harness.store.failNext('get', {
      error: new TransientStoreError(),
      when: (call) => call.pk === 'CAMPAIGN',
    })
    const loaded = await harness.store.inner.get(
      keys.liveEntry(campaignId(1)).pk,
      keys.liveEntry(campaignId(1)).sk,
    )
    const data = loaded?.data as { seq: number; status: string }
    await harness.store.inner.put({ ...keys.liveEntry(campaignId(1)), data: { ...data, seq: data.seq + 1 } })
    await expect(storage.liveSet.get()).rejects.toBeInstanceOf(TransientStoreError)
    expect((await storage.liveSet.get()).campaigns).toHaveLength(1)
  })

  it('does not let an invalidated refresh mark the cache fresh', async () => {
    const harness = await open()
    const { storage } = instanceOf(harness)
    await publish(storage, await current(storage, 1))
    await storage.liveSet.get()
    harness.clock.advance(LIVE_SET_REFRESH_MS)
    const inFlight = storage.liveSet.get()
    storage.liveSet.invalidate()
    await inFlight
    harness.store.resetCalls()
    await storage.liveSet.get()
    expect(harness.store.count('query')).toBe(2)
    harness.store.resetCalls()
    await storage.liveSet.get()
    expect(harness.store.calls).toHaveLength(0)
  })
})
