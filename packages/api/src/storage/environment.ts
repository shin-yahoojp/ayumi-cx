import { SHA256_HEX_PATTERN, constantTimeEqual } from '@ayumi-cx/core'
import { z } from 'zod'
import type { DocumentStore } from '../kernel/ports/document-store.js'
import { StoredDataError, ignoreConflict, keyedHashHex } from './documents.js'
import type { Versioned } from './documents.js'
import { keys } from './keys.js'

export const MAX_RECOVERY_RECORDS = 100

const hashSchema = z.string().regex(SHA256_HEX_PATTERN)
const markerSchema = z.strictObject({
  timezone: z.string().min(1).max(64),
  check: hashSchema,
  bootstrapped: z.boolean(),
  recoveryApplied: z.array(hashSchema).max(MAX_RECOVERY_RECORDS),
})

export type EnvironmentMarker = z.infer<typeof markerSchema>
export type EnvironmentVerdict = 'match' | 'timezone_mismatch' | 'key_mismatch'

export interface EnvironmentRepository {
  read(): Promise<Versioned<EnvironmentMarker> | null>
  establish(): Promise<Versioned<EnvironmentMarker>>
  verify(): Promise<EnvironmentVerdict>
  recoveryFingerprint(email: string, passwordHash: string): Promise<string>
  hasRecovery(marker: EnvironmentMarker, fingerprint: string): boolean
  update(marker: EnvironmentMarker, ifVersion: number): Promise<Versioned<EnvironmentMarker>>
}

export interface EnvironmentDependencies {
  readonly store: DocumentStore
  readonly metaKey: CryptoKey
  readonly environment: string
  readonly timezone: string
}

export function createEnvironmentRepository(deps: EnvironmentDependencies): EnvironmentRepository {
  const { store } = deps

  function checkValue(): Promise<string> {
    return keyedHashHex(deps.metaKey, `ayumi:environment:v1\n${deps.environment}`)
  }

  async function read(): Promise<Versioned<EnvironmentMarker> | null> {
    const key = keys.environmentMarker()
    const doc = await store.get<unknown>(key.pk, key.sk)
    if (doc === null) return null
    const parsed = markerSchema.safeParse(doc.data)
    if (!parsed.success) throw new StoredDataError('environment marker')
    return { value: parsed.data, version: doc.version }
  }

  async function establish(): Promise<Versioned<EnvironmentMarker>> {
    const existing = await read()
    if (existing !== null) return existing
    const marker: EnvironmentMarker = {
      timezone: deps.timezone,
      check: await checkValue(),
      bootstrapped: false,
      recoveryApplied: [],
    }
    const created = await ignoreConflict(() =>
      store.put({ ...keys.environmentMarker(), data: markerSchema.parse(marker) }, { ifAbsent: true }),
    )
    if (created) return { value: marker, version: 1 }
    const raced = await read()
    if (raced === null) throw new StoredDataError('environment marker')
    return raced
  }

  return {
    read,
    establish,

    async verify(): Promise<EnvironmentVerdict> {
      const marker = await establish()
      if (!constantTimeEqual(marker.value.check, await checkValue())) return 'key_mismatch'
      return marker.value.timezone === deps.timezone ? 'match' : 'timezone_mismatch'
    },

    recoveryFingerprint(email, passwordHash): Promise<string> {
      return keyedHashHex(deps.metaKey, `ayumi:recovery:v1\n${email.toLowerCase()}\n${passwordHash}`)
    },

    hasRecovery(marker, fingerprint): boolean {
      let found = false
      for (const applied of marker.recoveryApplied) if (constantTimeEqual(applied, fingerprint)) found = true
      return found
    },

    async update(marker, ifVersion): Promise<Versioned<EnvironmentMarker>> {
      const data = markerSchema.parse(marker)
      const saved = await store.put({ ...keys.environmentMarker(), data }, { ifVersion })
      return { value: data, version: saved.version }
    },
  }
}
