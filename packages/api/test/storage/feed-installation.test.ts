import { expect, it } from 'vitest'
import { InvalidCursorError, TransientStoreError } from '../../src/kernel/ports/document-store.js'
import { createEnvironmentRepository } from '../../src/storage/environment.js'
import type { EnvironmentRepository } from '../../src/storage/environment.js'
import { createLiveFeedRepository } from '../../src/storage/feed.js'
import { createInstallationRepository } from '../../src/storage/installation.js'
import { hex, storedEvent } from './fixtures.js'
import { describeEachStore } from './harness.js'
import type { StorageHarness } from './harness.js'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

describeEachStore('live feed repository', (open) => {
  it('copies nothing until somebody watches, and stops ten minutes after the last watch', async () => {
    const harness = await open()
    const feed = createLiveFeedRepository({ store: harness.store, clock: harness.clock, enabled: true })
    const now = harness.clock.now()
    expect(feed.isWatched()).toBe(false)
    expect(await feed.copy([storedEvent(1, now)])).toBe(0)
    expect(harness.store.calls).toHaveLength(0)
    expect(await feed.watch()).toEqual({ untilMs: now + 10 * MINUTE_MS })
    expect(feed.isWatched()).toBe(true)
    harness.store.resetCalls()
    expect(await feed.copy([storedEvent(1, now), storedEvent(2, now)])).toBe(2)
    expect(harness.store.counts()).toMatchObject({ batchPut: 1, put: 0, get: 0 })
    harness.clock.advance(10 * MINUTE_MS)
    expect(feed.isWatched()).toBe(false)
    expect(await feed.copy([storedEvent(3, harness.clock.now())])).toBe(0)
  })

  it('learns the watch state of another instance with one read', async () => {
    const harness = await open()
    const watcher = createLiveFeedRepository({ store: harness.store, clock: harness.clock, enabled: true })
    const other = createLiveFeedRepository({ store: harness.store, clock: harness.clock, enabled: true })
    await watcher.watch()
    expect(other.isWatched()).toBe(false)
    harness.store.resetCalls()
    await other.refresh()
    expect(harness.store.counts()).toMatchObject({ get: 1 })
    expect(harness.store.writes()).toBe(0)
    expect(other.isWatched()).toBe(true)
    await harness.store.inner.put({ pk: 'META', sk: 'FEED', data: { until: 'soon' } })
    await other.refresh()
    expect(other.isWatched()).toBe(false)
  })

  it('does nothing at all when the feed is switched off', async () => {
    const harness = await open()
    const feed = createLiveFeedRepository({ store: harness.store, clock: harness.clock, enabled: false })
    await harness.store.inner.put({ pk: 'META', sk: 'FEED', data: { until: harness.clock.now() + HOUR_MS } })
    await feed.refresh()
    expect(feed.isWatched()).toBe(false)
    expect(await feed.copy([storedEvent(1, harness.clock.now())])).toBe(0)
    expect(harness.store.calls).toHaveLength(0)
  })

  it('copies at most a burst of 20 events and then 5 per second', async () => {
    const harness = await open()
    const feed = createLiveFeedRepository({ store: harness.store, clock: harness.clock, enabled: true })
    await feed.watch()
    const now = harness.clock.now()
    const many = Array.from({ length: 30 }, (_, index) => storedEvent(index + 1, now))
    expect(await feed.copy(many)).toBe(20)
    harness.store.resetCalls()
    expect(await feed.copy(many.slice(20))).toBe(0)
    expect(harness.store.calls).toHaveLength(0)
    harness.clock.advance(1000)
    expect(await feed.copy(many.slice(20))).toBe(5)
    expect(harness.store.counts()).toMatchObject({ batchPut: 1 })
  })

  it('lists the last 24 hours newest first across hour partitions, filtered and paged', async () => {
    const harness = await open()
    const feed = createLiveFeedRepository({ store: harness.store, clock: harness.clock, enabled: true })
    const start = harness.clock.now()
    for (let index = 1; index <= 6; index += 1) {
      await feed.watch()
      const changes = index % 2 === 0 ? { name: 'purchase' } : {}
      expect(await feed.copy([storedEvent(index, harness.clock.now(), changes)])).toBe(1)
      harness.clock.advance(25 * MINUTE_MS)
    }
    const all = await feed.list({ limit: 50 })
    expect(all.items.map((event) => event.id)).toEqual(
      [6, 5, 4, 3, 2, 1].map((index) => storedEvent(index, 0).id),
    )
    expect(all.cursor).toBeNull()
    const named = await feed.list({ limit: 50, name: 'purchase' })
    expect(named.items.map((event) => event.id)).toEqual([6, 4, 2].map((index) => storedEvent(index, 0).id))
    expect((await feed.list({ limit: 50, type: 'screen_view' })).items).toEqual([])
    const collected: string[] = []
    let cursor: string | undefined
    for (let page = 0; page < 30; page += 1) {
      const result = await feed.list({ limit: 2, ...(cursor === undefined ? {} : { cursor }) })
      collected.push(...result.items.map((event) => event.id))
      if (result.cursor === null) break
      cursor = result.cursor
    }
    expect(collected).toEqual(all.items.map((event) => event.id))
    await expect(feed.list({ limit: 2, cursor: 'f1.12.' })).rejects.toBeInstanceOf(InvalidCursorError)
    await expect(feed.list({ limit: 2, cursor: 'nonsense' })).rejects.toBeInstanceOf(InvalidCursorError)
    harness.clock.set(start + 24 * HOUR_MS + 30 * MINUTE_MS)
    const later = await feed.list({ limit: 50 })
    expect(later.items.map((event) => event.id)).toEqual(
      [6, 5, 4, 3].map((index) => storedEvent(index, 0).id),
    )
    harness.clock.set(start + 27 * HOUR_MS)
    expect((await feed.list({ limit: 50 })).items).toEqual([])
    expect((await harness.store.inner.query('FEED#2026120100')).items).toEqual([])
  })
})

