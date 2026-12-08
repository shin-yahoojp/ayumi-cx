import { createHash } from 'node:crypto'
import type { Clock } from '../kernel/ports/clock.js'
import {
  ConditionFailedError,
  StoreArgumentError,
  TransientStoreError,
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
  serializeData,
} from '../kernel/ports/document-store.js'
import type {
  DeleteCondition,
  DocumentInput,
  DocumentKey,
  DocumentStore,
  IncrementOptions,
  NormalizedQuery,
  PutCondition,
  QueryOptions,
  QueryResult,
  StoredDocument,
} from '../kernel/ports/document-store.js'
import { systemRandom } from '../kernel/ports/random.js'
import type { Random } from '../kernel/ports/random.js'
import { createdData, effectiveData, rewriteData } from './overlay.js'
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

export const COSMOS_BATCH_CONCURRENCY = 8
export const COSMOS_WRITE_ATTEMPTS = 12
const NEVER_EXPIRES = -1

export interface CosmosDocument {
  id: string
  pk: string
  sk: string
  data: string
  version: number
  ttl: number
  expiresAt?: number
  w?: string[]
}

export interface CosmosRequestOptions {
  accessCondition?: { type: 'IfMatch'; condition: string }
}

export interface CosmosItemResponse {
  readonly resource?: unknown
}

export interface CosmosItemHandle {
  read(): Promise<CosmosItemResponse>
  replace(body: CosmosDocument, options?: CosmosRequestOptions): Promise<CosmosItemResponse>
  delete(options?: CosmosRequestOptions): Promise<unknown>
}

export interface CosmosQuerySpec {
  query: string
  parameters: { name: string; value: string }[]
}

export interface CosmosItemsHandle {
  create(body: CosmosDocument): Promise<CosmosItemResponse>
  upsert(body: CosmosDocument): Promise<CosmosItemResponse>
  query(
    spec: CosmosQuerySpec,
    options: { partitionKey: string; maxItemCount: number },
  ): { fetchNext(): Promise<{ readonly resources: readonly unknown[]; readonly hasMoreResults: boolean }> }
}

export interface CosmosContainerHandle {
  item(id: string, partitionKey: string): CosmosItemHandle
  readonly items: CosmosItemsHandle
}

export interface CosmosStoreOptions {
  readonly container: CosmosContainerHandle
  readonly clock: Clock
  readonly random?: Random
  readonly sleep?: Sleep
  readonly retry?: RetryPolicy
  readonly dispose?: () => void
}

interface RawItem {
  readonly sk: string
  readonly json: string
  readonly version: number
  readonly expiresAt: number | undefined
  readonly etag: string
  readonly history: string[]
}

const RETRYABLE_STATUS: readonly number[] = [408, 429, 449, 500, 502, 503, 504]
const NETWORK_CODES: readonly string[] = ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED', 'EAI_AGAIN']

function statusOf(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null
  const code = 'code' in error ? error.code : undefined
  if (typeof code === 'number') return code
  const status = 'statusCode' in error ? error.statusCode : undefined
  return typeof status === 'number' ? status : null
}

function networkCode(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) return ''
  return typeof error.code === 'string' ? error.code : ''
}

function hasStatus(error: unknown, status: number): boolean {
  return statusOf(error) === status
}

export function classifyCosmosError(error: unknown): unknown {
  if (error instanceof StoreArgumentError || error instanceof ConditionFailedError) return error
  if (error instanceof TransientStoreError) return error
  const status = statusOf(error)
  if (status === 404 || status === 409 || status === 412) return error
  if (status === 413) return new StoreArgumentError('data_too_large')
  if ((status !== null && RETRYABLE_STATUS.includes(status)) || NETWORK_CODES.includes(networkCode(error)))
    return new RetryableFailure({ cause: error })
  return new TransientStoreError({ cause: error })
}

export function cosmosItemId(sk: string): string {
  return createHash('sha256').update(sk).digest('hex')
}

