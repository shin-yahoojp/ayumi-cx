import {
  BatchWriteItemCommand,
  DynamoDBClient,
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb'
import type { AttributeValue, WriteRequest } from '@aws-sdk/client-dynamodb'
import { base64UrlEncode } from '@ayumi-cx/core'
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
import { createdData, effectiveData, planOverlay, rewriteData } from './overlay.js'
import type { Overlay } from './overlay.js'
import {
  DEFAULT_RETRY_POLICY,
  RetryableFailure,
  WRITE_HISTORY,
  createRetrier,
  realSleep,
  replayLanded,
  writeToken,
} from './retry.js'
import type { Retrier, RetryPolicy, Sleep } from './retry.js'

export const DYNAMODB_BATCH_SIZE = 25
export const DYNAMODB_OVERLAY_FIELDS = 20
const WRITE_ATTEMPTS = 12
const GENERATION_BYTES = 12
const LOWEST_KEY = ' '
const HISTORY_SLACK = 16

type Item = Record<string, AttributeValue>

const NAMES = {
  '#pk': 'pk',
  '#sk': 'sk',
  '#data': 'data',
  '#ver': 'version',
  '#gen': 'gen',
  '#n': 'n',
  '#exp': 'expiresAt',
  '#w': 'w',
} as const

const LIVE = '(attribute_not_exists(#exp) OR #exp > :now)'

const RETRYABLE_ERRORS: readonly string[] = [
  'ProvisionedThroughputExceededException',
  'ThrottlingException',
  'RequestLimitExceeded',
  'InternalServerError',
  'InternalFailure',
  'ServiceUnavailable',
  'TransactionConflictException',
  'TimeoutError',
  'RequestTimeout',
  'RequestTimeoutException',
]

const RETRYABLE_CODES: readonly string[] = ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED', 'EAI_AGAIN']

export interface DynamoStoreOptions {
  readonly client: DynamoDBClient
  readonly table: string
  readonly clock: Clock
  readonly random?: Random
  readonly sleep?: Sleep
  readonly retry?: RetryPolicy
  readonly ownsClient?: boolean
}

interface RawDocument {
  readonly json: string
  readonly overlay: Overlay | null
  readonly version: number
  readonly generation: string
  readonly history: string[]
  readonly expiresAt: number | undefined
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : ''
}

function errorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) return ''
  return typeof error.code === 'string' ? error.code : ''
}

function httpStatus(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('$metadata' in error)) return 0
  const metadata = error.$metadata
  if (typeof metadata !== 'object' || metadata === null || !('httpStatusCode' in metadata)) return 0
  return typeof metadata.httpStatusCode === 'number' ? metadata.httpStatusCode : 0
}

function isConditionFailure(error: unknown): boolean {
  return errorName(error) === 'ConditionalCheckFailedException'
}

function validationReason(error: unknown): 'data_too_large' | 'delta' | null {
  if (errorName(error) !== 'ValidationException' || !(error instanceof Error)) return null
  const message = error.message.toLowerCase()
  if (message.includes('item size') || message.includes('maximum allowed size')) return 'data_too_large'
  if (message.includes('overflow') || message.includes('underflow')) return 'delta'
  return null
}

export function classifyDynamoError(error: unknown): unknown {
  if (error instanceof StoreArgumentError || error instanceof ConditionFailedError) return error
  if (error instanceof TransientStoreError) return error
  if (isConditionFailure(error)) return error
  const reason = validationReason(error)
  if (reason !== null) return new StoreArgumentError(reason)
  if (RETRYABLE_ERRORS.includes(errorName(error)) || RETRYABLE_CODES.includes(errorCode(error))) {
    return new RetryableFailure({ cause: error })
  }
  if (httpStatus(error) >= 500) return new RetryableFailure({ cause: error })
  return new TransientStoreError({ cause: error })
}

function text(value: string): AttributeValue {
  return { S: value }
}

function number(value: number): AttributeValue {
  return { N: String(value) }
}

function readText(item: Item, name: string): string | null {
  const value = item[name]
  return value !== undefined && 'S' in value && typeof value.S === 'string' ? value.S : null
}

