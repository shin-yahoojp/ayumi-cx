import { hexEncode, hmacSha256 } from '@ayumi-cx/core'
import type { z } from 'zod'
import { ConditionFailedError, MAX_QUERY_LIMIT, TransientStoreError } from '../kernel/ports/document-store.js'
import type { DocumentStore, QueryResult, StoredDocument } from '../kernel/ports/document-store.js'
import type { KeyRange } from './keys.js'

export interface Versioned<T> {
  readonly value: T
  readonly version: number
  readonly expiresAt?: number
}

export class StoredDataError extends Error {
  override readonly name = 'StoredDataError'

  constructor(readonly record: string) {
    super(`a stored ${record} document does not have the expected form`)
  }
}

export type StorageLimit =
  | 'campaigns'
  | 'campaign_record'
  | 'segments'
  | 'operators'
  | 'api_keys'
  | 'event_names'
  | 'audit_sequence'
  | 'images'

export class StorageLimitError extends Error {
  override readonly name = 'StorageLimitError'

  constructor(readonly limit: StorageLimit) {
    super(`the storage limit for ${limit} is reached`)
  }
}

export const CONFLICT_ATTEMPTS = 5
export const MAX_SCAN_PAGES = 200

export function decode<T>(schema: z.ZodType<T>, record: string, doc: StoredDocument<unknown>): Versioned<T> {
  const parsed = schema.safeParse(doc.data)
  if (!parsed.success) throw new StoredDataError(record)
  return doc.expiresAt === undefined
    ? { value: parsed.data, version: doc.version }
    : { value: parsed.data, version: doc.version, expiresAt: doc.expiresAt }
}

export async function readDocument<T>(
  store: DocumentStore,
  key: { pk: string; sk: string },
  schema: z.ZodType<T>,
  record: string,
): Promise<Versioned<T> | null> {
  const doc = await store.get<unknown>(key.pk, key.sk)
  return doc === null ? null : decode(schema, record, doc)
}

export async function queryAll(
  store: DocumentStore,
  range: KeyRange,
  options: { reverse?: boolean; maxPages?: number } = {},
): Promise<StoredDocument<unknown>[]> {
  const items: StoredDocument<unknown>[] = []
  const maxPages = options.maxPages ?? MAX_SCAN_PAGES
  let cursor: string | null = null
  for (let page = 0; page < maxPages; page += 1) {
    const result: QueryResult<unknown> = await store.query<unknown>(range.pk, {
      ...(range.skFrom === undefined ? {} : { skFrom: range.skFrom }),
      ...(range.skTo === undefined ? {} : { skTo: range.skTo }),
      ...(options.reverse === true ? { reverse: true } : {}),
      ...(cursor === null ? {} : { cursor }),
      limit: MAX_QUERY_LIMIT,
    })
    items.push(...result.items)
    if (result.cursor === null) return items
    cursor = result.cursor
  }
  throw new TransientStoreError()
}

export function isConflict(error: unknown): error is ConditionFailedError {
  return error instanceof ConditionFailedError
}

export async function ignoreConflict(work: () => Promise<unknown>): Promise<boolean> {
  try {
    await work()
    return true
  } catch (error) {
    if (isConflict(error)) return false
    throw error
  }
}

export async function retryOnConflict<R>(work: (attempt: number) => Promise<R>): Promise<R> {
  for (let attempt = 1; attempt < CONFLICT_ATTEMPTS; attempt += 1) {
    try {
      return await work(attempt)
    } catch (error) {
      if (!isConflict(error)) throw error
    }
  }
  try {
    return await work(CONFLICT_ATTEMPTS)
  } catch (error) {
    if (isConflict(error)) throw new TransientStoreError({ cause: error })
    throw error
  }
}

export async function keyedHashHex(key: CryptoKey, text: string): Promise<string> {
  return hexEncode(await hmacSha256(key, text))
}

export function nullMap<V>(): Record<string, V> {
  return Object.create(null) as Record<string, V>
}