function readItem(pk: string, value: unknown): RawItem {
  if (typeof value !== 'object' || value === null) throw new TransientStoreError()
  const item = value as Record<string, unknown>
  const { pk: storedPk, sk, data, version, expiresAt, _etag: etag, w: history } = item
  if (storedPk !== pk || typeof sk !== 'string' || typeof data !== 'string' || typeof version !== 'number')
    throw new TransientStoreError()
  if (typeof etag !== 'string' || (expiresAt !== undefined && typeof expiresAt !== 'number'))
    throw new TransientStoreError()
  return { sk, json: data, version, expiresAt, etag, history: readHistory(history) }
}

function readHistory(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string'))
    throw new TransientStoreError()
  return value
}

function toDocument<T>(pk: string, raw: RawItem): StoredDocument<T> {
  const document: StoredDocument<T> = {
    pk,
    sk: raw.sk,
    data: effectiveData(raw.json, null) as T,
    version: raw.version,
  }
  if (raw.expiresAt !== undefined) document.expiresAt = raw.expiresAt
  return document
}

function ifMatch(etag: string): CosmosRequestOptions {
  return { accessCondition: { type: 'IfMatch', condition: etag } }
}

function uniqueByKey<T extends DocumentKey>(entries: readonly T[]): T[] {
  const unique = new Map<string, T>()
  for (const entry of entries) unique.set(`${entry.pk}\n${entry.sk}`, entry)
  return [...unique.values()]
}

export class CosmosStore implements DocumentStore {
  readonly #container: CosmosContainerHandle
  readonly #clock: Clock
  readonly #random: Random
  readonly #retrier: Retrier
  readonly #dispose: (() => void) | null
  readonly #increments = new Map<string, Promise<unknown>>()
  #closed = false