describeEachStore('installation status repository', (open) => {
  it('writes an accepted batch at most once per platform every five minutes', async () => {
    const harness = await open()
    const installation = createInstallationRepository({ store: harness.store, clock: harness.clock })
    expect(await installation.recordAccepted('web', '1.2.3')).toBe(true)
    expect(harness.store.counts()).toMatchObject({ get: 1, put: 1 })
    harness.store.resetCalls()
    harness.clock.advance(5 * MINUTE_MS - 1)
    expect(await installation.recordAccepted('web', '1.2.4')).toBe(false)
    expect(harness.store.calls).toHaveLength(0)
    expect(await installation.recordAccepted('ios', undefined)).toBe(true)
    harness.store.resetCalls()
    harness.clock.advance(1)
    expect(await installation.recordAccepted('web', '1.2.4')).toBe(true)
    expect(harness.store.counts()).toMatchObject({ get: 0, put: 1 })
    const status = await installation.status()
    expect(status.web).toMatchObject({ clientVersion: '1.2.4' })
    expect(status.ios?.lastAcceptedAt).toBeDefined()
    expect(status.ios?.clientVersion).toBeUndefined()
    expect(status.android).toBeUndefined()
  })

  it('keeps the last rejection beside the last accepted batch, each with its own interval', async () => {
    const harness = await open()
    const installation = createInstallationRepository({ store: harness.store, clock: harness.clock })
    await installation.recordAccepted('android', '2.0.0')
    expect(await installation.recordRejected('android', 'invalid_client_key')).toBe(true)
    expect(await installation.recordRejected('android', 'origin_not_allowed')).toBe(false)
    const other = createInstallationRepository({ store: harness.store, clock: harness.clock })
    expect(await other.recordAccepted('android', '2.0.1')).toBe(true)
    const status = await other.status()
    expect(status.android).toMatchObject({
      clientVersion: '2.0.1',
      lastRejectionReason: 'invalid_client_key',
    })
    expect(status.android?.lastRejectedAt).toBeDefined()
  })

  it('never fails the request when the status cannot be written', async () => {
    const harness = await open()
    const installation = createInstallationRepository({ store: harness.store, clock: harness.clock })
    harness.store.failNext('put', { error: new TransientStoreError() })
    expect(await installation.recordAccepted('ios', '1.0.0')).toBe(false)
    expect(await installation.recordAccepted('ios', '1.0.0')).toBe(false)
    harness.clock.advance(5 * MINUTE_MS)
    expect(await installation.recordAccepted('ios', '1.0.0')).toBe(true)
    expect(Object.keys(await installation.status())).toEqual(['ios'])
  })
})

function environmentOf(harness: StorageHarness, changes: { timezone?: string } = {}): EnvironmentRepository {
  return createEnvironmentRepository({
    store: harness.store,
    metaKey: harness.secrets.keys.meta,
    environment: harness.config.env,
    timezone: changes.timezone ?? harness.config.timezone,
  })
}

describeEachStore('environment marker', (open) => {
  it('is written once and then matches the same keys and time zone', async () => {
    const harness = await open()
    const environment = environmentOf(harness)
    expect(await environment.read()).toBeNull()
    expect(await environment.verify()).toBe('match')
    const marker = await environment.read()
    expect(marker?.version).toBe(1)
    expect(marker?.value).toMatchObject({ timezone: harness.config.timezone, bootstrapped: false })
    expect(marker?.value.check).toMatch(/^[0-9a-f]{64}$/)
    harness.store.resetCalls()
    expect(await environment.verify()).toBe('match')
    expect(harness.store.counts()).toMatchObject({ get: 1 })
    expect(harness.store.writes()).toBe(0)
  })

  it('reports a different time zone and different keys', async () => {
    const harness = await open()
    await environmentOf(harness).verify()
    expect(await environmentOf(harness, { timezone: 'Asia/Tokyo' }).verify()).toBe('timezone_mismatch')
    const marker = await environmentOf(harness).read()
    if (marker === null) throw new Error('the marker is missing')
    await harness.store.inner.put({ pk: 'META', sk: 'ENV', data: { ...marker.value, check: hex('0') } })
    expect(await environmentOf(harness).verify()).toBe('key_mismatch')
    await harness.store.inner.put({ pk: 'META', sk: 'ENV', data: { timezone: 'UTC' } })
    await expect(environmentOf(harness).verify()).rejects.toMatchObject({ name: 'StoredDataError' })
  })

  it('remembers which recovery values were applied', async () => {
    const harness = await open()
    const environment = environmentOf(harness)
    const marker = await environment.establish()
    const fingerprint = await environment.recoveryFingerprint('Owner@example.com', 'scrypt.x')
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(await environment.recoveryFingerprint('owner@example.com', 'scrypt.x')).toBe(fingerprint)
    expect(await environment.recoveryFingerprint('owner@example.com', 'scrypt.y')).not.toBe(fingerprint)
    expect(environment.hasRecovery(marker.value, fingerprint)).toBe(false)
    const next = { ...marker.value, bootstrapped: true, recoveryApplied: [fingerprint] }
    const updated = await environment.update(next, marker.version)
    expect(updated.version).toBe(2)
    expect(environment.hasRecovery(updated.value, fingerprint)).toBe(true)
    await expect(environment.update(next, marker.version)).rejects.toMatchObject({
      name: 'ConditionFailedError',
    })
  })
})