function readNumber(item: Item, name: string): number | null {
  const value = item[name]
  if (value === undefined || !('N' in value) || typeof value.N !== 'string') return null
  const parsed = Number(value.N)
  return Number.isFinite(parsed) ? parsed : null
}

function readOverlay(item: Item): Overlay | null {
  const value = item.n
  if (value === undefined || !('M' in value) || value.M === undefined) return null
  const overlay: Record<string, number> = Object.create(null) as Record<string, number>
  for (const [field, entry] of Object.entries(value.M)) {
    const parsed = 'N' in entry && typeof entry.N === 'string' ? Number(entry.N) : Number.NaN
    if (!Number.isFinite(parsed)) throw new TransientStoreError()
    overlay[field] = parsed
  }
  return overlay
}

function readHistory(item: Item): string[] {
  const value = item.w
  if (value === undefined) return []
  if (!('L' in value) || value.L === undefined) throw new TransientStoreError()
  return value.L.map((entry) => {
    if (!('S' in entry) || typeof entry.S !== 'string') throw new TransientStoreError()
    return entry.S
  })
}

function historyValue(history: readonly string[]): AttributeValue {
  return { L: history.map(text) }
}

function readRaw(item: Item): RawDocument {
  const json = readText(item, 'data')
  const version = readNumber(item, 'version')
  if (json === null || version === null) throw new TransientStoreError()
  return {
    json,
    overlay: readOverlay(item),
    version,
    generation: readText(item, 'gen') ?? '',
    history: readHistory(item),
    expiresAt: readNumber(item, 'expiresAt') ?? undefined,
  }
}

function toDocument<T>(pk: string, sk: string, raw: RawDocument): StoredDocument<T> {
  const document: StoredDocument<T> = {
    pk,
    sk,
    data: effectiveData(raw.json, raw.overlay) as T,
    version: raw.version,
  }
  if (raw.expiresAt !== undefined) document.expiresAt = raw.expiresAt
  return document
}

function keyOf(pk: string, sk: string): Item {
  return { pk: text(pk), sk: text(sk) }
}

function namesFor(expression: string, extra: Record<string, string> = {}): Record<string, string> {
  const names: Record<string, string> = { ...extra }
  for (const [placeholder, name] of Object.entries(NAMES)) {
    if (expression.includes(placeholder)) names[placeholder] = name
  }
  return names
}

function uniqueByKey<T extends DocumentKey>(entries: readonly T[]): T[] {
  const unique = new Map<string, T>()
  for (const entry of entries) unique.set(`${entry.pk}\n${entry.sk}`, entry)
  return [...unique.values()]
}

export class DynamoStore implements DocumentStore {
  readonly #client: DynamoDBClient
  readonly #table: string
  readonly #clock: Clock
  readonly #random: Random
  readonly #retrier: Retrier
  readonly #ownsClient: boolean
  #closed = false