  constructor(options: CosmosStoreOptions) {
    this.#container = options.container
    this.#clock = options.clock
    this.#random = options.random ?? systemRandom
    this.#retrier = createRetrier(
      options.retry ?? DEFAULT_RETRY_POLICY,
      this.#random,
      options.sleep ?? realSleep,
    )
    this.#dispose = options.dispose ?? null
  }

  #open(): void {
    if (this.#closed) throw new StoreArgumentError('closed')
  }

  #nowSeconds(): number {
    return Math.floor(this.#clock.now() / 1000)
  }

  #ttl(expiresAt: number | undefined): number {
    return expiresAt === undefined ? NEVER_EXPIRES : Math.max(1, expiresAt - this.#nowSeconds())
  }

  #body(
    pk: string,
    sk: string,
    json: string,
    version: number,
    expiresAt: number | undefined,
    history: readonly string[],
  ): CosmosDocument {
    const body: CosmosDocument = {
      id: cosmosItemId(sk),
      pk,
      sk,
      data: json,
      version,
      ttl: this.#ttl(expiresAt),
      w: recordWrite(history, writeToken(this.#random)),
    }
    if (expiresAt !== undefined) body.expiresAt = expiresAt
    return body
  }

  #item(pk: string, sk: string): CosmosItemHandle {
    return this.#container.item(cosmosItemId(sk), pk)
  }

  async #call<T>(operation: () => Promise<T>): Promise<T> {
    return this.#retrier.run(operation, classifyCosmosError)
  }

  async #attempt(operation: () => Promise<unknown>, ...lost: number[]): Promise<boolean> {
    try {
      await this.#call(operation)
      return true
    } catch (error) {
      if (lost.some((status) => hasStatus(error, status))) return false
      throw error
    }
  }

  async #readRaw(pk: string, sk: string): Promise<RawItem | null> {
    let response: CosmosItemResponse
    try {
      response = await this.#call(() => this.#item(pk, sk).read())
    } catch (error) {
      if (hasStatus(error, 404)) return null
      throw error
    }
    if (response.resource === undefined) return null
    const raw = readItem(pk, response.resource)
    if (raw.sk !== sk) throw new TransientStoreError()
    return raw
  }

  #live(raw: RawItem | null): RawItem | null {
    return raw !== null && !isExpired(raw.expiresAt, this.#clock.now()) ? raw : null
  }

  // A retried create or replace whose first response was lost may have been applied already and then
  // fails its own condition; the write history stored with the body tells whether it landed (SEC-73, §11.1).
  async #write(body: CosmosDocument, operation: () => Promise<unknown>, ...lost: number[]): Promise<boolean> {
    let sent = 0
    const written = await this.#attempt(
      () => {
        sent += 1
        return operation()
      },
      ...lost,
    )
    if (written || sent < 2) return written
    const token = body.w?.at(-1) ?? ''
    return replayLanded(await this.#readRaw(body.pk, body.sk), token, body.version - 1)
  }

  #create(body: CosmosDocument): Promise<boolean> {
    return this.#write(body, () => this.#container.items.create(body), 409)
  }

  #replace(body: CosmosDocument, etag: string): Promise<boolean> {
    return this.#write(body, () => this.#item(body.pk, body.sk).replace(body, ifMatch(etag)), 412, 404)
  }

  async #writeLoop(attempt: (round: number) => Promise<boolean>): Promise<void> {
    for (let round = 0; round < COSMOS_WRITE_ATTEMPTS; round += 1) {
      if (round > 1) await this.#retrier.pause(round)
      if (await attempt(round)) return
    }
    throw new TransientStoreError()
  }

  async get<T>(pk: string, sk: string): Promise<StoredDocument<T> | null> {
    this.#open()
    checkKey(pk, sk)
    const live = this.#live(await this.#readRaw(pk, sk))
    return live === null ? null : toDocument<T>(pk, live)
  }

  async put<T>(doc: DocumentInput<T>, condition?: PutCondition): Promise<StoredDocument<T>> {
    this.#open()
    checkKey(doc.pk, doc.sk)
    const json = serializeData(doc.data)
    const expiresAt = checkExpiresAt(doc.expiresAt)
    const expected = normalizePutCondition(condition)
    let version = 0
    await this.#writeLoop(async () => {
      const raw = await this.#readRaw(doc.pk, doc.sk)
      const live = this.#live(raw)
      if (expected.kind === 'absent' && live !== null) throw new ConditionFailedError()
      if (expected.kind === 'version' && live?.version !== expected.version) throw new ConditionFailedError()
      version = (live?.version ?? 0) + 1
      const body = this.#body(doc.pk, doc.sk, json, version, expiresAt, raw?.history ?? [])
      if (raw === null) return this.#create(body)
      const written = await this.#replace(body, raw.etag)
      if (!written && expected.kind === 'version') throw new ConditionFailedError()
      return written
    })
    return toDocument<T>(doc.pk, { sk: doc.sk, json, version, expiresAt, etag: '', history: [] })
  }

  async delete(pk: string, sk: string, condition?: DeleteCondition): Promise<void> {
    this.#open()
    checkKey(pk, sk)
    const expected = normalizeDeleteCondition(condition)
    if (expected === null) {
      await this.#attempt(() => this.#item(pk, sk).delete(), 404)
      return
    }
    const live = this.#live(await this.#readRaw(pk, sk))
    if (live?.version !== expected) throw new ConditionFailedError()
    const deleted = await this.#attempt(() => this.#item(pk, sk).delete(ifMatch(live.etag)), 412, 404)
    if (!deleted) throw new ConditionFailedError()
  }

  async query<T>(pk: string, options?: QueryOptions): Promise<QueryResult<T>> {
    this.#open()
    checkPartition(pk)
    const query = normalizeQuery(options)
    if (query.from >= query.to) return { items: [], cursor: null }
    const found = await this.#collect(pk, query)
    const more = found.length > query.limit
    const items = found.slice(0, query.limit).map((raw) => toDocument<T>(pk, raw))
    const last = items.at(-1)
    return { items, cursor: more && last !== undefined ? encodeCursor(last.sk) : null }
  }

  #querySpec(pk: string, query: NormalizedQuery): CosmosQuerySpec {
    const clauses = ['c.pk = @pk', 'c.sk >= @from', 'c.sk < @to']
    const parameters = [
      { name: '@pk', value: pk },
      { name: '@from', value: query.from },
      { name: '@to', value: query.to },
    ]
    if (query.after !== null) {
      clauses.push(query.reverse ? 'c.sk < @after' : 'c.sk > @after')
      parameters.push({ name: '@after', value: query.after })
    }
    const order = query.reverse ? 'DESC' : 'ASC'
    return { query: `SELECT * FROM c WHERE ${clauses.join(' AND ')} ORDER BY c.sk ${order}`, parameters }
  }

  async #collect(pk: string, query: NormalizedQuery): Promise<RawItem[]> {
    const wanted = query.limit + 1
    const found: RawItem[] = []
    const iterator = this.#container.items.query(this.#querySpec(pk, query), {
      partitionKey: pk,
      maxItemCount: wanted,
    })
    for (;;) {
      const page = await this.#call(() => iterator.fetchNext())
      for (const resource of page.resources) {
        const live = this.#live(readItem(pk, resource))
        if (live === null) continue
        found.push(live)
        if (found.length === wanted) return found
      }
      if (!page.hasMoreResults) return found
    }
  }

  // Increments of one document made by this instance run one after another, so only another
  // instance can make the If-Match replace lose; the write loop bounds those retries.
  async #inTurn(pk: string, sk: string, operation: () => Promise<void>): Promise<void> {
    const key = `${pk}\n${sk}`
    const previous = this.#increments.get(key) ?? Promise.resolve()
    const turn = previous.then(operation)
    const settled = turn.catch(() => undefined)
    this.#increments.set(key, settled)
    try {
      await turn
    } finally {
      if (this.#increments.get(key) === settled) this.#increments.delete(key)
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
    await this.#inTurn(pk, sk, () =>
      this.#writeLoop(async () => {
        const raw = await this.#readRaw(pk, sk)
        const live = this.#live(raw)
        if (live === null) {
          const body = this.#body(pk, sk, createdData(changes), 1, expiresAt, raw?.history ?? [])
          return raw === null ? this.#create(body) : this.#replace(body, raw.etag)
        }
        const json = rewriteData(live.json, null, changes)
        const body = this.#body(pk, sk, json, live.version + 1, live.expiresAt, live.history)
        return this.#replace(body, live.etag)
      }),
    )
  }

  async batchPut(docs: DocumentInput<unknown>[]): Promise<void> {
    this.#open()
    checkBatch(docs)
    const bodies = uniqueByKey(
      docs.map((doc) => {
        checkKey(doc.pk, doc.sk)
        return this.#body(doc.pk, doc.sk, serializeData(doc.data), 1, checkExpiresAt(doc.expiresAt), [])
      }),
    )
    await this.#inParallel(bodies, (body) => this.#call(() => this.#container.items.upsert(body)))
  }

  async batchDelete(keys: DocumentKey[]): Promise<void> {
    this.#open()
    checkBatch(keys)
    for (const key of keys) checkKey(key.pk, key.sk)
    await this.#inParallel(uniqueByKey(keys), (key) =>
      this.#attempt(() => this.#item(key.pk, key.sk).delete(), 404),
    )
  }

  async #inParallel<E>(entries: readonly E[], run: (entry: E) => Promise<unknown>): Promise<void> {
    for (let start = 0; start < entries.length; start += COSMOS_BATCH_CONCURRENCY) {
      await Promise.all(entries.slice(start, start + COSMOS_BATCH_CONCURRENCY).map(run))
    }
  }

  close(): Promise<void> {
    if (!this.#closed) this.#dispose?.()
    this.#closed = true
    return Promise.resolve()
  }
}

export function createCosmosStore(options: CosmosStoreOptions): DocumentStore {
  return new CosmosStore(options)
}

export interface CosmosConnection {
  readonly endpoint: string
  readonly database: string
  readonly container: string
}

export async function openCosmosStore(connection: CosmosConnection, clock: Clock): Promise<DocumentStore> {
  const [{ CosmosClient }, { DefaultAzureCredential }] = await Promise.all([
    import('@azure/cosmos'),
    import('@azure/identity'),
  ])
  const client = new CosmosClient({
    endpoint: connection.endpoint,
    aadCredentials: new DefaultAzureCredential(),
    connectionPolicy: {
      retryOptions: { maxRetryAttemptCount: 0, fixedRetryIntervalInMilliseconds: 0, maxWaitTimeInSeconds: 0 },
    },
  })
  const container: CosmosContainerHandle = client
    .database(connection.database)
    .container(connection.container)
  return createCosmosStore({ container, clock, dispose: () => client.dispose() })
}
