import { normalizeSegmentName, sha256Hex } from '@ayumi-cx/core'
import type { Segment } from '@ayumi-cx/core'
import { expect, it } from 'vitest'
import { ConditionFailedError } from '../../src/kernel/ports/document-store.js'
import { StorageLimitError } from '../../src/storage/documents.js'
import { createEventNamesRepository } from '../../src/storage/event-names.js'
import type { EventNamesRepository } from '../../src/storage/event-names.js'
import { keys } from '../../src/storage/keys.js'
import { createPreviewCodesRepository } from '../../src/storage/preview-codes.js'
import { SegmentNameTakenError, createSegmentsRepository } from '../../src/storage/segments.js'
import { TIMEZONE, campaignId, operatorId, segmentId, variantId } from './fixtures.js'
import { describeEachStore } from './harness.js'
import type { StorageHarness } from './harness.js'

const DAY_MS = 86_400_000

function segmentOf(index: number, name: string): Segment {
  return {
    id: segmentId(index),
    name,
    rule: { kind: 'group', op: 'and', children: [] },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    createdBy: operatorId(1),
    updatedBy: operatorId(1),
    version: 0,
  }
}

async function nameDoc(harness: StorageHarness, name: string): Promise<unknown> {
  const key = keys.segmentName(await sha256Hex(normalizeSegmentName(name)))
  return (await harness.store.inner.get(key.pk, key.sk))?.data
}

describeEachStore('segments repository', (open) => {
  it('creates in the order name, segment and keeps names unique after trimming and lower-casing', async () => {
    const harness = await open()
    const segments = createSegmentsRepository({ store: harness.store })
    const created = await segments.create(segmentOf(1, 'Loyal Buyers'))
    expect(created.version).toBe(1)
    const puts = harness.store.calls.filter((call) => call.operation === 'put').map((call) => call.pk)
    expect(puts).toEqual(['SEGMENT_NAME', 'SEGMENT'])
    expect(await nameDoc(harness, ' loyal buyers ')).toEqual({ segmentId: segmentId(1) })
    const refused = segments.create(segmentOf(2, '  LOYAL buyers'))
    await expect(refused).rejects.toBeInstanceOf(SegmentNameTakenError)
    await expect(refused).rejects.toMatchObject({ segmentId: segmentId(1) })
    expect(await segments.get(segmentId(2))).toBeNull()
    expect(await segments.list()).toEqual([created])
  })

  it('overwrites a name document whose segment does not exist', async () => {
    const harness = await open()
    const segments = createSegmentsRepository({ store: harness.store })
    harness.store.failNext('put', { when: (call) => call.pk === 'SEGMENT' })
    await expect(segments.create(segmentOf(1, 'Loyal'))).rejects.toMatchObject({
      name: 'TransientStoreError',
    })
    expect(await nameDoc(harness, 'Loyal')).toEqual({ segmentId: segmentId(1) })
    await segments.create(segmentOf(2, 'Loyal'))
    expect(await nameDoc(harness, 'Loyal')).toEqual({ segmentId: segmentId(2) })
    await segments.create(segmentOf(1, 'Other'))
  })

  it('renames in the order new name, segment, removal of the previous name', async () => {
    const harness = await open()
    const segments = createSegmentsRepository({ store: harness.store })
    const created = await segments.create(segmentOf(1, 'Loyal'))
    await segments.create(segmentOf(2, 'Taken'))
    await expect(segments.update({ ...created, name: 'taken' }, 1)).rejects.toBeInstanceOf(
      SegmentNameTakenError,
    )
    harness.store.resetCalls()
    const renamed = await segments.update({ ...created, name: 'Faithful' }, 1)
    const writes = harness.store.calls
      .filter((call) => call.operation === 'put' || call.operation === 'delete')
      .map((call) => `${call.operation} ${call.pk ?? ''}`)
    expect(writes).toEqual(['put SEGMENT_NAME', 'put SEGMENT', 'delete SEGMENT_NAME'])
    expect(renamed).toMatchObject({ name: 'Faithful', version: 2 })
    expect(await nameDoc(harness, 'Loyal')).toBeUndefined()
    expect(await nameDoc(harness, 'Faithful')).toEqual({ segmentId: segmentId(1) })
    await expect(segments.update({ ...renamed, description: 'x' }, 1)).rejects.toBeInstanceOf(
      ConditionFailedError,
    )
    const same = await segments.update({ ...renamed, name: ' FAITHFUL ' }, 2)
    expect(same.version).toBe(3)
    expect(await nameDoc(harness, 'Faithful')).toEqual({ segmentId: segmentId(1) })
  })

  it('frees a name whose rename stopped after the name was claimed', async () => {
    const harness = await open()
    const segments = createSegmentsRepository({ store: harness.store })
    const created = await segments.create(segmentOf(1, 'Loyal'))
    harness.store.failNext('put', { when: (call) => call.pk === 'SEGMENT' })
    await expect(segments.update({ ...created, name: 'Faithful' }, 1)).rejects.toMatchObject({
      name: 'TransientStoreError',
    })
    const other = await segments.create(segmentOf(2, 'Faithful'))
    expect(other.name).toBe('Faithful')
    expect(await nameDoc(harness, 'Faithful')).toEqual({ segmentId: segmentId(2) })
  })

  it('removes the segment with its version and then its name', async () => {
    const harness = await open()
    const segments = createSegmentsRepository({ store: harness.store })
    await segments.create(segmentOf(1, 'Loyal'))
    await expect(segments.remove(segmentId(1), 7)).rejects.toBeInstanceOf(ConditionFailedError)
    expect(await segments.get(segmentId(1))).not.toBeNull()
    await segments.remove(segmentId(1), 1)
    expect(await segments.get(segmentId(1))).toBeNull()
    expect(await nameDoc(harness, 'Loyal')).toBeUndefined()
    await segments.create(segmentOf(3, 'Loyal'))
  })

  it('holds at most 200 segments', async () => {
    const harness = await open()
    const segments = createSegmentsRepository({ store: harness.store })
    const seeded = []
    for (let index = 1; index <= 200; index += 1) {
      const { version: _version, ...data } = segmentOf(index, `Segment ${String(index)}`)
      seeded.push({ ...keys.segment(segmentId(index)), data })
    }
    await harness.store.inner.batchPut(seeded)
    harness.store.resetCalls()
    await expect(segments.create(segmentOf(201, 'One more'))).rejects.toBeInstanceOf(StorageLimitError)
    expect(harness.store.writes()).toBe(0)
    expect(await segments.list()).toHaveLength(200)
  })
})

