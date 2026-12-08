import { AUDIT_GENESIS_HASH, verifyAuditHash } from '@ayumi-cx/core'
import type { AuditEntry } from '@ayumi-cx/core'
import { expect, it } from 'vitest'
import {
  ConditionFailedError,
  InvalidCursorError,
  TransientStoreError,
} from '../../src/kernel/ports/document-store.js'
import { AUDIT_JITTER_MS, createAuditLog } from '../../src/storage/audit-log.js'
import type { AuditInput, AuditLog } from '../../src/storage/audit-log.js'
import { keys } from '../../src/storage/keys.js'
import { createRecordingLogger, operatorId } from './fixtures.js'
import type { RecordingLogger } from './fixtures.js'
import { describeEachStore } from './harness.js'
import type { StorageHarness } from './harness.js'

interface AuditHarness {
  readonly log: AuditLog
  readonly logger: RecordingLogger
  readonly sleeps: number[]
}

function auditOf(harness: StorageHarness): AuditHarness {
  const logger = createRecordingLogger()
  const sleeps: number[] = []
  const log = createAuditLog({
    store: harness.store,
    clock: harness.clock,
    random: harness.random,
    logger,
    auditKey: harness.secrets.keys.audit,
    sleep: async (ms) => {
      sleeps.push(ms)
      for (let turn = 0; turn <= ms; turn += 1) await Promise.resolve()
    },
  })
  return { log, logger, sleeps }
}

function inputOf(index: number, changes: Partial<AuditInput> = {}): AuditInput {
  return {
    actor: { type: 'operator', id: operatorId(1), label: 'person1@example.com' },
    action: 'campaign.update',
    outcome: 'success',
    requestId: `req-${String(index)}`,
    ...changes,
  }
}

async function chainOf(harness: StorageHarness, count: number): Promise<AuditEntry[]> {
  const entries: AuditEntry[] = []
  for (let seq = 1; seq <= count; seq += 1) {
    const key = keys.auditEntry(seq)
    const doc = await harness.store.inner.get<AuditEntry>(key.pk, key.sk)
    if (doc === null) throw new Error(`entry ${String(seq)} is missing`)
    entries.push(doc.data)
  }
  return entries
}

async function expectUnbroken(harness: StorageHarness, count: number): Promise<void> {
  let prevHash = AUDIT_GENESIS_HASH
  for (const [index, entry] of (await chainOf(harness, count)).entries()) {
    expect(entry.seq).toBe(index + 1)
    expect(entry.prevHash).toBe(prevHash)
    expect(await verifyAuditHash(harness.secrets.keys.audit, prevHash, entry)).toBe(true)
    prevHash = entry.hash
  }
  const beyond = keys.auditEntry(count + 1)
  expect(await harness.store.inner.get(beyond.pk, beyond.sk)).toBeNull()
}

