import { createHash } from 'node:crypto'
import type { Clock } from '../kernel/ports/clock.js'
import {
  ConditionFailedError,
  StoreArgumentError,
  TransientStoreError,
  applyDeltas,
  checkBatch,
  checkExpiresAt,
  checkKey,
  checkPartition,
  encodeCursor,
  isExpired,
  normalizeDeleteCondition,
  normalizeDeltas,
  normalizePutCondition,
  normalizeQuery,
  parseData,
  serializeData,
} from '../kernel/ports/document-store.js'
import type {
  DeleteCondition,
  DocumentInput,
  DocumentKey,
  DocumentStore,
  IncrementOptions,
  NormalizedPutCondition,
  NormalizedQuery,
  PutCondition,
  QueryOptions,
  QueryResult,
  StoredDocument,
} from '../kernel/ports/document-store.js'
import { systemRandom } from '../kernel/ports/random.js'
import type { Random } from '../kernel/ports/random.js'
import {
  DEFAULT_RETRY_POLICY,
  RetryableFailure,
  createRetrier,
  realSleep,
  recordWrite,
  replayLanded,
  writeToken,
} from './retry.js'
import type { Retrier, RetryPolicy, Sleep } from './retry.js'

export const FIRESTORE_BATCH_SIZE = 400
const TRANSACTION_ATTEMPTS = 10
const MAX_TIMESTAMP_SECONDS = 253_402_300_799

export type FirestoreFields = Record<string, unknown>

export interface FirestoreSnapshot {
  readonly exists: boolean
  data(): FirestoreFields | undefined
}

export interface FirestoreDocumentReference {
  get(): Promise<FirestoreSnapshot>
  delete(): Promise<unknown>
}

export interface FirestoreQuery {
  where(field: string, operator: '==' | '>=' | '<', value: string): FirestoreQuery
  orderBy(field: string, direction: 'asc' | 'desc'): FirestoreQuery
  startAfter(value: string): FirestoreQuery
  limit(count: number): FirestoreQuery
  get(): Promise<{ readonly docs: readonly FirestoreSnapshot[] }>
}

export interface FirestoreCollection {
  doc(id: string): FirestoreDocumentReference
  where(field: string, operator: '==', value: string): FirestoreQuery
}

export interface FirestoreTransaction {
  get(reference: FirestoreDocumentReference): Promise<FirestoreSnapshot>
  set(reference: FirestoreDocumentReference, fields: FirestoreFields): unknown
  delete(reference: FirestoreDocumentReference): unknown
}

export interface FirestoreWriteBatch {
  set(reference: FirestoreDocumentReference, fields: FirestoreFields): unknown
  delete(reference: FirestoreDocumentReference): unknown
  commit(): Promise<unknown>
}

export interface FirestoreClient {
  collection(path: string): FirestoreCollection
  runTransaction<T>(
    update: (transaction: FirestoreTransaction) => Promise<T>,
    options?: { maxAttempts?: number },
  ): Promise<T>
  batch(): FirestoreWriteBatch
  terminate(): Promise<void>
}

export interface FirestoreTimestamps {
  fromSeconds(seconds: number): unknown
  toSeconds(value: unknown): number | null
}

export interface FirestoreStoreOptions {
  readonly client: FirestoreClient
  readonly collection: string
  readonly clock: Clock
  readonly timestamps: FirestoreTimestamps
  readonly random?: Random
  readonly sleep?: Sleep
  readonly retry?: RetryPolicy
  readonly ownsClient?: boolean
}

interface StoredRecord {
  readonly sk: string
  readonly json: string
  readonly version: number
  readonly expiresAt: number | undefined
  readonly history: string[]
}

function readHistory(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string'))
    throw new TransientStoreError()
  return value
}

const RETRYABLE_CODES: readonly (number | string)[] = [
  4,
  8,
  10,
  13,
  14,
  'deadline-exceeded',
  'resource-exhausted',
  'aborted',
  'internal',
  'unavailable',
]