function registryOf(harness: StorageHarness, onChange?: () => void): EventNamesRepository {
  return createEventNamesRepository({
    store: harness.store,
    clock: harness.clock,
    timezone: TIMEZONE,
    ...(onChange === undefined ? {} : { onChange }),
  })
}

async function seedNames(
  harness: StorageHarness,
  count: number,
  source: string,
  atMs: number,
): Promise<void> {
  const docs = []
  for (let index = 0; index < count; index += 1) {
    const name = `${source}_${String(index).padStart(3, '0')}`
    const firstSeenAt = new Date(atMs + index).toISOString()
    docs.push({ ...keys.eventName(name), data: { name, source, firstSeenAt } })
  }
  await harness.store.inner.batchPut(docs)
}

describeEachStore('event-name registry', (open) => {
  it('registers a name with one read of the partition and one ifAbsent write', async () => {
    const harness = await open()
    let changes = 0
    const names = registryOf(harness, () => (changes += 1))
    const outcome = await names.register(['signup', 'signup'], 'observed')
    expect(outcome).toEqual({ registered: ['signup'], promoted: [], evicted: [], refused: [] })
    expect(harness.store.counts()).toMatchObject({ query: 1, put: 1, get: 0 })
    expect(changes).toBe(1)
    expect(await names.list()).toEqual([
      { name: 'signup', source: 'observed', firstSeenAt: new Date(harness.clock.now()).toISOString() },
    ])
    harness.store.resetCalls()
    expect((await names.register(['signup'], 'observed')).registered).toEqual([])
    expect(harness.store.writes()).toBe(0)
    expect(changes).toBe(1)
    expect(await names.register([], 'server')).toEqual({
      registered: [],
      promoted: [],
      evicted: [],
      refused: [],
    })
  })

  it('accepts at most 20 observed names per calendar day', async () => {
    const harness = await open()
    const names = registryOf(harness)
    const batch = Array.from({ length: 25 }, (_, index) => `seen_${String(index)}`)
    const outcome = await names.register(batch, 'observed')
    expect(outcome.registered).toHaveLength(20)
    expect(outcome.refused).toHaveLength(5)
    harness.store.resetCalls()
    expect((await names.register(['later'], 'observed')).refused).toEqual(['later'])
    expect(harness.store.calls).toHaveLength(0)
    harness.clock.advance(30_000)
    expect((await names.register(['later'], 'observed')).refused).toEqual(['later'])
    expect(harness.store.counts()).toMatchObject({ query: 1, put: 0 })
    expect((await names.register(['backend_event'], 'server')).registered).toEqual(['backend_event'])
    harness.clock.advance(DAY_MS)
    expect((await names.register(['later'], 'observed')).registered).toEqual(['later'])
  })

  it('never holds more than 300 observed names', async () => {
    const harness = await open()
    const names = registryOf(harness)
    await seedNames(harness, 300, 'observed', harness.clock.now() - 10 * DAY_MS)
    expect((await names.register(['one_more'], 'observed')).refused).toEqual(['one_more'])
    expect((await names.register(['from_backend'], 'server')).registered).toEqual(['from_backend'])
    expect(await names.list()).toHaveLength(301)
  })

  it('evicts the oldest observed name for a referenced or server name when the registry is full', async () => {
    const harness = await open()
    const names = registryOf(harness)
    const old = harness.clock.now() - 10 * DAY_MS
    await seedNames(harness, 2, 'observed', old)
    await seedNames(harness, 498, 'referenced', old)
    expect((await names.register(['seen'], 'observed')).refused).toEqual(['seen'])
    const first = await names.register(['needed'], 'referenced')
    expect(first).toMatchObject({ registered: ['needed'], evicted: ['observed_000'] })
    const second = await names.register(['backend'], 'server')
    expect(second).toMatchObject({ registered: ['backend'], evicted: ['observed_001'] })
    expect(await names.list()).toHaveLength(500)
    expect((await names.register(['another'], 'server')).refused).toEqual(['another'])
    await expect(names.register(['required'], 'referenced')).rejects.toBeInstanceOf(StorageLimitError)
    expect(await names.list()).toHaveLength(500)
  })

  it('changes the source to referenced when a name becomes referenced, keeping firstSeenAt', async () => {
    const harness = await open()
    const names = registryOf(harness)
    await names.register(['signup', 'purchase'], 'observed')
    const firstSeenAt = new Date(harness.clock.now()).toISOString()
    harness.clock.advance(1000)
    const outcome = await names.register(['signup'], 'referenced')
    expect(outcome).toEqual({ registered: [], promoted: ['signup'], evicted: [], refused: [] })
    expect((await names.register(['signup'], 'server')).promoted).toEqual([])
    expect(await names.list()).toEqual([
      { name: 'purchase', source: 'observed', firstSeenAt },
      { name: 'signup', source: 'referenced', firstSeenAt },
    ])
  })

  it('removes a name and refuses a name that cannot be a key', async () => {
    const harness = await open()
    const names = registryOf(harness)
    await names.register(['signup'], 'server')
    await names.remove('signup')
    expect(await names.list()).toEqual([])
    await expect(names.register(['has space'], 'server')).rejects.toMatchObject({ name: 'StorageKeyError' })
    await expect(names.register(['__proto__'], 'server')).rejects.toMatchObject({ name: 'StorageKeyError' })
  })
})

