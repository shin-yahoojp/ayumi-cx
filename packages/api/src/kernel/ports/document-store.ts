import { base64UrlDecode, base64UrlEncode, utf8Decode, utf8Encode } from '@ayumi-cx/core'

export interface StoredDocument<T> {
  pk: string
  sk: string
  data: T
  version: number
  expiresAt?: number
}

export interface DocumentInput<T> {
  pk: string
  sk: string
  data: T
  expiresAt?: number
}

export interface DocumentKey {
  pk: string
  sk: string
}

export type PutCondition = { ifAbsent: true } | { ifVersion: number }
export interface DeleteCondition {
  ifVersion: number
}

export interface QueryOptions {
  skFrom?: string
  skTo?: string
  reverse?: boolean
  limit?: number
  cursor?: string
}

export interface QueryResult<T> {
  items: StoredDocument<T>[]
  cursor: string | null
}

export interface IncrementOptions {
  expiresAt?: number
}

export interface DocumentStore {
  get<T>(pk: string, sk: string): Promise<StoredDocument<T> | null>
  put<T>(doc: DocumentInput<T>, condition?: PutCondition): Promise<StoredDocument<T>>
  delete(pk: string, sk: string, condition?: DeleteCondition): Promise<void>
  query<T>(pk: string, options?: QueryOptions): Promise<QueryResult<T>>
  increment(pk: string, sk: string, deltas: Record<string, number>, options?: IncrementOptions): Promise<void>
  batchPut(docs: DocumentInput<unknown>[]): Promise<void>
  batchDelete(keys: DocumentKey[]): Promise<void>
  close(): Promise<void>
}

export class ConditionFailedError extends Error {
  override readonly name = 'ConditionFailedError'

  constructor() {
    super('the write condition was not met')
  }
}

export class TransientStoreError extends Error {
  override readonly name: string = 'TransientStoreError'

  constructor(options?: { cause?: unknown }) {
    super('the store is temporarily unavailable', options)
  }
}

export type StoreArgumentReason =
  | 'key'
  | 'data'
  | 'data_too_large'
  | 'expires_at'
  | 'condition'
  | 'range'
  | 'limit'
  | 'cursor'
  | 'field_name'
  | 'delta'
  | 'field_not_numeric'
  | 'batch'
  | 'closed'

export class StoreArgumentError extends Error {
  override readonly name: string = 'StoreArgumentError'

  constructor(readonly reason: StoreArgumentReason) {
    super(`the store was called with an invalid argument (${reason})`)
  }
}

export class InvalidCursorError extends StoreArgumentError {
  override readonly name: string = 'InvalidCursorError'

  constructor() {
    super('cursor')
  }
}

export const MAX_KEY_BYTES = 512
export const MAX_DATA_BYTES = 358_400
export const DEFAULT_QUERY_LIMIT = 100
export const MAX_QUERY_LIMIT = 1000
export const MAX_FIELD_NAME_UNITS = 80
export const MAX_INCREMENT_FIELDS = 1000
export const MAX_BATCH_ITEMS = 10_000
export const KEY_LOWER_BOUND = ''
export const KEY_UPPER_BOUND = '\u007f'

const CURSOR_PREFIX = 'c1.'
const FORBIDDEN_FIELDS: readonly string[] = ['__proto__', 'prototype', 'constructor']

function isPrintableAscii(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index)
    if (unit < 0x20 || unit > 0x7e) return false
  }
  return true
}

export function isStoreKey(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length >= 1 && value.length <= MAX_KEY_BYTES && isPrintableAscii(value)
  )
}

export function checkKey(pk: unknown, sk: unknown): void {
  if (!isStoreKey(pk) || !isStoreKey(sk)) throw new StoreArgumentError('key')
}

export function checkPartition(pk: unknown): void {
  if (!isStoreKey(pk)) throw new StoreArgumentError('key')
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function serializeData(data: unknown): string {
  if (!isPlainObject(data)) throw new StoreArgumentError('data')
  let json: string
  try {
    json = JSON.stringify(data)
  } catch {
    throw new StoreArgumentError('data')
  }
  if (json.length > MAX_DATA_BYTES || utf8Encode(json).length > MAX_DATA_BYTES) {
    throw new StoreArgumentError('data_too_large')
  }
  return json
}

export function parseData(json: string): Record<string, unknown> {
  return JSON.parse(json) as Record<string, unknown>
}

export function checkExpiresAt(expiresAt: unknown): number | undefined {
  if (expiresAt === undefined) return undefined
  if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt < 0) {
    throw new StoreArgumentError('expires_at')
  }
  return expiresAt
}