describeEachStore('audit log', (open) => {
  it('SEC-72: chains every entry to the one before it, starting from 64 zeros', async () => {
    const harness = await open()
    const { log, logger } = auditOf(harness)
    const first = await log.append(
      inputOf(1, { target: { type: 'campaign', id: 'cmp_x', label: 'Spring' }, details: { fields: 'name' } }),
    )
    expect(first).toMatchObject({ seq: 1, prevHash: AUDIT_GENESIS_HASH, at: '2026-12-01T00:00:00.000Z' })
    expect(first.id).toMatch(/^aud_/)
    expect(first.hash).toMatch(/^[0-9a-f]{64}$/)
    harness.clock.advance(1000)
    const second = await log.append(inputOf(2, { outcome: 'denied' }))
    expect(second).toMatchObject({ seq: 2, prevHash: first.hash, outcome: 'denied' })
    expect(second.target).toBeUndefined()
    await expectUnbroken(harness, 2)
    expect(logger.records).toEqual([
      { level: 'info', event: 'audit_checkpoint', fields: { auditSeq: 1, auditChain: first.hash } },
      { level: 'info', event: 'audit_checkpoint', fields: { auditSeq: 2, auditChain: second.hash } },
    ])
    expect(await harness.store.inner.get(keys.auditHead().pk, keys.auditHead().sk)).toMatchObject({
      data: { seq: 2, hash: second.hash },
    })
  })

  it('appends with one read of the hint, one query for the true head and two writes', async () => {
    const harness = await open()
    const { log } = auditOf(harness)
    await log.append(inputOf(1))
    harness.store.resetCalls()
    await log.append(inputOf(2))
    expect(harness.store.counts()).toMatchObject({ get: 1, query: 1, put: 2 })
    expect(harness.store.reads()).toBe(2)
    expect(harness.store.writes()).toBe(2)
  })

  it('refuses an entry of an unknown form before anything is written', async () => {
    const harness = await open()
    const { log } = auditOf(harness)
    const bad = inputOf(1, { action: 'has spaces' })
    await expect(log.append(bad)).rejects.toMatchObject({ name: 'ZodError' })
    const secret = { ...inputOf(1), password: 'plain' } as unknown as AuditInput
    await log.append(secret)
    expect(JSON.stringify(await chainOf(harness, 1))).not.toContain('plain')
    expect(harness.store.calls.filter((call) => call.operation === 'put')).toHaveLength(2)
  })

  it('SEC-72: puts two racing writers into one unbroken chain', async () => {
    const harness = await open()
    const one = auditOf(harness)
    const two = auditOf(harness)
    const first: number[] = []
    const second: number[] = []
    for (let round = 0; round < 25; round += 1) {
      const [left, right] = await Promise.all([
        one.log.append(inputOf(round)),
        two.log.append(inputOf(100 + round)),
      ])
      first.push(left.seq)
      second.push(right.seq)
    }
    const all = [...first, ...second].sort((left, right) => left - right)
    expect(all).toEqual(Array.from({ length: 50 }, (_, index) => index + 1))
    await expectUnbroken(harness, 50)
    expect(one.sleeps.length + two.sleeps.length).toBe(25)
    expect(await one.log.verify({})).toEqual({ valid: true, checked: 50, headSeq: 50, nextSeq: null })
    const requestIds = (await chainOf(harness, 50)).map((entry) => entry.requestId)
    expect(new Set(requestIds).size).toBe(50)
  })

  it('SEC-72: repeats a conflicting append from the true head, at most 5 times with jitter', async () => {
    const harness = await open()
    const { log, sleeps } = auditOf(harness)
    await log.append(inputOf(1))
    const isEntry = (call: { pk: string | null }): boolean => call.pk?.startsWith('AUDIT#') === true
    harness.store.failNext('put', { error: new ConditionFailedError(), times: 4, when: isEntry })
    expect((await log.append(inputOf(2))).seq).toBe(2)
    expect(sleeps).toHaveLength(4)
    for (const [index, ms] of sleeps.entries()) {
      expect(ms).toBeGreaterThanOrEqual(0)
      expect(ms).toBeLessThanOrEqual(AUDIT_JITTER_MS * (index + 1))
    }
    harness.store.failNext('put', { error: new ConditionFailedError(), times: 5, when: isEntry })
    harness.store.resetCalls()
    await expect(log.append(inputOf(3))).rejects.toBeInstanceOf(TransientStoreError)
    expect(harness.store.calls.filter((call) => call.operation === 'put' && isEntry(call))).toHaveLength(5)
    await expectUnbroken(harness, 2)
    expect((await log.append(inputOf(3))).seq).toBe(3)
  })

  it('SEC-72: never lets a missing, lagging or unwritable head hint break an append', async () => {
    const harness = await open()
    const { log } = auditOf(harness)
    const head = keys.auditHead()
    await log.append(inputOf(1))
    harness.store.failNext('put', { error: new ConditionFailedError(), when: (call) => call.pk === head.pk })
    await log.append(inputOf(2))
    harness.store.failNext('put', { error: new TransientStoreError(), when: (call) => call.pk === head.pk })
    await log.append(inputOf(3))
    expect((await harness.store.inner.get(head.pk, head.sk))?.data).toMatchObject({ seq: 1 })
    expect((await log.append(inputOf(4))).seq).toBe(4)
    expect((await harness.store.inner.get(head.pk, head.sk))?.data).toMatchObject({ seq: 4 })
    await harness.store.inner.delete(head.pk, head.sk)
    expect((await log.append(inputOf(5))).seq).toBe(5)
    await harness.store.inner.put({ ...head, data: { seq: 'far', hash: 7 } })
    expect((await log.append(inputOf(6))).seq).toBe(6)
    expect((await harness.store.inner.get(head.pk, head.sk))?.data).toMatchObject({ seq: 6 })
    await expectUnbroken(harness, 6)
  })

  it('SEC-72: does not move the hint backwards when an older append finishes late', async () => {
    const harness = await open()
    const { log } = auditOf(harness)
    const head = keys.auditHead()
    await log.append(inputOf(1))
    const late = await harness.store.inner.get(head.pk, head.sk)
    await log.append(inputOf(2))
    await log.append(inputOf(3))
    await expect(
      harness.store.inner.put({ ...head, data: late?.data }, { ifVersion: late?.version ?? 0 }),
    ).rejects.toBeInstanceOf(ConditionFailedError)
    expect((await harness.store.inner.get(head.pk, head.sk))?.data).toMatchObject({ seq: 3 })
  })

  it('lists newest first, filtered by action and actor, in pages', async () => {
    const harness = await open()
    const { log } = auditOf(harness)
    const other = { type: 'apikey' as const, id: 'key_x', label: 'Importer' }
    for (let index = 1; index <= 9; index += 1) {
      harness.clock.advance(1000)
      await log.append(
        inputOf(index, {
          ...(index % 3 === 0 ? { action: 'operator.login' } : {}),
          ...(index % 2 === 0 ? { actor: other } : {}),
        }),
      )
    }
    const all = await log.list({}, { limit: 50 })
    expect(all.items.map((entry) => entry.seq)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1])
    expect(all.cursor).toBeNull()
    const logins = await log.list({ action: 'operator.login' }, { limit: 50 })
    expect(logins.items.map((entry) => entry.seq)).toEqual([9, 6, 3])
    const byKey = await log.list({ actor: 'key_x' }, { limit: 50 })
    expect(byKey.items.map((entry) => entry.seq)).toEqual([8, 6, 4, 2])
    const both = await log.list({ action: 'operator.login', actor: 'key_x' }, { limit: 50 })
    expect(both.items.map((entry) => entry.seq)).toEqual([6])
    const seqs: number[] = []
    let cursor: string | undefined
    for (let page = 0; page < 10; page += 1) {
      const result = await log.list({}, { limit: 4, ...(cursor === undefined ? {} : { cursor }) })
      expect(result.items.length).toBeLessThanOrEqual(4)
      seqs.push(...result.items.map((entry) => entry.seq))
      if (result.cursor === null) break
      cursor = result.cursor
    }
    expect(seqs).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1])
    await expect(log.list({}, { limit: 4, cursor: 'c1.abc' })).rejects.toBeInstanceOf(InvalidCursorError)
    expect(await auditOf(await open()).log.list({}, { limit: 4 })).toEqual({ items: [], cursor: null })
  })

  it('SEC-75: verifies a range and reports the first entry that was changed or removed', async () => {
    const harness = await open()
    const { log } = auditOf(harness)
    expect(await log.verify({})).toEqual({ valid: true, checked: 0, headSeq: 0, nextSeq: null })
    for (let index = 1; index <= 8; index += 1) await log.append(inputOf(index))
    expect(await log.verify({})).toEqual({ valid: true, checked: 8, headSeq: 8, nextSeq: null })
    expect(await log.verify({ limit: 3 })).toEqual({ valid: true, checked: 3, headSeq: 8, nextSeq: 4 })
    expect(await log.verify({ fromSeq: 4, limit: 5 })).toEqual({
      valid: true,
      checked: 5,
      headSeq: 8,
      nextSeq: null,
    })
    expect(await log.verify({ fromSeq: 9 })).toEqual({ valid: true, checked: 0, headSeq: 8, nextSeq: null })
    await expect(log.verify({ fromSeq: 0 })).rejects.toBeInstanceOf(RangeError)
    await expect(log.verify({ limit: 5001 })).rejects.toBeInstanceOf(RangeError)
    const entries = await chainOf(harness, 8)
    const fifth = entries[4]
    if (fifth === undefined) throw new Error('entry 5 is missing')
    await harness.store.inner.put({ ...keys.auditEntry(5), data: { ...fifth, outcome: 'denied' } })
    expect(await log.verify({})).toEqual({
      valid: false,
      checked: 4,
      headSeq: 8,
      nextSeq: null,
      firstInvalidSeq: 5,
    })
    expect(await log.verify({ limit: 4 })).toMatchObject({ valid: true, checked: 4, nextSeq: 5 })
    expect(await log.verify({ fromSeq: 6 })).toMatchObject({ valid: true, checked: 3 })
    await harness.store.inner.put({ ...keys.auditEntry(5), data: fifth })
    expect((await log.verify({})).valid).toBe(true)
    await harness.store.inner.delete(keys.auditEntry(3).pk, keys.auditEntry(3).sk)
    expect(await log.verify({})).toMatchObject({ valid: false, checked: 2, firstInvalidSeq: 3 })
    expect(await log.verify({ fromSeq: 4 })).toMatchObject({ valid: false, checked: 0, firstInvalidSeq: 4 })
  })

  it('carries the chain, the listing and the verification across a bucket of 1000 entries', async () => {
    const harness = await open()
    const { log } = auditOf(harness)
    for (let index = 1; index <= 1003; index += 1) await log.append(inputOf(index))
    expect(keys.auditEntry(999).pk).not.toBe(keys.auditEntry(1000).pk)
    const boundary = await chainOf(harness, 1003)
    expect(boundary[1000]?.prevHash).toBe(boundary[999]?.hash)
    expect(await log.verify({})).toEqual({ valid: true, checked: 1003, headSeq: 1003, nextSeq: null })
    const page = await log.list({}, { limit: 6 })
    expect(page.items.map((entry) => entry.seq)).toEqual([1003, 1002, 1001, 1000, 999, 998])
    const next = await log.list({}, { limit: 3, cursor: page.cursor ?? '' })
    expect(next.items.map((entry) => entry.seq)).toEqual([997, 996, 995])
    await harness.store.inner.delete(keys.auditHead().pk, keys.auditHead().sk)
    harness.store.resetCalls()
    expect((await log.append(inputOf(1004))).seq).toBe(1004)
    expect(harness.store.counts()).toMatchObject({ get: 1, query: 2, put: 2 })
  }, 60_000)
})
