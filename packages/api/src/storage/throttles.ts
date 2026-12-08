import type { Clock } from '../kernel/ports/clock.js'
import type { DocumentStore } from '../kernel/ports/document-store.js'
import { ignoreConflict, keyedHashHex } from './documents.js'
import { expiry, keys } from './keys.js'

export const THROTTLE_FIELD = 'count'
export const MAX_THROTTLE_SUBJECT_UNITS = 1024

export interface ThrottlesRepository {
  hit(kind: string, subject: string, windowMs: number): Promise<void>
  release(kind: string, subject: string, windowMs: number): Promise<void>
  count(kind: string, subject: string): Promise<number>
  clear(kind: string, subject: string): Promise<void>
  once(kind: string, subject: string, windowMs: number): Promise<boolean>
}

export interface ThrottlesDependencies {
  readonly store: DocumentStore
  readonly clock: Clock
  readonly throttleKey: CryptoKey
}

export function createThrottlesRepository(deps: ThrottlesDependencies): ThrottlesRepository {
  const { store, clock } = deps

  async function keyOf(kind: string, subject: string): Promise<{ pk: string; sk: string }> {
    if (subject.length === 0 || subject.length > MAX_THROTTLE_SUBJECT_UNITS) {
      throw new TypeError('the throttle subject must be 1 to 1024 characters')
    }
    return keys.throttle(kind, await keyedHashHex(deps.throttleKey, `${kind}\n${subject}`))
  }

  return {
    async hit(kind, subject, windowMs): Promise<void> {
      const key = await keyOf(kind, subject)
      const expiresAt = expiry.throttle(clock.now(), windowMs)
      await store.increment(key.pk, key.sk, { [THROTTLE_FIELD]: 1 }, { expiresAt })
    },

    async release(kind, subject, windowMs): Promise<void> {
      const key = await keyOf(kind, subject)
      const expiresAt = expiry.throttle(clock.now(), windowMs)
      await store.increment(key.pk, key.sk, { [THROTTLE_FIELD]: -1 }, { expiresAt })
    },

    async count(kind, subject): Promise<number> {
      const key = await keyOf(kind, subject)
      const doc = await store.get<Record<string, unknown>>(key.pk, key.sk)
      const value = doc?.data[THROTTLE_FIELD]
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
    },

    async clear(kind, subject): Promise<void> {
      const key = await keyOf(kind, subject)
      await store.delete(key.pk, key.sk)
    },

    async once(kind, subject, windowMs): Promise<boolean> {
      const key = await keyOf(kind, subject)
      const now = clock.now()
      return ignoreConflict(() =>
        store.put(
          { ...key, data: { at: now }, expiresAt: expiry.throttle(now, windowMs) },
          { ifAbsent: true },
        ),
      )
    },
  }
}