export function isExpired(expiresAt: number | null | undefined, nowMs: number): boolean {
  return typeof expiresAt === 'number' && expiresAt * 1000 <= nowMs
}

function isVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

export type NormalizedPutCondition =
  { kind: 'none' } | { kind: 'absent' } | { kind: 'version'; version: number }

export function normalizePutCondition(condition: PutCondition | undefined): NormalizedPutCondition {
  if (condition === undefined) return { kind: 'none' }
  if ('ifAbsent' in condition) {
    const flag: unknown = condition.ifAbsent
    if (flag !== true) throw new StoreArgumentError('condition')
    return { kind: 'absent' }
  }
  if (!isVersion(condition.ifVersion)) throw new StoreArgumentError('condition')
  return { kind: 'version', version: condition.ifVersion }
}

export function normalizeDeleteCondition(condition: DeleteCondition | undefined): number | null {
  if (condition === undefined) return null
  if (!isVersion(condition.ifVersion)) throw new StoreArgumentError('condition')
  return condition.ifVersion
}

export function encodeCursor(sk: string): string {
  return CURSOR_PREFIX + base64UrlEncode(utf8Encode(sk))
}

export function decodeCursor(cursor: unknown): string {
  if (typeof cursor !== 'string' || !cursor.startsWith(CURSOR_PREFIX) || cursor.length > 1024) {
    throw new InvalidCursorError()
  }
  const bytes = base64UrlDecode(cursor.slice(CURSOR_PREFIX.length))
  const sk = bytes === null ? null : utf8Decode(bytes)
  if (!isStoreKey(sk)) throw new InvalidCursorError()
  return sk
}

export interface NormalizedQuery {
  from: string
  to: string
  reverse: boolean
  limit: number
  after: string | null
}

function boundOr(value: unknown, fallback: string): string {
  if (value === undefined) return fallback
  if (!isStoreKey(value)) throw new StoreArgumentError('range')
  return value
}

export function normalizeQuery(options: QueryOptions | undefined): NormalizedQuery {
  const limit = options?.limit ?? DEFAULT_QUERY_LIMIT
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_QUERY_LIMIT) throw new StoreArgumentError('limit')
  const reverse = options?.reverse ?? false
  if (typeof reverse !== 'boolean') throw new StoreArgumentError('range')
  return {
    from: boundOr(options?.skFrom, KEY_LOWER_BOUND),
    to: boundOr(options?.skTo, KEY_UPPER_BOUND),
    reverse,
    limit,
    after: options?.cursor === undefined ? null : decodeCursor(options.cursor),
  }
}

export function isFieldName(name: string): boolean {
  if (name.length < 1 || name.length > MAX_FIELD_NAME_UNITS || FORBIDDEN_FIELDS.includes(name)) return false
  for (let index = 0; index < name.length; index += 1) {
    const unit = name.charCodeAt(index)
    const allowed =
      (unit >= 0x30 && unit <= 0x39) ||
      (unit >= 0x41 && unit <= 0x5a) ||
      (unit >= 0x61 && unit <= 0x7a) ||
      unit === 0x5f ||
      unit === 0x2e ||
      unit === 0x3a ||
      unit === 0x2d
    if (!allowed) return false
  }
  return true
}

export function normalizeDeltas(deltas: unknown): [string, number][] {
  if (!isPlainObject(deltas)) throw new StoreArgumentError('delta')
  const names = Object.keys(deltas)
  if (names.length < 1 || names.length > MAX_INCREMENT_FIELDS) throw new StoreArgumentError('delta')
  return names.map((name) => {
    if (!isFieldName(name)) throw new StoreArgumentError('field_name')
    const delta = deltas[name]
    if (typeof delta !== 'number' || !Number.isFinite(delta)) throw new StoreArgumentError('delta')
    return [name, delta]
  })
}

export function applyDeltas(data: Record<string, unknown>, deltas: readonly [string, number][]): void {
  for (const [name, delta] of deltas) {
    const current: unknown = Object.hasOwn(data, name) ? data[name] : 0
    if (typeof current !== 'number') throw new StoreArgumentError('field_not_numeric')
    const next = current + delta
    if (!Number.isFinite(next)) throw new StoreArgumentError('delta')
    data[name] = next
  }
}

export function checkBatch(items: unknown): void {
  if (!Array.isArray(items) || items.length > MAX_BATCH_ITEMS) throw new StoreArgumentError('batch')
}
