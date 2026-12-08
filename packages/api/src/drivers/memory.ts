import type { Clock } from '../kernel/ports/clock.js'
import {
  ConditionFailedError,
  StoreArgumentError,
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
  PutCondition,
  QueryOptions,
  QueryResult,
  StoredDocument,
} from '../kernel/ports/document-store.js'

interface Row {
  json: string
  version: number
  expiresAt: number | undefined
}

type Partition = Map<string, Row>

export interface MemoryStoreOptions {
  clock: Clock
}

function toDocument<T>(pk: string, sk: string, row: Row): StoredDocument<T> {
  const document: StoredDocument<T> = { pk, sk, data: parseData(row.json) as T, version: row.version }
  if (row.expiresAt !== undefined) document.expiresAt = row.expiresAt
  return document
}

function compareKeys(left: string, right: string): number {
  if (left < right) return -1
  return left > right ? 1 : 0
}

export class MemoryStore implements DocumentStore {
  readonly #clock: Clock
  readonly #partitions = new Map<string, Partition>()
  #closed = false

  constructor(options: MemoryStoreOptions) {
    this.#clock = options.clock
  }

  #open(): void {
    if (this.#closed) throw new StoreArgumentError('closed')
  }

  #live(pk: string, sk: string): Row | undefined {
    const partition = this.#partitions.get(pk)
    const row = partition?.get(sk)
    if (partition === undefined || row === undefined) return undefined
    if (!isExpired(row.expiresAt, this.#clock.now())) return row
    this.#remove(pk, sk)
    return undefined
  }

  #write(pk: string, sk: string, row: Row): void {
    let partition = this.#partitions.get(pk)
    if (partition === undefined) {
      partition = new Map()
      this.#partitions.set(pk, partition)
    }
    partition.set(sk, row)
  }

  #remove(pk: string, sk: string): void {
    const partition = this.#partitions.get(pk)
    if (partition === undefined) return
    partition.delete(sk)
    if (partition.size === 0) this.#partitions.delete(pk)
  }

  get<T>(pk: string, sk: string): Promise<StoredDocument<T> | null> {
    return this.#run(() => {
      checkKey(pk, sk)
      const row = this.#live(pk, sk)
      return row === undefined ? null : toDocument<T>(pk, sk, row)
    })
  }

  put<T>(doc: DocumentInput<T>, condition?: PutCondition): Promise<StoredDocument<T>> {
    return this.#run(() => {
      checkKey(doc.pk, doc.sk)
      const json = serializeData(doc.data)
      const expiresAt = checkExpiresAt(doc.expiresAt)
      const expected = normalizePutCondition(condition)
      const current = this.#live(doc.pk, doc.sk)
      if (expected.kind === 'absent' && current !== undefined) throw new ConditionFailedError()
      if (expected.kind === 'version' && current?.version !== expected.version)
        throw new ConditionFailedError()
      const row: Row = { json, version: (current?.version ?? 0) + 1, expiresAt }
      this.#write(doc.pk, doc.sk, row)
      return toDocument<T>(doc.pk, doc.sk, row)
    })
  }

  delete(pk: string, sk: string, condition?: DeleteCondition): Promise<void> {
    return this.#run(() => {
      checkKey(pk, sk)
      const expected = normalizeDeleteCondition(condition)
      const current = this.#live(pk, sk)
      if (expected !== null && current?.version !== expected) throw new ConditionFailedError()
      this.#remove(pk, sk)
    })
  }

  query<T>(pk: string, options?: QueryOptions): Promise<QueryResult<T>> {
    return this.#run(() => {
      checkPartition(pk)
      const query = normalizeQuery(options)
      const keys = [...(this.#partitions.get(pk)?.keys() ?? [])]
        .filter((sk) => sk >= query.from && sk < query.to)
        .filter((sk) => query.after === null || (query.reverse ? sk < query.after : sk > query.after))
        .sort(compareKeys)
      if (query.reverse) keys.reverse()
      const items: StoredDocument<T>[] = []
      let more = false
      for (const sk of keys) {
        const row = this.#live(pk, sk)
        if (row === undefined) continue
        if (items.length === query.limit) {
          more = true
          break
        }
        items.push(toDocument<T>(pk, sk, row))
      }
      const last = items.at(-1)
      return { items, cursor: more && last !== undefined ? encodeCursor(last.sk) : null }
    })
  }

  increment(
    pk: string,
    sk: string,
    deltas: Record<string, number>,
    options?: IncrementOptions,
  ): Promise<void> {
    return this.#run(() => {
      checkKey(pk, sk)
      const changes = normalizeDeltas(deltas)
      const expiresAt = checkExpiresAt(options?.expiresAt)
      const current = this.#live(pk, sk)
      const data = current === undefined ? {} : parseData(current.json)
      applyDeltas(data, changes)
      this.#write(pk, sk, {
        json: serializeData(data),
        version: (current?.version ?? 0) + 1,
        expiresAt: current === undefined ? expiresAt : current.expiresAt,
      })
    })
  }

  batchPut(docs: DocumentInput<unknown>[]): Promise<void> {
    return this.#run(() => {
      checkBatch(docs)
      const rows = docs.map((doc) => {
        checkKey(doc.pk, doc.sk)
        return {
          doc,
          row: { json: serializeData(doc.data), version: 1, expiresAt: checkExpiresAt(doc.expiresAt) },
        }
      })
      for (const { doc, row } of rows) this.#write(doc.pk, doc.sk, row)
    })
  }

  batchDelete(keys: DocumentKey[]): Promise<void> {
    return this.#run(() => {
      checkBatch(keys)
      for (const key of keys) checkKey(key.pk, key.sk)
      for (const key of keys) this.#remove(key.pk, key.sk)
    })
  }

  close(): Promise<void> {
    this.#closed = true
    this.#partitions.clear()
    return Promise.resolve()
  }

  #run<R>(operation: () => R): Promise<R> {
    try {
      this.#open()
      return Promise.resolve(operation())
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('store failure'))
    }
  }
}

export function createMemoryStore(options: MemoryStoreOptions): DocumentStore {
  return new MemoryStore(options)
}
