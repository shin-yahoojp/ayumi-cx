import { MAX_ACTIVE_API_KEYS, SHA256_HEX_PATTERN, apiKeySchema, parseTimestamp } from '@ayumi-cx/core'
import type { ApiKey } from '@ayumi-cx/core'
import { z } from 'zod'
import type { Clock } from '../kernel/ports/clock.js'
import type { DocumentStore, StoredDocument } from '../kernel/ports/document-store.js'
import { StorageLimitError, StoredDataError, ignoreConflict, queryAll } from './documents.js'
import type { Versioned } from './documents.js'
import { keys } from './keys.js'

const apiKeyRecordSchema = z.strictObject({
  key: apiKeySchema,
  secretHash: z.string().regex(SHA256_HEX_PATTERN),
})

export type ApiKeyRecord = z.infer<typeof apiKeyRecordSchema>

export interface ApiKeysRepository {
  get(id: string): Promise<Versioned<ApiKeyRecord> | null>
  list(): Promise<ApiKey[]>
  create(key: ApiKey, secretHash: string): Promise<void>
  revoke(id: string, revokedAt: string): Promise<boolean>
  markUsed(id: string, day: string, ifVersion: number): Promise<boolean>
}

const KEY_PREFIX = 'key_'

function ulidOf(id: string): string {
  return id.startsWith(KEY_PREFIX) ? id.slice(KEY_PREFIX.length) : ''
}

function toRecord(doc: StoredDocument<unknown>): Versioned<ApiKeyRecord> {
  const parsed = apiKeyRecordSchema.safeParse(doc.data)
  if (!parsed.success || ulidOf(parsed.data.key.id) !== doc.sk) throw new StoredDataError('API key')
  return { value: parsed.data, version: doc.version }
}

export function isUsableApiKey(key: ApiKey, nowMs: number): boolean {
  const expiresAt = parseTimestamp(key.expiresAt)
  return key.revokedAt === undefined && expiresAt !== null && expiresAt > nowMs
}

export function createApiKeysRepository(deps: { store: DocumentStore; clock: Clock }): ApiKeysRepository {
  const { store, clock } = deps

  async function get(id: string): Promise<Versioned<ApiKeyRecord> | null> {
    const key = keys.apiKey(ulidOf(id))
    const doc = await store.get<unknown>(key.pk, key.sk)
    return doc === null ? null : toRecord(doc)
  }

  async function records(): Promise<Versioned<ApiKeyRecord>[]> {
    return (await queryAll(store, keys.apiKeys())).map(toRecord)
  }

  async function rewrite(
    id: string,
    edit: (key: ApiKey) => ApiKey | null,
    ifVersion?: number,
  ): Promise<boolean> {
    const current = await get(id)
    if (current === null || (ifVersion !== undefined && current.version !== ifVersion)) return false
    const next = edit(current.value.key)
    if (next === null) return false
    const data: ApiKeyRecord = { key: apiKeySchema.parse(next), secretHash: current.value.secretHash }
    return ignoreConflict(() =>
      store.put({ ...keys.apiKey(ulidOf(id)), data }, { ifVersion: current.version }),
    )
  }

  return {
    get,

    async list(): Promise<ApiKey[]> {
      return (await records()).map((record) => record.value.key)
    },

    async create(key, secretHash): Promise<void> {
      const data = apiKeyRecordSchema.parse({ key, secretHash })
      const usable = (await records()).filter((record) => isUsableApiKey(record.value.key, clock.now()))
      if (usable.length >= MAX_ACTIVE_API_KEYS) throw new StorageLimitError('api_keys')
      await store.put({ ...keys.apiKey(ulidOf(key.id)), data }, { ifAbsent: true })
    },

    revoke(id, revokedAt): Promise<boolean> {
      return rewrite(id, (key) => (key.revokedAt === undefined ? { ...key, revokedAt } : null))
    },

    markUsed(id, day, ifVersion): Promise<boolean> {
      return rewrite(id, (key) => (key.lastUsedDay === day ? null : { ...key, lastUsedDay: day }), ifVersion)
    },
  }
}
