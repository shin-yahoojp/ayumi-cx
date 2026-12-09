import { operatorIdSchema, operatorSessionIdSchema, SHA256_HEX_PATTERN } from '@ayumi-cx/core'
import { z } from 'zod'
import { ConditionFailedError } from '../kernel/ports/document-store.js'
import type { DocumentStore, PutCondition } from '../kernel/ports/document-store.js'
import { StoredDataError, ignoreConflict, isConflict, queryAll } from './documents.js'
import type { Versioned } from './documents.js'
import { expiry, keys } from './keys.js'

const DROP_ATTEMPTS = 5

export const sessionRecordSchema = z.strictObject({
  sessionId: operatorSessionIdSchema,
  operatorId: operatorIdSchema,
  state: z.enum(['pending_enrollment', 'pending_mfa', 'full']),
  createdAt: z.int().min(0),
  tokenIssuedAt: z.int().min(0),
  lastSeenAt: z.int().min(0),
  absoluteExpiresAt: z.int().min(0),
  authenticatedAt: z.int().min(0).nullable(),
  failures: z.int().min(0),
  challenge: z
    .strictObject({
      hash: z.string().regex(SHA256_HEX_PATTERN),
      purpose: z.enum(['registration', 'authentication']),
      expiresAt: z.int().min(0),
    })
    .optional(),
})

export type SessionRecord = z.infer<typeof sessionRecordSchema>
export type SessionChallenge = NonNullable<SessionRecord['challenge']>

const sessionIndexSchema = z.strictObject({
  tokenHash: z.string().regex(SHA256_HEX_PATTERN),
  state: sessionRecordSchema.shape.state,
  createdAt: z.int().min(0),
  lastSeenAt: z.int().min(0),
  expiresAt: z.int().min(0),
})

export type SessionIndexEntry = z.infer<typeof sessionIndexSchema> & { sessionId: string }

export interface SessionsRepository {
  find(tokenHash: string): Promise<Versioned<SessionRecord> | null>
  create(tokenHash: string, record: SessionRecord, expiresAtMs: number): Promise<void>
  touch(
    tokenHash: string,
    record: SessionRecord,
    expiresAtMs: number,
    condition?: PutCondition,
  ): Promise<number>
  rotate(
    previous: { readonly tokenHash: string; readonly version: number },
    tokenHash: string,
    record: SessionRecord,
    expiresAtMs: number,
  ): Promise<void>
  listByOperator(operatorId: string): Promise<SessionIndexEntry[]>
  revoke(operatorId: string, sessionId: string): Promise<boolean>
  revokeAll(operatorId: string, options?: { except?: string }): Promise<number>
}

