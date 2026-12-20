import {
  MAX_PUSH_CAMPAIGNS,
  MAX_PUSH_CAMPAIGN_BYTES,
  PUSH_COUNTERS,
  formatTimestamp,
  fnv1a32,
  parseTimestamp,
  pushCampaignSchema,
  pushPlatformSchema,
  pushTestSchema,
  timestampSchema,
  utf8Encode,
  visitorIdSchema,
} from '@ayumi-cx/core'
import type { PushCampaign, PushCounters, PushPlatform, PushTest } from '@ayumi-cx/core'
import { z } from 'zod'
import { MAX_QUERY_LIMIT } from '../kernel/ports/document-store.js'
import type { DocumentStore, StoredDocument } from '../kernel/ports/document-store.js'
import type { Clock } from '../kernel/ports/clock.js'
import {
  StorageLimitError,
  StoredDataError,
  decode,
  ignoreConflict,
  isConflict,
  nullMap,
  queryAll,
  readDocument,
} from './documents.js'
import type { Versioned } from './documents.js'
import { PUSH_SHARDS, expiry, keys } from './keys.js'

export const PUSH_PAGE_SIZE = 500
export const MAX_CARRY = 500
const GUARD_ATTEMPTS = 5

export function pushShardOf(visitorId: string): number {
  return fnv1a32(visitorId) % PUSH_SHARDS
}

export const pushDeviceRecordSchema = z.strictObject({
  v: visitorIdSchema,
  p: pushPlatformSchema,
  t: z.string().min(1).max(8192),
  h: z.string().regex(/^[0-9a-f]{64}$/),
  r: timestampSchema,
})
export type PushDeviceRecord = z.infer<typeof pushDeviceRecordSchema>

const tokenIndexSchema = z.strictObject({ v: visitorIdSchema })

const storedPushCampaignSchema = pushCampaignSchema.omit({ version: true })

const testEntrySchema = z.strictObject({
  test: z.strictObject({
    id: z.string().min(1).max(64),
    pushCampaignId: z.string().min(1).max(64),
    visitorId: visitorIdSchema,
    platform: pushPlatformSchema,
    title: z.string().min(1).max(1024),
    body: z.string().min(1).max(4096),
    link: z.string().min(1).max(2048).optional(),
  }),
})
export type QueuedTest = z.infer<typeof testEntrySchema>['test']

const heartbeatSchema = z.strictObject({ at: timestampSchema })

const walkSchema = z.strictObject({
  shard: z
    .int()
    .min(0)
    .max(PUSH_SHARDS - 1),
  ios: z.int().min(0),
  android: z.int().min(0),
  addedIos: z.number(),
  addedAndroid: z.number(),
  valid: z.boolean(),
})

export const pushRunSchema = z.strictObject({
  leaseUntil: z.int().min(0),
  runId: z.string().min(1).max(64),
  shard: z.int().min(0).max(PUSH_SHARDS),
  afterKey: visitorIdSchema.nullable(),
  pending: z
    .strictObject({
      shard: z
        .int()
        .min(0)
        .max(PUSH_SHARDS - 1),
      firstKey: visitorIdSchema,
      lastKey: visitorIdSchema,
      ios: z.int().min(0).max(PUSH_PAGE_SIZE),
      android: z.int().min(0).max(PUSH_PAGE_SIZE),
    })
    .optional(),
  carry: z.array(visitorIdSchema).max(MAX_CARRY).optional(),
  pausedUntil: z.int().min(0).optional(),
  payloadProven: z.boolean(),
  walk: walkSchema.optional(),
})
export type PushRun = z.infer<typeof pushRunSchema>

const pushWorkerSchema = z.strictObject({ leaseUntil: z.int().min(0) })
export type PushWorkerLease = z.infer<typeof pushWorkerSchema>

const receiptSchema = z.strictObject({ at: timestampSchema, hashes: z.string().max(8192) })
export type PushReceipt = z.infer<typeof receiptSchema>