describeEachStore('preview codes', (open) => {
  it('binds a code for 60 minutes under the hash of the code', async () => {
    const harness = await open()
    const codes = createPreviewCodesRepository({ store: harness.store, clock: harness.clock })
    const binding = { campaignId: campaignId(1), variantId: variantId(1), boundBy: operatorId(1) }
    expect(await codes.lookup('ABCDE23456')).toBeNull()
    const bound = await codes.bind('ABCDE23456', binding)
    expect(bound.expiresAtMs).toBe(harness.clock.now() + 3_600_000)
    const key = keys.previewBinding(await sha256Hex('ABCDE23456'))
    const stored = await harness.store.inner.get(key.pk, key.sk)
    expect(JSON.stringify(stored)).not.toContain('ABCDE23456')
    expect(stored?.expiresAt).toBe((harness.clock.now() + 3_600_000) / 1000)
    harness.store.resetCalls()
    expect(await codes.lookup('ABCDE23456')).toEqual({ ...binding, boundAt: harness.clock.now() })
    expect(harness.store.counts()).toMatchObject({ get: 1, put: 0 })
    harness.clock.advance(3_600_000)
    expect(await codes.lookup('ABCDE23456')).toBeNull()
  })

  it('treats a malformed code as unbound and refuses to bind it', async () => {
    const harness = await open()
    const codes = createPreviewCodesRepository({ store: harness.store, clock: harness.clock })
    const binding = { campaignId: campaignId(1), variantId: variantId(1), boundBy: operatorId(1) }
    for (const code of ['abcde23456', 'ABCDE2345', 'ABCDE234561', 'ABCDEI2345', 'ABCDE-2345']) {
      expect(await codes.lookup(code)).toBeNull()
      await expect(codes.bind(code, binding)).rejects.toBeInstanceOf(TypeError)
    }
    expect(harness.store.calls).toHaveLength(0)
    await expect(codes.bind('ABCDE23456', { ...binding, campaignId: 'cmp_x' })).rejects.toMatchObject({
      name: 'ZodError',
    })
  })
})