function codeOf(error: unknown): number | string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null
  const code = error.code
  return typeof code === 'number' || typeof code === 'string' ? code : null
}

export function classifyFirestoreError(error: unknown): unknown {
  if (error instanceof StoreArgumentError || error instanceof ConditionFailedError) return error
  if (error instanceof TransientStoreError) return error
  const code = codeOf(error)
  if (code !== null && RETRYABLE_CODES.includes(code)) return new RetryableFailure({ cause: error })
  return new TransientStoreError({ cause: error })
}

export function firestoreDocumentId(pk: string, sk: string): string {
  return createHash('sha256').update(`${pk}\n${sk}`).digest('hex')
}

function uniqueByKey<T extends DocumentKey>(entries: readonly T[]): T[] {
  const unique = new Map<string, T>()
  for (const entry of entries) unique.set(`${entry.pk}\n${entry.sk}`, entry)
  return [...unique.values()]
}

export class FirestoreStore implements DocumentStore {
  readonly #client: FirestoreClient
  readonly #collection: FirestoreCollection
  readonly #clock: Clock
  readonly #timestamps: FirestoreTimestamps
  readonly #retrier: Retrier
  readonly #random: Random
  readonly #ownsClient: boolean
  #closed = false

  constructor(options: FirestoreStoreOptions) {
    this.#client = options.client
    this.#collection = options.client.collection(options.collection)
    this.#clock = options.clock
    this.#timestamps = options.timestamps
    this.#random = options.random ?? systemRandom
    this.#retrier = createRetrier(
      options.retry ?? DEFAULT_RETRY_POLICY,
      this.#random,
      options.sleep ?? realSleep,
    )
    this.#ownsClient = options.ownsClient ?? false
  }

  #open(): void {
    if (this.#closed) throw new StoreArgumentError('closed')
  }

  #reference(pk: string, sk: string): FirestoreDocumentReference {
    return this.#collection.doc(firestoreDocumentId(pk, sk))
  }

  async #call<T>(operation: () => Promise<T>): Promise<T> {
    return this.#retrier.run(operation, classifyFirestoreError)
  }

  #transaction<T>(update: (transaction: FirestoreTransaction) => Promise<T>): Promise<T> {
    return this.#call(() => this.#client.runTransaction(update, { maxAttempts: TRANSACTION_ATTEMPTS }))
  }

  #decode(pk: string, snapshot: FirestoreSnapshot, expectedSk: string | null): StoredRecord | null {
    if (!snapshot.exists) return null
    const fields = snapshot.data()
    if (fields === undefined) return null
    const { pk: storedPk, sk, data, version } = fields
    if (storedPk !== pk || typeof sk !== 'string' || (expectedSk !== null && sk !== expectedSk))
      throw new TransientStoreError()
    if (typeof data !== 'string' || typeof version !== 'number') throw new TransientStoreError()
    const expiresAt =
      fields.expiresAt === undefined ? undefined : this.#timestamps.toSeconds(fields.expiresAt)
    if (expiresAt === null) throw new TransientStoreError()
    return { sk, json: data, version, expiresAt, history: readHistory(fields.w) }
  }

  #live(pk: string, sk: string, snapshot: FirestoreSnapshot): StoredRecord | null {
    const record = this.#decode(pk, snapshot, sk)
    return record === null || isExpired(record.expiresAt, this.#clock.now()) ? null : record
  }

  #fields(
    pk: string,
    sk: string,
    json: string,
    version: number,
    expiresAt: number | undefined,
    history: string[],
  ): FirestoreFields {
    const fields: FirestoreFields = { pk, sk, data: json, version, w: history }
    if (expiresAt !== undefined && expiresAt > MAX_TIMESTAMP_SECONDS)
      throw new StoreArgumentError('expires_at')
    if (expiresAt !== undefined) fields.expiresAt = this.#timestamps.fromSeconds(expiresAt)
    return fields
  }

  #document<T>(pk: string, record: StoredRecord): StoredDocument<T> {
    const document: StoredDocument<T> = {
      pk,
      sk: record.sk,
      data: parseData(record.json) as T,
      version: record.version,
    }
    if (record.expiresAt !== undefined) document.expiresAt = record.expiresAt
    return document
  }

  async get<T>(pk: string, sk: string): Promise<StoredDocument<T> | null> {
    this.#open()
    checkKey(pk, sk)
    const snapshot = await this.#call(() => this.#reference(pk, sk).get())
    const record = this.#live(pk, sk, snapshot)
    return record === null ? null : this.#document<T>(pk, record)
  }

  async put<T>(doc: DocumentInput<T>, condition?: PutCondition): Promise<StoredDocument<T>> {
    this.#open()
    checkKey(doc.pk, doc.sk)
    const json = serializeData(doc.data)
    const expiresAt = checkExpiresAt(doc.expiresAt)
    const expected = normalizePutCondition(condition)
    const reference = this.#reference(doc.pk, doc.sk)
    const token = writeToken(this.#random)
    let base: number | null = null
    // A transaction retried after a lost commit response finds its token in the write history and does
    // not apply twice (SEC-73, §11.1).
    const version = await this.#transaction(async (transaction) => {
      const current = this.#live(doc.pk, doc.sk, await transaction.get(reference))
      if (base !== null && current !== null && replayLanded(current, token, base)) {
        return current.version - (current.history.length - 1 - current.history.indexOf(token))
      }
      const next = nextVersion(expected, current)
      base ??= next - 1
      const history = recordWrite(current?.history ?? [], token)
      transaction.set(reference, this.#fields(doc.pk, doc.sk, json, next, expiresAt, history))
      return next
    })
    return this.#document<T>(doc.pk, { sk: doc.sk, json, version, expiresAt, history: [] })
  }

  async delete(pk: string, sk: string, condition?: DeleteCondition): Promise<void> {
    this.#open()
    checkKey(pk, sk)
    const expected = normalizeDeleteCondition(condition)
    const reference = this.#reference(pk, sk)
    if (expected === null) {
      await this.#call(() => reference.delete())
      return
    }
    await this.#transaction(async (transaction) => {
      const current = this.#live(pk, sk, await transaction.get(reference))
      if (current?.version !== expected) throw new ConditionFailedError()
      transaction.delete(reference)
    })
  }

  async query<T>(pk: string, options?: QueryOptions): Promise<QueryResult<T>> {
    this.#open()
    checkPartition(pk)
    const query = normalizeQuery(options)
    if (query.from >= query.to) return { items: [], cursor: null }
    const found = await this.#collect(pk, query)
    const more = found.length > query.limit
    const items = found.slice(0, query.limit).map((record) => this.#document<T>(pk, record))
    const last = items.at(-1)
    return { items, cursor: more && last !== undefined ? encodeCursor(last.sk) : null }
  }

  async #collect(pk: string, query: NormalizedQuery): Promise<StoredRecord[]> {
    const wanted = query.limit + 1
    const found: StoredRecord[] = []
    let after = query.after
    for (;;) {
      const pageSize = wanted - found.length
      let request = this.#collection
        .where('pk', '==', pk)
        .where('sk', '>=', query.from)
        .where('sk', '<', query.to)
        .orderBy('sk', query.reverse ? 'desc' : 'asc')
      if (after !== null) request = request.startAfter(after)
      const page = request.limit(pageSize)
      const snapshot = await this.#call(() => page.get())
      for (const document of snapshot.docs) {
        const record = this.#decode(pk, document, null)
        if (record === null) continue
        after = record.sk
        if (!isExpired(record.expiresAt, this.#clock.now())) found.push(record)
      }
      if (found.length >= wanted || snapshot.docs.length < pageSize) return found
    }
  }

  async increment(
    pk: string,
    sk: string,
    deltas: Record<string, number>,
    options?: IncrementOptions,
  ): Promise<void> {
    this.#open()
    checkKey(pk, sk)
    const changes = normalizeDeltas(deltas)
    const expiresAt = checkExpiresAt(options?.expiresAt)
    const reference = this.#reference(pk, sk)
    const token = writeToken(this.#random)
    let base: number | null = null
    await this.#transaction(async (transaction) => {
      const current = this.#live(pk, sk, await transaction.get(reference))
      if (base !== null && current !== null && replayLanded(current, token, base)) return
      const data = current === null ? {} : parseData(current.json)
      applyDeltas(data, changes)
      const json = serializeData(data)
      const version = (current?.version ?? 0) + 1
      base ??= version - 1
      const history = recordWrite(current?.history ?? [], token)
      transaction.set(
        reference,
        this.#fields(pk, sk, json, version, current === null ? expiresAt : current.expiresAt, history),
      )
    })
  }

  async batchPut(docs: DocumentInput<unknown>[]): Promise<void> {
    this.#open()
    checkBatch(docs)
    const writes = uniqueByKey(
      docs.map((doc) => {
        checkKey(doc.pk, doc.sk)
        const expiresAt = checkExpiresAt(doc.expiresAt)
        const fields = this.#fields(doc.pk, doc.sk, serializeData(doc.data), 1, expiresAt, [])
        return { pk: doc.pk, sk: doc.sk, fields }
      }),
    )
    await this.#commitChunks(writes, (batch, write) =>
      batch.set(this.#reference(write.pk, write.sk), write.fields),
    )
  }

  async batchDelete(keys: DocumentKey[]): Promise<void> {
    this.#open()
    checkBatch(keys)
    for (const key of keys) checkKey(key.pk, key.sk)
    await this.#commitChunks(uniqueByKey(keys), (batch, key) => batch.delete(this.#reference(key.pk, key.sk)))
  }

  async #commitChunks<E>(
    entries: readonly E[],
    add: (batch: FirestoreWriteBatch, entry: E) => unknown,
  ): Promise<void> {
    for (let start = 0; start < entries.length; start += FIRESTORE_BATCH_SIZE) {
      const chunk = entries.slice(start, start + FIRESTORE_BATCH_SIZE)
      await this.#call(() => {
        const batch = this.#client.batch()
        for (const entry of chunk) add(batch, entry)
        return batch.commit()
      })
    }
  }

  async close(): Promise<void> {
    const wasOpen = !this.#closed
    this.#closed = true
    if (wasOpen && this.#ownsClient) await this.#client.terminate()
  }
}

function nextVersion(expected: NormalizedPutCondition, current: StoredRecord | null): number {
  if (expected.kind === 'absent' && current !== null) throw new ConditionFailedError()
  if (expected.kind === 'version' && current?.version !== expected.version) throw new ConditionFailedError()
  return (current?.version ?? 0) + 1
}

export function createFirestoreStore(options: FirestoreStoreOptions): DocumentStore {
  return new FirestoreStore(options)
}

export interface FirestoreConnection {
  readonly database: string
  readonly collection: string
}

export async function openFirestoreStore(
  connection: FirestoreConnection,
  clock: Clock,
): Promise<DocumentStore> {
  const { Firestore, Timestamp } = await import('@google-cloud/firestore')
  const client: FirestoreClient = new Firestore({
    databaseId: connection.database,
    ignoreUndefinedProperties: false,
  })
  const timestamps: FirestoreTimestamps = {
    fromSeconds: (seconds) => new Timestamp(seconds, 0),
    toSeconds: (value) => (value instanceof Timestamp && value.nanoseconds === 0 ? value.seconds : null),
  }
  return createFirestoreStore({
    client,
    collection: connection.collection,
    clock,
    timestamps,
    ownsClient: true,
  })
}