  constructor(options: DynamoStoreOptions) {
    this.#client = options.client
    this.#table = options.table
    this.#clock = options.clock
    this.#random = options.random ?? systemRandom
    this.#retrier = createRetrier(
      options.retry ?? DEFAULT_RETRY_POLICY,
      this.#random,
      options.sleep ?? realSleep,
    )
    this.#ownsClient = options.ownsClient ?? false
  }

  #nowSeconds(): number {
    return Math.floor(this.#clock.now() / 1000)
  }

  #generation(): string {
    return base64UrlEncode(this.#random.bytes(GENERATION_BYTES))
  }

  #open(): void {
    if (this.#closed) throw new StoreArgumentError('closed')
  }

  async #call<T>(operation: () => Promise<T>): Promise<T> {
    return this.#retrier.run(operation, classifyDynamoError)
  }

  async #conditional(operation: () => Promise<unknown>): Promise<boolean> {
    try {
      await this.#call(operation)
      return true
    } catch (error) {
      if (isConditionFailure(error)) return false
      throw error
    }
  }

  // A retried conditional write whose first response was lost may have been applied already; the
  // replay then fails its condition. The write history of the item tells whether it landed (SEC-73, §11.1).
  async #conditionalOnce(
    pk: string,
    sk: string,
    operation: () => Promise<unknown>,
    write: { readonly token: string; readonly base: number },
  ): Promise<boolean> {
    let sent = 0
    const written = await this.#conditional(() => {
      sent += 1
      return operation()
    })
    if (written || sent < 2) return written
    return replayLanded(await this.#readRaw(pk, sk), write.token, write.base)
  }

  // The history is appended atomically and cut back to its last WRITE_HISTORY tokens only while it is
  // unchanged, so no token of the last WRITE_HISTORY writes is ever removed.
  async #trimHistory(pk: string, sk: string, attributes: Item | undefined): Promise<void> {
    if (attributes === undefined) return
    const history = readHistory(attributes)
    const version = readNumber(attributes, 'version')
    if (version === null || history.length <= WRITE_HISTORY + HISTORY_SLACK) return
    const removed = history.length - WRITE_HISTORY
    const paths = Array.from({ length: removed }, (_, index) => `#w[${String(index)}]`)
    const condition = '#ver = :v AND size(#w) = :len'
    const update = `REMOVE ${paths.join(', ')}`
    await this.#conditional(() =>
      this.#client.send(
        new UpdateItemCommand({
          TableName: this.#table,
          Key: keyOf(pk, sk),
          UpdateExpression: update,
          ConditionExpression: condition,
          ExpressionAttributeNames: namesFor(`${update} ${condition}`),
          ExpressionAttributeValues: { ':v': number(version), ':len': number(history.length) },
        }),
      ),
    )
  }

  async #readRaw(pk: string, sk: string): Promise<RawDocument | null> {
    const output = await this.#call(() =>
      this.#client.send(
        new GetItemCommand({ TableName: this.#table, Key: keyOf(pk, sk), ConsistentRead: true }),
      ),
    )
    if (output.Item === undefined) return null
    const raw = readRaw(output.Item)
    return isExpired(raw.expiresAt, this.#clock.now()) ? null : raw
  }

  #item(pk: string, sk: string, json: string, version: number, expiresAt: number | undefined): Item {
    const item: Item = {
      pk: text(pk),
      sk: text(sk),
      data: text(json),
      version: number(version),
      gen: text(this.#generation()),
    }
    if (expiresAt !== undefined) item.expiresAt = number(expiresAt)
    return item
  }

  async #putNew(
    pk: string,
    sk: string,
    content: { readonly json: string; readonly expiresAt: number | undefined },
    condition: string,
  ): Promise<boolean> {
    const token = writeToken(this.#random)
    const item = { ...this.#item(pk, sk, content.json, 1, content.expiresAt), w: historyValue([token]) }
    return this.#conditionalOnce(
      pk,
      sk,
      () =>
        this.#client.send(
          new PutItemCommand({
            TableName: this.#table,
            Item: item,
            ConditionExpression: condition,
            ExpressionAttributeNames: namesFor(condition),
            ExpressionAttributeValues: { ':now': number(this.#nowSeconds()) },
          }),
        ),
      { token, base: 0 },
    )
  }

  async #createIfAbsent(
    pk: string,
    sk: string,
    json: string,
    expiresAt: number | undefined,
  ): Promise<boolean> {
    return this.#putNew(pk, sk, { json, expiresAt }, 'attribute_not_exists(#pk) OR #exp <= :now')
  }

  async #replaceVersion(
    pk: string,
    sk: string,
    content: { readonly json: string; readonly expiresAt: number | undefined },
    expected: number,
  ): Promise<boolean> {
    const token = writeToken(this.#random)
    const values: Item = {
      ':data': text(content.json),
      ':next': number(expected + 1),
      ':v': number(expected),
      ':gen': text(this.#generation()),
      ':mine': historyValue([token]),
      ':empty': historyValue([]),
      ':now': number(this.#nowSeconds()),
    }
    let update =
      'SET #data = :data, #ver = :next, #gen = :gen, #w = list_append(if_not_exists(#w, :empty), :mine)'
    if (content.expiresAt === undefined) update += ' REMOVE #n, #exp'
    else {
      update += ', #exp = :exp REMOVE #n'
      values[':exp'] = number(content.expiresAt)
    }
    const condition = `#ver = :v AND ${LIVE}`
    let attributes: Item | undefined
    const written = await this.#conditionalOnce(
      pk,
      sk,
      async () => {
        const output = await this.#client.send(
          new UpdateItemCommand({
            TableName: this.#table,
            Key: keyOf(pk, sk),
            UpdateExpression: update,
            ConditionExpression: condition,
            ExpressionAttributeNames: namesFor(`${update} ${condition}`),
            ExpressionAttributeValues: values,
            ReturnValues: 'UPDATED_NEW',
          }),
        )
        attributes = output.Attributes
      },
      { token, base: expected },
    )
    if (written) await this.#trimHistory(pk, sk, attributes)
    return written
  }

  async get<T>(pk: string, sk: string): Promise<StoredDocument<T> | null> {
    this.#open()
    checkKey(pk, sk)
    const raw = await this.#readRaw(pk, sk)
    return raw === null ? null : toDocument<T>(pk, sk, raw)
  }

  async put<T>(doc: DocumentInput<T>, condition?: PutCondition): Promise<StoredDocument<T>> {
    this.#open()
    checkKey(doc.pk, doc.sk)
    const json = serializeData(doc.data)
    const expiresAt = checkExpiresAt(doc.expiresAt)
    const expected = normalizePutCondition(condition)
    const result = (version: number): StoredDocument<T> =>
      toDocument<T>(doc.pk, doc.sk, { json, overlay: null, version, generation: '', history: [], expiresAt })
    if (expected.kind === 'absent') {
      if (!(await this.#createIfAbsent(doc.pk, doc.sk, json, expiresAt))) throw new ConditionFailedError()
      return result(1)
    }
    if (expected.kind === 'version') {
      if (!(await this.#replaceVersion(doc.pk, doc.sk, { json, expiresAt }, expected.version)))
        throw new ConditionFailedError()
      return result(expected.version + 1)
    }
    return result(await this.#overwrite(doc.pk, doc.sk, json, expiresAt))
  }

  async #overwrite(pk: string, sk: string, json: string, expiresAt: number | undefined): Promise<number> {
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await this.#retrier.pause(attempt)
      const version = await this.#updateLive(pk, sk, json, expiresAt)
      if (version !== null) return version
      if (await this.#putNew(pk, sk, { json, expiresAt }, '#exp <= :now')) return 1
    }
    throw new TransientStoreError()
  }

  async #updateLive(
    pk: string,
    sk: string,
    json: string,
    expiresAt: number | undefined,
  ): Promise<number | null> {
    const values: Item = {
      ':data': text(json),
      ':zero': number(0),
      ':one': number(1),
      ':gen': text(this.#generation()),
      ':now': number(this.#nowSeconds()),
    }
    let update = 'SET #data = :data, #ver = if_not_exists(#ver, :zero) + :one, #gen = :gen'
    if (expiresAt === undefined) update += ' REMOVE #n, #exp'
    else {
      update += ', #exp = :exp REMOVE #n'
      values[':exp'] = number(expiresAt)
    }
    try {
      const output = await this.#call(() =>
        this.#client.send(
          new UpdateItemCommand({
            TableName: this.#table,
            Key: keyOf(pk, sk),
            UpdateExpression: update,
            ConditionExpression: LIVE,
            ExpressionAttributeNames: namesFor(`${update} ${LIVE}`),
            ExpressionAttributeValues: values,
            ReturnValues: 'UPDATED_NEW',
          }),
        ),
      )
      const version = output.Attributes === undefined ? null : readNumber(output.Attributes, 'version')
      if (version === null) throw new TransientStoreError()
      return version
    } catch (error) {
      if (isConditionFailure(error)) return null
      throw error
    }
  }

  async delete(pk: string, sk: string, condition?: DeleteCondition): Promise<void> {
    this.#open()
    checkKey(pk, sk)
    const expected = normalizeDeleteCondition(condition)
    if (expected === null) {
      await this.#call(() =>
        this.#client.send(new DeleteItemCommand({ TableName: this.#table, Key: keyOf(pk, sk) })),
      )
      return
    }
    const expression = `#ver = :v AND ${LIVE}`
    const deleted = await this.#conditional(() =>
      this.#client.send(
        new DeleteItemCommand({
          TableName: this.#table,
          Key: keyOf(pk, sk),
          ConditionExpression: expression,
          ExpressionAttributeNames: namesFor(expression),
          ExpressionAttributeValues: { ':v': number(expected), ':now': number(this.#nowSeconds()) },
        }),
      ),
    )
    if (!deleted) throw new ConditionFailedError()
  }

  async query<T>(pk: string, options?: QueryOptions): Promise<QueryResult<T>> {
    this.#open()
    checkPartition(pk)
    const query = normalizeQuery(options)
    const lower = query.reverse ? query.from : (query.after ?? query.from)
    const upper = query.reverse ? (query.after ?? query.to) : query.to
    const from = lower < LOWEST_KEY ? LOWEST_KEY : lower
    if (from > upper) return { items: [], cursor: null }
    const found = await this.#collect(pk, from, upper, query)
    const more = found.length > query.limit
    const items = found.slice(0, query.limit).map((entry) => toDocument<T>(pk, entry.sk, entry.raw))
    const last = items.at(-1)
    return { items, cursor: more && last !== undefined ? encodeCursor(last.sk) : null }
  }

  async #collect(
    pk: string,
    from: string,
    to: string,
    query: NormalizedQuery,
  ): Promise<{ sk: string; raw: RawDocument }[]> {
    const wanted = query.limit + 1
    const found: { sk: string; raw: RawDocument }[] = []
    const excluded = new Set([to, query.after])
    let startKey: Item | undefined
    do {
      const output = await this.#call(() =>
        this.#client.send(
          new QueryCommand({
            TableName: this.#table,
            KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :from AND :to',
            FilterExpression: LIVE,
            ExpressionAttributeNames: namesFor('#pk #sk #exp'),
            ExpressionAttributeValues: {
              ':pk': text(pk),
              ':from': text(from),
              ':to': text(to),
              ':now': number(this.#nowSeconds()),
            },
            ScanIndexForward: !query.reverse,
            ConsistentRead: true,
            Limit: wanted - found.length + 2,
            ExclusiveStartKey: startKey,
          }),
        ),
      )
      for (const item of output.Items ?? []) {
        const sk = readText(item, 'sk')
        if (sk === null || excluded.has(sk)) continue
        const raw = readRaw(item)
        if (isExpired(raw.expiresAt, this.#clock.now())) continue
        found.push({ sk, raw })
        if (found.length === wanted) return found
      }
      startKey = output.LastEvaluatedKey
    } while (startKey !== undefined)
    return found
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
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await this.#retrier.pause(attempt)
      if (await this.#incrementOnce(pk, sk, changes, expiresAt)) return
    }
    throw new TransientStoreError()
  }

  async #incrementOnce(
    pk: string,
    sk: string,
    changes: [string, number][],
    expiresAt: number | undefined,
  ): Promise<boolean> {
    const raw = await this.#readRaw(pk, sk)
    if (raw === null) return this.#createIfAbsent(pk, sk, createdData(changes), expiresAt)
    if (changes.length > DYNAMODB_OVERLAY_FIELDS || raw.generation === '')
      return this.#rewrite(pk, sk, raw, changes)
    return this.#applyOverlay(pk, sk, raw, changes)
  }

  async #rewrite(pk: string, sk: string, raw: RawDocument, changes: [string, number][]): Promise<boolean> {
    const json = rewriteData(raw.json, raw.overlay, changes)
    return this.#replaceVersion(pk, sk, { json, expiresAt: raw.expiresAt }, raw.version)
  }

  async #applyOverlay(
    pk: string,
    sk: string,
    raw: RawDocument,
    changes: [string, number][],
  ): Promise<boolean> {
    const steps = planOverlay(raw.json, raw.overlay, changes)
    const names: Record<string, string> = {}
    const token = writeToken(this.#random)
    const values: Item = {
      ':one': number(1),
      ':gen': text(raw.generation),
      ':tok': text(token),
      ':mine': historyValue([token]),
      ':empty': historyValue([]),
      ':ceiling': number(raw.version + WRITE_HISTORY),
      ':now': number(this.#nowSeconds()),
    }
    const record = '#w = list_append(if_not_exists(#w, :empty), :mine)'
    const unapplied = 'NOT contains(#w, :tok) AND #ver <= :ceiling'
    let update: string
    let condition: string
    if (raw.overlay === null) {
      values[':map'] = {
        M: Object.fromEntries(steps.map((step) => [step.field, number(step.base + step.delta)])),
      }
      update = `SET #n = :map, #ver = #ver + :one, ${record}`
      condition = `#gen = :gen AND attribute_not_exists(#n) AND ${unapplied} AND ${LIVE}`
    } else {
      const assignments = steps.map((step, index) => {
        names[`#f${String(index)}`] = step.field
        values[`:b${String(index)}`] = number(step.base)
        values[`:d${String(index)}`] = number(step.delta)
        return `#n.#f${String(index)} = if_not_exists(#n.#f${String(index)}, :b${String(index)}) + :d${String(index)}`
      })
      update = `SET ${assignments.join(', ')}, #ver = #ver + :one, ${record}`
      condition = `#gen = :gen AND attribute_exists(#n) AND ${unapplied} AND ${LIVE}`
    }
    let attributes: Item | undefined
    const written = await this.#conditionalOnce(
      pk,
      sk,
      async () => {
        const output = await this.#client.send(
          new UpdateItemCommand({
            TableName: this.#table,
            Key: keyOf(pk, sk),
            UpdateExpression: update,
            ConditionExpression: condition,
            ExpressionAttributeNames: namesFor(`${update} ${condition}`, names),
            ExpressionAttributeValues: values,
            ReturnValues: 'UPDATED_NEW',
          }),
        )
        attributes = output.Attributes
      },
      { token, base: raw.version },
    )
    if (written) await this.#trimHistory(pk, sk, attributes)
    return written
  }

  async batchPut(docs: DocumentInput<unknown>[]): Promise<void> {
    this.#open()
    checkBatch(docs)
    const requests = uniqueByKey(
      docs.map((doc) => {
        checkKey(doc.pk, doc.sk)
        const item = this.#item(doc.pk, doc.sk, serializeData(doc.data), 1, checkExpiresAt(doc.expiresAt))
        return { pk: doc.pk, sk: doc.sk, request: { PutRequest: { Item: item } } }
      }),
    ).map((entry) => entry.request)
    await this.#writeBatches(requests)
  }

  async batchDelete(keys: DocumentKey[]): Promise<void> {
    this.#open()
    checkBatch(keys)
    for (const key of keys) checkKey(key.pk, key.sk)
    const requests = uniqueByKey(keys).map((key) => ({ DeleteRequest: { Key: keyOf(key.pk, key.sk) } }))
    await this.#writeBatches(requests)
  }

  async #writeBatches(requests: WriteRequest[]): Promise<void> {
    for (let start = 0; start < requests.length; start += DYNAMODB_BATCH_SIZE) {
      await this.#writeChunk(requests.slice(start, start + DYNAMODB_BATCH_SIZE))
    }
  }

  async #writeChunk(chunk: WriteRequest[]): Promise<void> {
    let pending = chunk
    for (let attempt = 0; attempt < DEFAULT_RETRY_POLICY.attempts * 2; attempt += 1) {
      if (attempt > 0) await this.#retrier.pause(Math.min(attempt, 6))
      const current = pending
      const output = await this.#call(() =>
        this.#client.send(new BatchWriteItemCommand({ RequestItems: { [this.#table]: current } })),
      )
      pending = output.UnprocessedItems?.[this.#table] ?? []
      if (pending.length === 0) return
    }
    throw new TransientStoreError()
  }

  close(): Promise<void> {
    if (!this.#closed && this.#ownsClient) this.#client.destroy()
    this.#closed = true
    return Promise.resolve()
  }
}

export function createDynamoStore(options: DynamoStoreOptions): DocumentStore {
  return new DynamoStore(options)
}

export interface DynamoConnection {
  readonly table: string
  readonly region: string | null
}

export function openDynamoStore(connection: DynamoConnection, clock: Clock): DocumentStore {
  const region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? connection.region ?? undefined
  const client = new DynamoDBClient({ region, maxAttempts: 1 })
  return createDynamoStore({ client, table: connection.table, clock, ownsClient: true })
}