const storedTestSchema = pushTestSchema.omit({ id: true })

export interface PushDueEntry {
  readonly sk: string
  readonly dueAtMs: number
  readonly id: string
  readonly version: number
  readonly test?: QueuedTest
}

export interface PushDueList {
  readonly heartbeat: Versioned<{ at: string }> | null
  readonly entries: PushDueEntry[]
}

export interface PushCampaignPage {
  items: Versioned<PushCampaign>[]
  cursor: string | null
}

export type GuardCounts = Record<PushPlatform, number>

export interface PushRepository {
  device(visitorId: string): Promise<Versioned<PushDeviceRecord> | null>
  devicePage(shard: number, after: string | null): Promise<Versioned<PushDeviceRecord>[]>
  putDevice(record: PushDeviceRecord, nowMs: number): Promise<void>
  deleteDevice(visitorId: string, ifVersion?: number): Promise<boolean>
  removeDevice(visitorId: string): Promise<void>
  tokenOwner(index: string): Promise<string | null>
  putTokenIndex(index: string, visitorId: string, nowMs: number): Promise<void>
  deleteTokenIndex(index: string): Promise<void>
  guardCounts(): Promise<GuardCounts>
  guardChange(shard: number, platform: PushPlatform, field: 'added' | 'removed'): Promise<void>
  guardFields(shard: number): Promise<{ addedIos: number; addedAndroid: number }>
  guardReconcile(shard: number, walk: NonNullable<PushRun['walk']>): Promise<void>

  getCampaign(id: string): Promise<{ campaign: PushCampaign; archived: boolean } | null>
  listCampaigns(archived: boolean, limit: number, cursor?: string): Promise<PushCampaignPage>
  countActive(): Promise<number>
  createCampaign(campaign: PushCampaign): Promise<PushCampaign>
  commitCampaign(campaign: PushCampaign): Promise<PushCampaign>
  archiveCampaign(campaign: PushCampaign): Promise<PushCampaign>

  dueList(nowMs: number, limit: number): Promise<PushDueList>
  dueEntryOf(campaign: PushCampaign): Promise<boolean>
  putDue(campaign: PushCampaign): Promise<void>
  deleteDue(dueAtMs: number, id: string, ifVersion?: number): Promise<boolean>
  putHeartbeat(nowMs: number): Promise<void>

  run(id: string): Promise<Versioned<PushRun> | null>
  putRun(id: string, run: PushRun, condition: { ifVersion: number } | { ifAbsent: true }): Promise<number>
  workerLease(): Promise<Versioned<PushWorkerLease> | null>
  putWorkerLease(
    lease: PushWorkerLease,
    condition: { ifVersion: number } | { ifAbsent: true },
  ): Promise<number>
  putSent(startedAtMs: number, id: string): Promise<void>
  sentSince(fromMs: number): Promise<{ id: string; startedAtMs: number }[]>
  putReceipt(id: string, shard: number, firstKey: string, receipt: PushReceipt): Promise<void>
  receipts(id: string, shard: number): Promise<PushReceipt[]>
  budget(day: string): Promise<number>
  spendBudget(day: string, examined: number, nowMs: number): Promise<void>
  addTotals(id: string, fields: Record<string, number>): Promise<void>
  totals(id: string): Promise<Partial<Record<PushPlatform, PushCounters>>>
  opens(id: string): Promise<Map<string, Record<PushPlatform, number>>>

  testCount(operatorId: string, hour: string): Promise<number>
  countTest(operatorId: string, hour: string, nowMs: number): Promise<void>
  putTest(test: PushTest, nowMs: number): Promise<void>
  queueTest(test: QueuedTest, requestedAtMs: number, nowMs: number): Promise<void>
  tests(id: string): Promise<PushTest[]>
  finishTest(id: string, testId: string, status: PushTest['status'], nowMs: number): Promise<void>
}

export interface PushRepositoryDependencies {
  readonly store: DocumentStore
  readonly clock: Clock
}

