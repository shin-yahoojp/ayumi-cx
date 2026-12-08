import { setTimeout as delay } from 'node:timers/promises'
import {
  AUDIT_GENESIS_HASH,
  auditEntrySchema,
  auditHash,
  formatTimestamp,
  verifyAuditHash,
} from '@ayumi-cx/core'
import type { AuditEntry, AuditVerification } from '@ayumi-cx/core'
import { z } from 'zod'
import type { Clock } from '../kernel/ports/clock.js'
import { InvalidCursorError, MAX_QUERY_LIMIT, TransientStoreError } from '../kernel/ports/document-store.js'
import type { DocumentStore, StoredDocument } from '../kernel/ports/document-store.js'
import type { Logger } from '../kernel/ports/logger.js'
import { createId } from '../kernel/ports/random.js'
import type { Random } from '../kernel/ports/random.js'
import { StorageLimitError, ignoreConflict, isConflict } from './documents.js'
import { AUDIT_BUCKET_SIZE, MAX_AUDIT_KEY_SEQ, keys } from './keys.js'

export const AUDIT_APPEND_ATTEMPTS = 5
export const AUDIT_JITTER_MS = 25
export const AUDIT_MAX_EXAMINED = 2000
export const AUDIT_MAX_VERIFY = 5000
export const AUDIT_MAX_BUCKET_WALK = 100_000
export const AUDIT_FIRST_SEQ = 1

export type AuditInput = Pick<AuditEntry, 'actor' | 'action' | 'outcome' | 'requestId'> &
  Partial<Pick<AuditEntry, 'target' | 'details'>>

export interface AuditFilter {
  readonly action?: string
  readonly actor?: string
}

export interface AuditPage {
  readonly items: AuditEntry[]
  readonly cursor: string | null
}

export interface AuditLog {
  append(entry: AuditInput): Promise<AuditEntry>
  list(filter: AuditFilter, page: { limit: number; cursor?: string }): Promise<AuditPage>
  verify(range: { fromSeq?: number; limit?: number }): Promise<AuditVerification>
}

export interface AuditLogDependencies {
  readonly store: DocumentStore
  readonly clock: Clock
  readonly random: Random
  readonly logger: Logger
  readonly auditKey: CryptoKey
  readonly sleep?: (ms: number) => Promise<unknown>
}

interface Head {
  readonly seq: number
  readonly hash: string
}

const hintSchema = z.strictObject({ seq: z.int().min(0), hash: z.string().length(64) })
const CURSOR_PATTERN = /^a1\.([0-9]{1,12})$/

function entryOf(doc: StoredDocument<unknown>): AuditEntry | null {
  const parsed = auditEntrySchema.safeParse(doc.data)
  return parsed.success && keys.auditEntry(parsed.data.seq).sk === doc.sk ? parsed.data : null
}

function bucketEnd(seq: number): number {
  return (Math.floor(seq / AUDIT_BUCKET_SIZE) + 1) * AUDIT_BUCKET_SIZE
}