export function createSessionsRepository(deps: { store: DocumentStore }): SessionsRepository {
  const { store } = deps

  async function putIndex(
    tokenHash: string,
    record: SessionRecord,
    expiresAtMs: number,
    condition?: PutCondition,
  ): Promise<void> {
    const data = sessionIndexSchema.parse({
      tokenHash,
      state: record.state,
      createdAt: record.createdAt,
      lastSeenAt: record.lastSeenAt,
      expiresAt: expiresAtMs,
    })
    const key = keys.operatorSession(record.operatorId, record.sessionId)
    await store.put({ ...key, data, expiresAt: expiry.session(expiresAtMs) }, condition)
  }

  // A revoke or rotation may land between the session write and this one; the index is only
  // refreshed while it still names this token, so it never outlives or misdirects a revocation.
  async function refreshIndex(tokenHash: string, record: SessionRecord, expiresAtMs: number): Promise<void> {
    const key = keys.operatorSession(record.operatorId, record.sessionId)
    const current = await store.get<unknown>(key.pk, key.sk)
    if (current === null) return
    const parsed = sessionIndexSchema.safeParse(current.data)
    if (!parsed.success) throw new StoredDataError('session index')
    if (parsed.data.tokenHash !== tokenHash) return
    await ignoreConflict(() => putIndex(tokenHash, record, expiresAtMs, { ifVersion: current.version }))
  }

  async function putSession(
    tokenHash: string,
    record: SessionRecord,
    expiresAtMs: number,
    condition?: PutCondition,
  ): Promise<number> {
    const doc = { ...keys.session(tokenHash), data: record, expiresAt: expiry.session(expiresAtMs) }
    return (await store.put(doc, condition)).version
  }

  async function listByOperator(operatorId: string): Promise<SessionIndexEntry[]> {
    const entries: SessionIndexEntry[] = []
    for (const doc of await queryAll(store, keys.operatorSessions(operatorId))) {
      const parsed = sessionIndexSchema.safeParse(doc.data)
      if (!parsed.success) throw new StoredDataError('session index')
      entries.push({ ...parsed.data, sessionId: doc.sk })
    }
    return entries
  }

  async function putNew(tokenHash: string, record: SessionRecord, expiresAtMs: number): Promise<void> {
    await putIndex(tokenHash, record, expiresAtMs)
    try {
      await putSession(tokenHash, record, expiresAtMs, { ifAbsent: true })
    } catch (error) {
      if (!isConflict(error)) throw error
      const indexKey = keys.operatorSession(record.operatorId, record.sessionId)
      await store.delete(indexKey.pk, indexKey.sk)
      throw error
    }
  }

  async function readIndex(operatorId: string, sessionId: string): Promise<Versioned<string> | null> {
    const key = keys.operatorSession(operatorId, sessionId)
    const current = await store.get<unknown>(key.pk, key.sk)
    if (current === null) return null
    const parsed = sessionIndexSchema.safeParse(current.data)
    if (!parsed.success) throw new StoredDataError('session index')
    return { value: parsed.data.tokenHash, version: current.version }
  }

  // The index is removed only in the version whose token was deleted; a rotation that rewrote it in
  // between makes the next pass delete the new token as well, so a revoked session cannot survive.
  async function drop(operatorId: string, sessionId: string): Promise<void> {
    const indexKey = keys.operatorSession(operatorId, sessionId)
    for (let attempt = 0; attempt < DROP_ATTEMPTS; attempt += 1) {
      const entry = await readIndex(operatorId, sessionId)
      if (entry === null) return
      const sessionKey = keys.session(entry.value)
      await store.delete(sessionKey.pk, sessionKey.sk)
      if (await ignoreConflict(() => store.delete(indexKey.pk, indexKey.sk, { ifVersion: entry.version })))
        return
    }
    throw new ConditionFailedError()
  }

  return {
    async find(tokenHash): Promise<Versioned<SessionRecord> | null> {
      const key = keys.session(tokenHash)
      const doc = await store.get<unknown>(key.pk, key.sk)
      if (doc === null) return null
      const parsed = sessionRecordSchema.safeParse(doc.data)
      if (!parsed.success) throw new StoredDataError('session')
      return { value: parsed.data, version: doc.version }
    },

    async create(tokenHash, record, expiresAtMs): Promise<void> {
      await putNew(tokenHash, sessionRecordSchema.parse(record), expiresAtMs)
    },

    async touch(tokenHash, record, expiresAtMs, condition): Promise<number> {
      const checked = sessionRecordSchema.parse(record)
      const version = await putSession(tokenHash, checked, expiresAtMs, condition)
      await refreshIndex(tokenHash, checked, expiresAtMs)
      return version
    },

    // The old token is removed only if it is unchanged, so a revoked or concurrently used session
    // cannot be promoted or revived. The index is replaced only in the version read before, and the new
    // token is written first, so a revoke in between either removes the new token or makes this fail.
    async rotate(previous, tokenHash, record, expiresAtMs): Promise<void> {
      const checked = sessionRecordSchema.parse(record)
      const index = await readIndex(checked.operatorId, checked.sessionId)
      if (index?.value !== previous.tokenHash) throw new ConditionFailedError()
      const previousKey = keys.session(previous.tokenHash)
      await store.delete(previousKey.pk, previousKey.sk, { ifVersion: previous.version })
      await putSession(tokenHash, checked, expiresAtMs, { ifAbsent: true })
      try {
        await putIndex(tokenHash, checked, expiresAtMs, { ifVersion: index.version })
      } catch (error) {
        const sessionKey = keys.session(tokenHash)
        await store.delete(sessionKey.pk, sessionKey.sk)
        throw error
      }
    },

    listByOperator,

    async revoke(operatorId, sessionId): Promise<boolean> {
      const entry = (await listByOperator(operatorId)).find((candidate) => candidate.sessionId === sessionId)
      if (entry === undefined) return false
      await drop(operatorId, entry.sessionId)
      return true
    },

    async revokeAll(operatorId, options = {}): Promise<number> {
      const entries = (await listByOperator(operatorId)).filter((entry) => entry.sessionId !== options.except)
      for (const entry of entries) await drop(operatorId, entry.sessionId)
      return entries.length
    },
  }
}
