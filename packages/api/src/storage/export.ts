import {
  MAX_EXPORT_LOCATION_UNITS,
  MAX_EXPORT_MISSED_RANGES,
  exportProblemSchema,
  exportRows,
  exportSubjectKey,
  formatTimestamp,
  hexEncode,
  parseTimestamp,
  ringKey,
  splitExportRows,
} from '@ayumi-cx/core'
import type { ExportRange, ExportStatus, StoredEvent } from '@ayumi-cx/core'
import { z } from 'zod'
import type { Clock } from '../kernel/ports/clock.js'
import type { DocumentInput, DocumentStore } from '../kernel/ports/document-store.js'
import type { Random } from '../kernel/ports/random.js'
import { StoredDataError } from './documents.js'
import { StorageKeyError, expiry, keys } from './keys.js'
import type { RetentionConfig } from './keys.js'

export const EXPORT_PHASES = ['events', 'erasures'] as const
export const MAX_EXPORT_FILE_NUMBER = 9999
export const MAX_ERASURE_SUBJECTS = 2
const ERASURE_NONCE_BYTES = 8
const LEASE_OWNER_PATTERN = /^[0-9a-f]{32}$/
const SUBJECT_KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/

const epochSchema = z.int().min(0).max(Number.MAX_SAFE_INTEGER)
const rangeSchema = z.strictObject({ from: epochSchema, to: epochSchema })

export const exportStateSchema = z.strictObject({
  lease: z.strictObject({ owner: z.string().regex(LEASE_OWNER_PATTERN), until: epochSchema }).nullable(),
  position: z
    .strictObject({
      hour: epochSchema,
      phase: z.enum(EXPORT_PHASES),
      cursor: z.string().min(1).max(1024).nullable(),
      file: z.int().min(0).max(MAX_EXPORT_FILE_NUMBER),
    })
    .nullable(),
  startedAt: epochSchema.nullable(),
  exportedThrough: epochSchema.nullable(),
  lastRunAt: epochSchema.nullable(),
  lastRunRows: epochSchema.nullable(),
  missed: z.array(rangeSchema).max(MAX_EXPORT_MISSED_RANGES),
  missedErasures: z.array(rangeSchema).max(MAX_EXPORT_MISSED_RANGES),
  problem: exportProblemSchema.nullable(),
  location: z.string().min(1).max(MAX_EXPORT_LOCATION_UNITS).nullable(),
})
export type ExportState = z.infer<typeof exportStateSchema>
export type ExportPhase = (typeof EXPORT_PHASES)[number]

export const erasureEntrySchema = z.strictObject({
  erasedAt: z.string().refine((text) => parseTimestamp(text) !== null),
  subjectKeys: z.array(z.string().regex(SUBJECT_KEY_PATTERN)).min(1).max(MAX_ERASURE_SUBJECTS),
})
export type ErasureEntry = z.infer<typeof erasureEntrySchema>

export const EMPTY_EXPORT_STATE: ExportState = Object.freeze({
  lease: null,
  position: null,
  startedAt: null,
  exportedThrough: null,
  lastRunAt: null,
  lastRunRows: null,
  missed: [],
  missedErasures: [],
  problem: null,
  location: null,
})

export function parseExportState(data: unknown): ExportState {
  const parsed = exportStateSchema.safeParse(data)
  if (!parsed.success) throw new StoredDataError('export state')
  return parsed.data
}

export interface ExportRepository {
  readonly enabled: boolean
  bufferDocuments(partition: string, events: readonly StoredEvent[]): Promise<DocumentInput<unknown>[]>
  recordErasure(profileIds: readonly string[]): Promise<void>
  status(): Promise<ExportStatus>
}

export interface ExportDependencies {
  readonly store: DocumentStore
  readonly clock: Clock
  readonly random: Random
  readonly key: CryptoKey
  readonly retention: RetentionConfig
  readonly retentionDays: number | null
}

function rangesOf(ranges: readonly { from: number; to: number }[]): ExportRange[] {
  return ranges.map((range) => ({ from: formatTimestamp(range.from), to: formatTimestamp(range.to) }))
}

function statusOf(state: ExportState | null, retentionDays: number | null): ExportStatus {
  const status: ExportStatus = {
    configured: retentionDays !== null,
    missed: rangesOf(state?.missed ?? []),
    missedErasures: rangesOf(state?.missedErasures ?? []),
  }
  if (retentionDays !== null) status.retentionDays = retentionDays
  if (state === null) return status
  if (state.location !== null) status.location = state.location
  if (state.startedAt !== null) status.startedAt = formatTimestamp(state.startedAt)
  if (state.exportedThrough !== null) status.exportedThrough = formatTimestamp(state.exportedThrough)
  if (state.lastRunAt !== null) status.lastRunAt = formatTimestamp(state.lastRunAt)
  if (state.lastRunRows !== null) status.lastRunRows = state.lastRunRows
  if (state.problem !== null) status.problem = state.problem
  return status
}

export function createExportRepository(deps: ExportDependencies): ExportRepository {
  const { store, clock, random, key, retention, retentionDays } = deps
  const enabled = retentionDays !== null

  return {
    enabled,

    async bufferDocuments(partition, events): Promise<DocumentInput<unknown>[]> {
      const first = events[0]
      if (!enabled || first === undefined) return []
      const rows = await exportRows(key, partition, events)
      const head = rows[0]
      if (head === undefined) return []
      const receivedAt = parseTimestamp(head.received_at)
      if (receivedAt === null) throw new StorageKeyError('export time')
      const ring = await ringKey(first.id)
      return splitExportRows(rows).map((part, index) => ({
        ...keys.exportBuffer(receivedAt, head.subject_key, ring, index),
        data: { rows: part },
        expiresAt: expiry.exportBuffer(receivedAt),
      }))
    },

    async recordErasure(profileIds): Promise<void> {
      if (profileIds.length === 0) return
      if (profileIds.length > MAX_ERASURE_SUBJECTS)
        throw new TypeError('an erasure entry holds at most two subjects')
      const subjectKeys = await Promise.all(profileIds.map((profileId) => exportSubjectKey(key, profileId)))
      const now = clock.now()
      const nonce = hexEncode(random.bytes(ERASURE_NONCE_BYTES))
      await store.put({
        ...keys.exportErasure(now, nonce),
        data: { erasedAt: formatTimestamp(now), subjectKeys },
        expiresAt: expiry.exportErasure(now, retention),
      })
    },

    async status(): Promise<ExportStatus> {
      const stateKey = keys.exportState()
      const doc = await store.get<unknown>(stateKey.pk, stateKey.sk)
      return statusOf(doc === null ? null : parseExportState(doc.data), retentionDays)
    },
  }
}