export function createAuditLog(deps: AuditLogDependencies): AuditLog {
  const { store, clock, random, logger } = deps
  const sleep = deps.sleep ?? ((ms: number) => delay(ms))

  async function readHint(): Promise<{ head: Head; version: number } | null> {
    const key = keys.auditHead()
    const doc = await store.get<unknown>(key.pk, key.sk)
    if (doc === null) return null
    const parsed = hintSchema.safeParse(doc.data)
    return parsed.success
      ? { head: parsed.data, version: doc.version }
      : { head: { seq: 0, hash: '' }, version: doc.version }
  }

  async function lastOfBucket(fromSeq: number): Promise<AuditEntry | null> {
    const range = keys.auditBucketFrom(fromSeq)
    const result = await store.query<unknown>(range.pk, {
      ...(range.skFrom === undefined ? {} : { skFrom: range.skFrom }),
      reverse: true,
      limit: 1,
    })
    const doc = result.items[0]
    return doc === undefined ? null : entryOf(doc)
  }

  async function findHead(hint: Head | null): Promise<Head | null> {
    let from = Math.max(hint?.seq ?? AUDIT_FIRST_SEQ, AUDIT_FIRST_SEQ)
    let head: Head | null = null
    for (let walked = 0; walked < AUDIT_MAX_BUCKET_WALK; walked += 1) {
      const last = await lastOfBucket(from)
      if (last === null) return head
      head = { seq: last.seq, hash: last.hash }
      if (last.seq + 1 < bucketEnd(last.seq)) return head
      from = last.seq + 1
      if (from > MAX_AUDIT_KEY_SEQ) return head
    }
    throw new TransientStoreError()
  }

  async function moveHint(hint: { version: number; head: Head } | null, head: Head): Promise<void> {
    if (hint !== null && hint.head.seq >= head.seq) return
    const condition = hint === null ? ({ ifAbsent: true } as const) : { ifVersion: hint.version }
    try {
      await ignoreConflict(() => store.put({ ...keys.auditHead(), data: head }, condition))
    } catch (error) {
      if (!(error instanceof TransientStoreError)) throw error
    }
  }

  async function appendOnce(input: AuditInput): Promise<AuditEntry> {
    const hint = await readHint()
    const head = await findHead(hint?.head ?? null)
    const seq = (head?.seq ?? AUDIT_FIRST_SEQ - 1) + 1
    if (seq > MAX_AUDIT_KEY_SEQ) throw new StorageLimitError('audit_sequence')
    const prevHash = head?.hash ?? AUDIT_GENESIS_HASH
    const body = {
      id: createId('aud', clock, random),
      seq,
      at: formatTimestamp(clock.now()),
      actor: input.actor,
      action: input.action,
      ...(input.target === undefined ? {} : { target: input.target }),
      outcome: input.outcome,
      requestId: input.requestId,
      ...(input.details === undefined ? {} : { details: input.details }),
      prevHash,
    }
    const entry = auditEntrySchema.parse({ ...body, hash: AUDIT_GENESIS_HASH })
    entry.hash = await auditHash(deps.auditKey, prevHash, entry)
    await store.put({ ...keys.auditEntry(seq), data: entry }, { ifAbsent: true })
    await moveHint(hint, { seq, hash: entry.hash })
    logger.info('audit_checkpoint', { auditSeq: seq, auditChain: entry.hash })
    return entry
  }

  function jitter(attempt: number): number {
    const [byte = 0] = random.bytes(1)
    return Math.floor((byte / 255) * AUDIT_JITTER_MS * attempt)
  }

  async function append(input: AuditInput): Promise<AuditEntry> {
    for (let attempt = 1; attempt <= AUDIT_APPEND_ATTEMPTS; attempt += 1) {
      try {
        return await appendOnce(input)
      } catch (error) {
        if (!isConflict(error)) throw error
        if (attempt < AUDIT_APPEND_ATTEMPTS) await sleep(jitter(attempt))
      }
    }
    throw new TransientStoreError()
  }

  function startBefore(cursor: string | undefined, head: Head | null): number {
    if (cursor === undefined) return (head?.seq ?? 0) + 1
    const match = CURSOR_PATTERN.exec(cursor)
    if (match === null) throw new InvalidCursorError()
    return Number(match[1])
  }

  function accepts(entry: AuditEntry, filter: AuditFilter): boolean {
    if (filter.action !== undefined && entry.action !== filter.action) return false
    return filter.actor === undefined || entry.actor.id === filter.actor
  }

  async function list(filter: AuditFilter, page: { limit: number; cursor?: string }): Promise<AuditPage> {
    const head = page.cursor === undefined ? await findHead((await readHint())?.head ?? null) : null
    let before = startBefore(page.cursor, head)
    const items: AuditEntry[] = []
    let examined = 0
    while (before > AUDIT_FIRST_SEQ) {
      const last = before - 1
      const result = await store.query<unknown>(keys.auditEntry(last).pk, {
        skTo: keys.auditEntry(last).sk + '~',
        reverse: true,
        limit: Math.min(page.limit - items.length, MAX_QUERY_LIMIT),
      })
      for (const doc of result.items) {
        const entry = entryOf(doc)
        examined += 1
        before = Number(doc.sk)
        if (entry !== null && accepts(entry, filter)) items.push(entry)
      }
      if (result.cursor === null) before = Math.floor(last / AUDIT_BUCKET_SIZE) * AUDIT_BUCKET_SIZE
      const more = before > AUDIT_FIRST_SEQ
      if (items.length >= page.limit || examined >= AUDIT_MAX_EXAMINED) {
        return { items, cursor: more ? `a1.${String(before)}` : null }
      }
    }
    return { items, cursor: null }
  }

  async function entryAt(seq: number): Promise<AuditEntry | null> {
    const key = keys.auditEntry(seq)
    const doc = await store.get<unknown>(key.pk, key.sk)
    return doc === null ? null : entryOf(doc)
  }

  async function readRange(fromSeq: number, toSeq: number): Promise<Map<number, AuditEntry | null>> {
    const found = new Map<number, AuditEntry | null>()
    let from = fromSeq
    while (from <= toSeq) {
      const end = Math.min(bucketEnd(from) - 1, toSeq)
      let cursor: string | null = null
      do {
        const result: { items: StoredDocument<unknown>[]; cursor: string | null } =
          await store.query<unknown>(keys.auditEntry(from).pk, {
            skFrom: keys.auditEntry(from).sk,
            skTo: keys.auditEntry(end).sk + '~',
            limit: MAX_QUERY_LIMIT,
            ...(cursor === null ? {} : { cursor }),
          })
        for (const doc of result.items) found.set(Number(doc.sk), entryOf(doc))
        cursor = result.cursor
      } while (cursor !== null)
      from = end + 1
    }
    return found
  }

  async function verify(range: { fromSeq?: number; limit?: number }): Promise<AuditVerification> {
    const fromSeq = range.fromSeq ?? AUDIT_FIRST_SEQ
    const limit = range.limit ?? AUDIT_MAX_VERIFY
    if (!Number.isInteger(fromSeq) || fromSeq < AUDIT_FIRST_SEQ || fromSeq > MAX_AUDIT_KEY_SEQ) {
      throw new RangeError('fromSeq is not a sequence number of the audit log')
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > AUDIT_MAX_VERIFY) {
      throw new RangeError('limit must be an integer from 1 to 5000')
    }
    const headSeq = (await findHead((await readHint())?.head ?? null))?.seq ?? 0
    const toSeq = Math.min(fromSeq + limit - 1, headSeq)
    if (toSeq < fromSeq) return { valid: true, checked: 0, headSeq, nextSeq: null }
    let prevHash = AUDIT_GENESIS_HASH
    if (fromSeq > AUDIT_FIRST_SEQ) {
      const previous = await entryAt(fromSeq - 1)
      if (previous === null)
        return { valid: false, checked: 0, headSeq, nextSeq: null, firstInvalidSeq: fromSeq }
      prevHash = previous.hash
    }
    const entries = await readRange(fromSeq, toSeq)
    let checked = 0
    for (let seq = fromSeq; seq <= toSeq; seq += 1) {
      const entry = entries.get(seq) ?? null
      const intact =
        entry !== null &&
        entry.seq === seq &&
        entry.prevHash === prevHash &&
        (await verifyAuditHash(deps.auditKey, prevHash, entry))
      if (!intact) return { valid: false, checked, headSeq, nextSeq: null, firstInvalidSeq: seq }
      prevHash = entry.hash
      checked += 1
    }
    return { valid: true, checked, headSeq, nextSeq: toSeq < headSeq ? toSeq + 1 : null }
  }

  return { append, list, verify }
}