function guardField(shard: number, platform: PushPlatform, part: 'base' | 'added' | 'removed'): string {
  return `${shard.toString(16).padStart(2, '0')}:${platform}:${part}`
}

function numberField(data: unknown, field: string): number {
  if (typeof data !== 'object' || data === null || !Object.hasOwn(data, field)) return 0
  const value = (data as Record<string, unknown>)[field]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function dueTime(sk: string): number | null {
  const digits = sk.slice(0, 13)
  return /^[0-9]{13}$/.test(digits) && sk.charAt(13) === '#' ? Number(digits) : null
}

function emptyCounters(): PushCounters {
  return { examined: 0, matched: 0, capped: 0, sent: 0, failed: 0, removed: 0, unknown: 0, opened: 0 }
}

function assertCampaignSize(campaign: PushCampaign): void {
  if (utf8Encode(JSON.stringify(campaign)).length > MAX_PUSH_CAMPAIGN_BYTES) {
    throw new StorageLimitError('campaign_record')
  }
}

export function createPushRepository(deps: PushRepositoryDependencies): PushRepository {
  const { store, clock } = deps

  function decodeCampaign(doc: StoredDocument<unknown>): PushCampaign {
    const { value, version } = decode(storedPushCampaignSchema, 'push campaign', doc)
    return { ...value, version }
  }

  function withoutVersion(campaign: PushCampaign): Omit<PushCampaign, 'version'> {
    const { version: _version, ...rest } = campaign
    return rest
  }

  async function guardDocument(): Promise<StoredDocument<unknown> | null> {
    const key = keys.pushGuard()
    return store.get<unknown>(key.pk, key.sk)
  }

  async function countActive(): Promise<number> {
    return (await queryAll(store, keys.pushCampaigns())).length
  }

  async function dueEntries(nowMs: number, limit: number): Promise<StoredDocument<unknown>[]> {
    const range = keys.pushDueUntil(nowMs)
    const result = await store.query<unknown>(range.pk, { skTo: range.skTo ?? '', limit })
    return result.items
  }

  return {
    async device(visitorId) {
      const key = keys.pushDevice(pushShardOf(visitorId), visitorId)
      const found = await readDocument(store, key, pushDeviceRecordSchema, 'push device')
      return found !== null && found.value.v === visitorId ? found : null
    },
    async devicePage(shard, after) {
      const range = keys.pushDevicesAfter(shard, after)
      const result = await store.query<unknown>(range.pk, {
        ...(range.skFrom === undefined ? {} : { skFrom: range.skFrom }),
        limit: PUSH_PAGE_SIZE,
      })
      return result.items.map((doc) => decode(pushDeviceRecordSchema, 'push device', doc))
    },
    async putDevice(record, nowMs) {
      const key = keys.pushDevice(pushShardOf(record.v), record.v)
      await store.put({ ...key, data: record, expiresAt: expiry.pushDevice(nowMs) })
    },
    async deleteDevice(visitorId, ifVersion) {
      const key = keys.pushDevice(pushShardOf(visitorId), visitorId)
      if (ifVersion === undefined) {
        await store.delete(key.pk, key.sk)
        return true
      }
      return ignoreConflict(() => store.delete(key.pk, key.sk, { ifVersion }))
    },
    async removeDevice(visitorId) {
      const found = await this.device(visitorId)
      if (found === null) return
      const key = keys.pushDevice(pushShardOf(visitorId), visitorId)
      await store.delete(key.pk, key.sk)
      const index = keys.pushToken(found.value.h)
      await store.delete(index.pk, index.sk)
      const guard = keys.pushGuard()
      await store.increment(guard.pk, guard.sk, {
        [guardField(pushShardOf(visitorId), found.value.p, 'removed')]: 1,
      })
    },
    async tokenOwner(index) {
      const found = await readDocument(store, keys.pushToken(index), tokenIndexSchema, 'push token index')
      return found?.value.v ?? null
    },
    async putTokenIndex(index, visitorId, nowMs) {
      await store.put({
        ...keys.pushToken(index),
        data: { v: visitorId },
        expiresAt: expiry.pushDevice(nowMs),
      })
    },
    async deleteTokenIndex(index) {
      const key = keys.pushToken(index)
      await store.delete(key.pk, key.sk)
    },
    async guardCounts() {
      const data = (await guardDocument())?.data
      const counts: GuardCounts = { ios: 0, android: 0 }
      for (let shard = 0; shard < PUSH_SHARDS; shard += 1) {
        for (const platform of ['ios', 'android'] as const) {
          const count =
            numberField(data, guardField(shard, platform, 'base')) +
            numberField(data, guardField(shard, platform, 'added')) -
            numberField(data, guardField(shard, platform, 'removed'))
          counts[platform] += Math.max(count, 0)
        }
      }
      return counts
    },
    async guardChange(shard, platform, field) {
      const key = keys.pushGuard()
      await store.increment(key.pk, key.sk, { [guardField(shard, platform, field)]: 1 })
    },
    async guardFields(shard) {
      const data = (await guardDocument())?.data
      return {
        addedIos: numberField(data, guardField(shard, 'ios', 'added')),
        addedAndroid: numberField(data, guardField(shard, 'android', 'added')),
      }
    },
    // The count may exceed the truth but never falls below it: removals during the walk are forgotten.
    async guardReconcile(shard, walk) {
      const key = keys.pushGuard()
      for (let attempt = 0; attempt < GUARD_ATTEMPTS; attempt += 1) {
        const doc = await guardDocument()
        const data = nullMap<number>()
        if (doc !== null && typeof doc.data === 'object' && doc.data !== null) {
          for (const [field, value] of Object.entries(doc.data)) {
            if (typeof value === 'number' && Number.isFinite(value)) data[field] = value
          }
        }
        data[guardField(shard, 'ios', 'base')] = walk.ios
        data[guardField(shard, 'android', 'base')] = walk.android
        data[guardField(shard, 'ios', 'added')] = Math.max(
          numberField(doc?.data, guardField(shard, 'ios', 'added')) - walk.addedIos,
          0,
        )
        data[guardField(shard, 'android', 'added')] = Math.max(
          numberField(doc?.data, guardField(shard, 'android', 'added')) - walk.addedAndroid,
          0,
        )
        data[guardField(shard, 'ios', 'removed')] = 0
        data[guardField(shard, 'android', 'removed')] = 0
        const condition = doc === null ? ({ ifAbsent: true } as const) : { ifVersion: doc.version }
        if (await ignoreConflict(() => store.put({ ...key, data: { ...data } }, condition))) return
      }
    },

    async getCampaign(id) {
      const active = keys.pushCampaign(id)
      const doc = await store.get<unknown>(active.pk, active.sk)
      if (doc !== null) return { campaign: decodeCampaign(doc), archived: false }
      const archived = keys.archivedPushCampaign(id)
      const old = await store.get<unknown>(archived.pk, archived.sk)
      return old === null ? null : { campaign: decodeCampaign(old), archived: true }
    },
    async listCampaigns(archived, limit, cursor) {
      const range = archived ? keys.archivedPushCampaigns() : keys.pushCampaigns()
      const result = await store.query<unknown>(range.pk, {
        reverse: true,
        limit: Math.min(limit, MAX_QUERY_LIMIT),
        ...(cursor === undefined ? {} : { cursor }),
      })
      return {
        items: result.items.map((doc) => ({ value: decodeCampaign(doc), version: doc.version })),
        cursor: result.cursor,
      }
    },
    countActive,
    async createCampaign(campaign) {
      if ((await countActive()) >= MAX_PUSH_CAMPAIGNS) throw new StorageLimitError('campaigns')
      assertCampaignSize(campaign)
      const doc = await store.put(
        { ...keys.pushCampaign(campaign.id), data: withoutVersion(campaign) },
        { ifAbsent: true },
      )
      return { ...campaign, version: doc.version }
    },
    async commitCampaign(campaign) {
      assertCampaignSize(campaign)
      const doc = await store.put(
        { ...keys.pushCampaign(campaign.id), data: withoutVersion(campaign) },
        { ifVersion: campaign.version },
      )
      return { ...campaign, version: doc.version }
    },
    async archiveCampaign(campaign) {
      const archived = keys.archivedPushCampaign(campaign.id)
      const doc = await store.put({ ...archived, data: withoutVersion(campaign) })
      const active = keys.pushCampaign(campaign.id)
      await store.delete(active.pk, active.sk)
      return { ...campaign, version: doc.version }
    },

    async dueList(nowMs, limit) {
      let heartbeat: Versioned<{ at: string }> | null = null
      const entries: PushDueEntry[] = []
      for (const doc of await dueEntries(nowMs, limit)) {
        if (doc.sk === keys.pushHeartbeat().sk) {
          heartbeat = decode(heartbeatSchema, 'push heartbeat', doc)
          continue
        }
        const dueAtMs = dueTime(doc.sk)
        const id = doc.sk.slice(14)
        if (dueAtMs === null) continue
        if (id.startsWith('tst_')) {
          const parsed = testEntrySchema.safeParse(doc.data)
          if (!parsed.success) throw new StoredDataError('queued push test')
          entries.push({ sk: doc.sk, dueAtMs, id, version: doc.version, test: parsed.data.test })
        } else {
          entries.push({ sk: doc.sk, dueAtMs, id, version: doc.version })
        }
      }
      return { heartbeat, entries }
    },
    async dueEntryOf(campaign) {
      const dueAt = campaign.send === undefined ? null : parseTimestamp(campaign.send.dueAt)
      if (dueAt === null) return false
      const key = keys.pushDue(dueAt, campaign.id)
      return (await store.get<unknown>(key.pk, key.sk)) !== null
    },
    async putDue(campaign) {
      const dueAt = campaign.send === undefined ? null : parseTimestamp(campaign.send.dueAt)
      if (dueAt === null) throw new StoredDataError('push campaign')
      await store.put({ ...keys.pushDue(dueAt, campaign.id), data: {} })
    },
    async deleteDue(dueAtMs, id, ifVersion) {
      const key = id.startsWith('tst_') ? keys.pushTestDue(dueAtMs, id) : keys.pushDue(dueAtMs, id)
      if (ifVersion === undefined) {
        await store.delete(key.pk, key.sk)
        return true
      }
      return ignoreConflict(() => store.delete(key.pk, key.sk, { ifVersion }))
    },
    async putHeartbeat(nowMs) {
      await store.put({ ...keys.pushHeartbeat(), data: { at: formatTimestamp(nowMs) } })
    },

    async run(id) {
      return readDocument(store, keys.pushRun(id), pushRunSchema, 'push run')
    },
    async putRun(id, run, condition) {
      const doc = await store.put({ ...keys.pushRun(id), data: run }, condition)
      return doc.version
    },
    async workerLease() {
      return readDocument(store, keys.pushWorker(), pushWorkerSchema, 'push worker lease')
    },
    async putWorkerLease(lease, condition) {
      const doc = await store.put({ ...keys.pushWorker(), data: lease }, condition)
      return doc.version
    },
    async putSent(startedAtMs, id) {
      await ignoreConflict(() =>
        store.put(
          { ...keys.pushSent(startedAtMs, id), data: {}, expiresAt: expiry.pushSent(startedAtMs) },
          { ifAbsent: true },
        ),
      )
    },
    async sentSince(fromMs) {
      const sent: { id: string; startedAtMs: number }[] = []
      for (const doc of await queryAll(store, keys.pushSentSince(fromMs))) {
        const startedAtMs = dueTime(doc.sk)
        if (startedAtMs !== null && startedAtMs >= fromMs) sent.push({ id: doc.sk.slice(14), startedAtMs })
      }
      return sent
    },
    async putReceipt(id, shard, firstKey, receipt) {
      await ignoreConflict(() =>
        store.put(
          {
            ...keys.pushReceipt(id, shard, firstKey),
            data: receipt,
            expiresAt: expiry.pushSent(clock.now()),
          },
          { ifAbsent: true },
        ),
      )
    },
    async receipts(id, shard) {
      return (await queryAll(store, keys.pushReceiptsOfShard(id, shard))).map(
        (doc) => decode(receiptSchema, 'push receipt', doc).value,
      )
    },
    async budget(day) {
      const key = keys.pushBudget(day)
      return numberField((await store.get<unknown>(key.pk, key.sk))?.data, 'examined')
    },
    async spendBudget(day, examined, nowMs) {
      const key = keys.pushBudget(day)
      await store.increment(key.pk, key.sk, { examined }, { expiresAt: expiry.pushBudget(nowMs) })
    },
    async addTotals(id, fields) {
      if (Object.keys(fields).length === 0) return
      const key = keys.pushTotals(id)
      await store.increment(key.pk, key.sk, fields)
    },
    async totals(id) {
      const key = keys.pushTotals(id)
      const data = (await store.get<unknown>(key.pk, key.sk))?.data
      const result: Partial<Record<PushPlatform, PushCounters>> = {}
      for (const platform of ['ios', 'android'] as const) {
        const counters = emptyCounters()
        let seen = false
        for (const name of PUSH_COUNTERS) {
          const value = numberField(data, `${platform}:${name}`)
          if (value !== 0) seen = true
          counters[name] = Math.max(value, 0)
        }
        if (seen) result[platform] = counters
      }
      return result
    },
    async opens(id) {
      const days = new Map<string, Record<PushPlatform, number>>()
      for (const doc of await queryAll(store, keys.pushOpensRange(id))) {
        const day = doc.sk.slice(2, 10)
        const entry = days.get(day) ?? { ios: 0, android: 0 }
        entry.ios += Math.max(numberField(doc.data, 'ios'), 0)
        entry.android += Math.max(numberField(doc.data, 'android'), 0)
        days.set(day, entry)
      }
      return days
    },

    async testCount(operatorId, hour) {
      const key = keys.pushTestCount(operatorId, hour)
      return numberField((await store.get<unknown>(key.pk, key.sk))?.data, 'n')
    },
    async countTest(operatorId, hour, nowMs) {
      const key = keys.pushTestCount(operatorId, hour)
      await store.increment(key.pk, key.sk, { n: 1 }, { expiresAt: expiry.pushTestCount(nowMs) })
    },
    async putTest(test, nowMs) {
      const { id, ...data } = test
      await store.put({ ...keys.pushTest(test.pushCampaignId, id), data, expiresAt: expiry.pushTest(nowMs) })
    },
    async queueTest(test, requestedAtMs, nowMs) {
      await store.put({
        ...keys.pushTestDue(requestedAtMs, test.id),
        data: { test },
        expiresAt: expiry.pushTest(nowMs),
      })
    },
    async tests(id) {
      const tests: PushTest[] = []
      for (const doc of await queryAll(store, keys.pushTests(id))) {
        const { value } = decode(storedTestSchema, 'push test', doc)
        tests.push({ id: doc.sk, ...value })
      }
      return tests
    },
    async finishTest(id, testId, status, nowMs) {
      const key = keys.pushTest(id, testId)
      for (let attempt = 0; attempt < GUARD_ATTEMPTS; attempt += 1) {
        const doc = await store.get<unknown>(key.pk, key.sk)
        if (doc === null) return
        const { value } = decode(storedTestSchema, 'push test', doc)
        const data = { ...value, status, finishedAt: formatTimestamp(nowMs) }
        try {
          await store.put(
            { ...key, data, ...(doc.expiresAt === undefined ? {} : { expiresAt: doc.expiresAt }) },
            { ifVersion: doc.version },
          )
          return
        } catch (error) {
          if (!isConflict(error)) throw error
        }
      }
    },
  }
}
