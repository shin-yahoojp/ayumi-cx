import { once } from 'node:events'
import { constants, createGzip } from 'node:zlib'
import {
  DAY_MS,
  MAX_EXPORT_MISSED_RANGES,
  MAX_PUBLIC_EVENTS,
  exportFileLine,
  exportRowSchema,
  hexEncode,
  parseTimestamp,
} from '@ayumi-cx/core'
import { z } from 'zod'
import type { Clock } from '../../kernel/ports/clock.js'
import { ConditionFailedError, encodeCursor } from '../../kernel/ports/document-store.js'
import type { DocumentStore, QueryResult, StoredDocument } from '../../kernel/ports/document-store.js'
import type { Logger } from '../../kernel/ports/logger.js'
import type { ObjectStore } from '../../kernel/ports/object-store.js'
import type { Random } from '../../kernel/ports/random.js'
import { StoredDataError } from '../../storage/documents.js'
import {
  EMPTY_EXPORT_STATE,
  MAX_EXPORT_FILE_NUMBER,
  erasureEntrySchema,
  parseExportState,
} from '../../storage/export.js'
import type { ErasureEntry, ExportPhase, ExportState } from '../../storage/export.js'
import { EXPORT_BUFFER_TTL_MS, EXPORT_ERASURE_MIN_TTL_MS, keys } from '../../storage/keys.js'

const HOUR_MS = 60 * 60 * 1000
const MEBIBYTE = 1_048_576

// SEC-88: the bounds of one run and of one file.
export const EXPORT_LIMITS = Object.freeze({
  settleMs: 10 * 60 * 1000,
  expiryMarginMs: 10 * 60 * 1000,
  pageSize: 25,
  erasurePageSize: 1000,
  fileRows: 50_000,
  fileUncompressedBytes: 64 * MEBIBYTE,
  fileCompressedBytes: 3.5 * MEBIBYTE,
  flushBytes: MEBIBYTE,
  readWindowMs: 220_000,
  runFiles: 40,
  leaseMs: 330_000,
  erasedKeys: 100_000,
})

const FILE_METADATA = Object.freeze({
  contentType: 'application/gzip',
  cacheControl: 'no-store',
  contentDisposition: 'attachment',
})

const bufferSchema = z.strictObject({ rows: z.array(exportRowSchema).min(1).max(MAX_PUBLIC_EVENTS) })

export type ExportOutcome = 'busy' | 'done' | 'lease_lost' | 'erasure_backlog'

export interface ExportRunSummary {
  readonly outcome: ExportOutcome
  readonly files: number
  readonly rows: number
}

export interface ExportWorkerDependencies {
  readonly store: DocumentStore
  readonly objects: ObjectStore
  readonly clock: Clock
  readonly random: Random
  readonly logger: Logger
  readonly sleep: (ms: number) => Promise<unknown>
  readonly readBytesPerSecond: number
  readonly eventRetentionDays: number
  readonly location: string
}

export interface ExportWorker {
  run(): Promise<ExportRunSummary>
}

interface Position {
  readonly hour: number
  readonly phase: ExportPhase
  readonly cursor: string | null
  readonly file: number
}

interface Run {
  readonly started: number
  version: number
  state: ExportState
  saved: ExportState
  files: number
  rows: number
  readBytes: number
  erasures: { readonly from: number; readonly erased: ReadonlyMap<string, number> } | null
  outcome: ExportOutcome
}

interface Item {
  readonly sk: string
  readonly lines: readonly string[]
}

interface Page {
  readonly items: readonly Item[]
  readonly cursor: string | null
}

type PhaseResult = { readonly done: true } | { readonly done: false; readonly position: Position }

class LeaseLostError extends Error {
  override readonly name = 'LeaseLostError'
}

class GzipFile {
  readonly #gzip = createGzip()
  readonly #chunks: Buffer[] = []
  readonly #ended: Promise<unknown[]>
  #compressed = 0
  #pending = 0
  rows = 0
  uncompressed = 0

  constructor() {
    this.#gzip.on('data', (chunk: Buffer) => {
      this.#chunks.push(chunk)
      this.#compressed += chunk.length
    })
    this.#ended = once(this.#gzip, 'end')
    this.#ended.catch(() => undefined)
  }

  #flush(): Promise<void> {
    this.#pending = 0
    return new Promise((resolve) => {
      this.#gzip.flush(constants.Z_SYNC_FLUSH, () => {
        resolve()
      })
    })
  }

  // The compressed size of new input is bounded by its own size plus a little, so the check never undercounts.
  async fits(rows: number, bytes: number): Promise<boolean> {
    if (this.rows + rows > EXPORT_LIMITS.fileRows) return false
    if (this.uncompressed + bytes > EXPORT_LIMITS.fileUncompressedBytes) return false
    const growth = Math.ceil(bytes * 1.01) + 1024
    if (this.#compressed + this.#pending + growth <= EXPORT_LIMITS.fileCompressedBytes) return true
    if (this.#pending > 0) await this.#flush()
    return this.#compressed + growth <= EXPORT_LIMITS.fileCompressedBytes
  }

  async add(lines: readonly string[], bytes: number): Promise<void> {
    this.#gzip.write(Buffer.from(lines.join(''), 'utf8'))
    this.rows += lines.length
    this.uncompressed += bytes
    this.#pending += bytes
    if (this.#pending >= EXPORT_LIMITS.flushBytes) await this.#flush()
  }

  async finish(): Promise<Uint8Array> {
    this.#gzip.end()
    await this.#ended
    return new Uint8Array(Buffer.concat(this.#chunks))
  }
}

function hourStart(ms: number): number {
  return ms - (ms % HOUR_MS)
}

function pad(value: number, digits: number): string {
  return String(value).padStart(digits, '0')
}

export function exportFileKey(phase: ExportPhase, hour: number, file: number): string {
  const date = new Date(hour)
  const day = `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1, 2)}-${pad(date.getUTCDate(), 2)}`
  return `v1/${phase}/dt=${day}/${pad(date.getUTCHours(), 2)}-${pad(file, 4)}.ndjson.gz`
}

export function firstExportHour(now: number): number {
  return hourStart(now - HOUR_MS - EXPORT_BUFFER_TTL_MS + EXPORT_LIMITS.expiryMarginMs) + HOUR_MS
}

function withRange(
  ranges: readonly { from: number; to: number }[],
  hour: number,
): { from: number; to: number }[] {
  const last = ranges.at(-1)
  const next = { from: hour, to: hour + HOUR_MS }
  if (last !== undefined && last.to >= next.from && last.from <= next.from) {
    return [...ranges.slice(0, -1), { from: last.from, to: Math.max(last.to, next.to) }]
  }
  return [...ranges, next].slice(-MAX_EXPORT_MISSED_RANGES)
}

// An erasure entry that cannot be read could name anyone, so the run fails rather than export without it.
function parseErasureEntry(data: unknown): ErasureEntry {
  const parsed = erasureEntrySchema.safeParse(data)
  if (!parsed.success) throw new StoredDataError('export erasure entry')
  return parsed.data
}

function byteLength(lines: readonly string[]): number {
  let bytes = 0
  for (const line of lines) bytes += Buffer.byteLength(line, 'utf8')
  return bytes
}

export function createExportWorker(deps: ExportWorkerDependencies): ExportWorker {
  const { store, objects, clock, logger } = deps
  const stateKey = keys.exportState()
  const erasureLifetimeMs = Math.max(deps.eventRetentionDays * DAY_MS, EXPORT_ERASURE_MIN_TTL_MS)

  async function takeLease(now: number): Promise<{ version: number; state: ExportState } | null> {
    const doc = await store.get<unknown>(stateKey.pk, stateKey.sk)
    const current = doc === null ? EMPTY_EXPORT_STATE : parseExportState(doc.data)
    if (current.lease !== null && current.lease.until > now) return null
    const owner = hexEncode(deps.random.bytes(16))
    const state: ExportState = {
      ...current,
      lease: { owner, until: now + EXPORT_LIMITS.leaseMs },
      startedAt: current.startedAt ?? now,
      location: deps.location,
    }
    try {
      const written = await store.put(
        { ...stateKey, data: state },
        doc === null ? { ifAbsent: true } : { ifVersion: doc.version },
      )
      return { version: written.version, state }
    } catch (error) {
      if (error instanceof ConditionFailedError) return null
      throw error
    }
  }

  async function save(run: Run): Promise<void> {
    try {
      const written = await store.put({ ...stateKey, data: run.state }, { ifVersion: run.version })
      run.version = written.version
      run.saved = run.state
    } catch (error) {
      if (error instanceof ConditionFailedError) throw new LeaseLostError()
      throw error
    }
  }

  // Releasing after a failure must not record anything the failed run has not already recorded.
  async function releaseAfterFailure(run: Run): Promise<void> {
    await store
      .put({ ...stateKey, data: { ...run.saved, lease: null } }, { ifVersion: run.version })
      .catch(() => undefined)
  }

  function readTimeLeft(run: Run): boolean {
    return clock.now() - run.started < EXPORT_LIMITS.readWindowMs
  }

  // SEC-88: the bytes read since the start never run ahead of the configured rate, and no read starts after the window.
  function readDue(run: Run): number {
    return run.started + (run.readBytes * 1000) / deps.readBytesPerSecond
  }

  function mayRead(run: Run): boolean {
    return readDue(run) - run.started < EXPORT_LIMITS.readWindowMs && readTimeLeft(run)
  }

  async function pace(run: Run): Promise<boolean> {
    if (!mayRead(run)) return false
    const due = readDue(run)
    const wait = Math.ceil(due - clock.now())
    if (wait > 0) await deps.sleep(wait)
    return readTimeLeft(run)
  }

  async function query(
    run: Run,
    pk: string,
    options: Parameters<DocumentStore['query']>[1],
  ): Promise<QueryResult<unknown> | null> {
    if (!(await pace(run))) return null
    const result = await store.query<unknown>(pk, options)
    for (const item of result.items) run.readBytes += Buffer.byteLength(JSON.stringify(item.data), 'utf8')
    return result
  }

  async function collectErasures(
    run: Run,
    hour: number,
  ): Promise<Map<string, number> | 'backlog' | 'timeout'> {
    const erased = new Map<string, number>()
    const range = keys.exportErasures(hour)
    let cursor: string | undefined
    do {
      const page = await query(run, range.pk, {
        ...(range.skFrom === undefined ? {} : { skFrom: range.skFrom }),
        limit: EXPORT_LIMITS.erasurePageSize,
        ...(cursor === undefined ? {} : { cursor }),
      })
      if (page === null) return 'timeout'
      for (const item of page.items) {
        const entry = parseErasureEntry(item.data)
        const erasedAt = parseTimestamp(entry.erasedAt) ?? Number.MAX_SAFE_INTEGER
        for (const subject of entry.subjectKeys) {
          erased.set(subject, Math.max(erased.get(subject) ?? 0, erasedAt))
        }
        if (erased.size > EXPORT_LIMITS.erasedKeys) return 'backlog'
      }
      cursor = page.cursor ?? undefined
    } while (cursor !== undefined)
    return erased
  }

  // Entries that apply to a later hour have an erasedAt at or after its start, so they are in the collection of an earlier hour.
  async function erasuresFor(
    run: Run,
    hour: number,
  ): Promise<ReadonlyMap<string, number> | 'backlog' | 'timeout'> {
    if (run.erasures !== null && run.erasures.from <= hour) return run.erasures.erased
    const erased = await collectErasures(run, hour)
    if (typeof erased !== 'string') run.erasures = { from: hour, erased }
    return erased
  }

  function eventLines(item: StoredDocument<unknown>, erased: ReadonlyMap<string, number>): Item | null {
    const parsed = bufferSchema.safeParse(item.data)
    if (!parsed.success) return null
    const lines: string[] = []
    for (const row of parsed.data.rows) {
      const erasedAt = erased.get(row.subject_key)
      const receivedAt = parseTimestamp(row.received_at) ?? 0
      if (erasedAt !== undefined && erasedAt >= receivedAt) continue
      lines.push(exportFileLine(row))
    }
    return { sk: item.sk, lines }
  }

  function erasureLines(item: StoredDocument<unknown>): Item {
    const entry = parseErasureEntry(item.data)
    const lines = entry.subjectKeys.map(
      (subject) => `${JSON.stringify({ erased_at: entry.erasedAt, subject_key: subject })}\n`,
    )
    return { sk: item.sk, lines }
  }

  async function storeFile(run: Run, position: Position, file: GzipFile, lastSk: string): Promise<Position> {
    if (position.file > MAX_EXPORT_FILE_NUMBER) throw new RangeError('an hour has too many export files')
    const bytes = await file.finish()
    await objects.put(exportFileKey(position.phase, position.hour, position.file), bytes, FILE_METADATA)
    run.files += 1
    run.rows += file.rows
    const next: Position = { ...position, cursor: encodeCursor(lastSk), file: position.file + 1 }
    run.state = { ...run.state, position: next }
    await save(run)
    return next
  }

  async function writePhase(
    run: Run,
    start: Position,
    readPage: (cursor: string | null) => Promise<Page | null>,
  ): Promise<PhaseResult> {
    let position = start
    let cursor = start.cursor
    let file: GzipFile | null = null
    let lastSk: string | null = null
    for (;;) {
      const page = await readPage(cursor)
      if (page === null) break
      for (const item of page.items) {
        const bytes = byteLength(item.lines)
        if (file !== null && lastSk !== null && !(await file.fits(item.lines.length, bytes))) {
          position = await storeFile(run, position, file, lastSk)
          file = null
          if (run.files >= EXPORT_LIMITS.runFiles) return { done: false, position }
        }
        if (item.lines.length > 0) {
          file ??= new GzipFile()
          await file.add(item.lines, bytes)
        }
        lastSk = item.sk
      }
      cursor = page.cursor
      if (cursor === null) {
        if (file !== null && lastSk !== null) await storeFile(run, position, file, lastSk)
        return { done: true }
      }
    }
    if (file !== null && lastSk !== null)
      return { done: false, position: await storeFile(run, position, file, lastSk) }
    return {
      done: false,
      position: lastSk === null ? position : { ...position, cursor: encodeCursor(lastSk) },
    }
  }

  async function eventsPhase(run: Run, position: Position): Promise<PhaseResult | 'backlog'> {
    const expiresAt = position.hour + HOUR_MS + EXPORT_BUFFER_TTL_MS
    if (clock.now() + EXPORT_LIMITS.expiryMarginMs >= expiresAt) {
      run.state = { ...run.state, missed: withRange(run.state.missed, position.hour) }
      return { done: true }
    }
    const pk = keys.exportHour(position.hour).pk
    const options = (cursor: string | null) => ({
      limit: EXPORT_LIMITS.pageSize,
      ...(cursor === null ? {} : { cursor }),
    })
    const fresh = run.readBytes === 0
    const probe = await query(run, pk, { ...options(position.cursor), limit: 1 })
    if (probe === null) return { done: false, position }
    if (probe.items.length === 0) return { done: true }
    // No row leaves without every erasure entry of the hour; entries that leave a whole run no room to read the hour count as a backlog.
    const erased = await erasuresFor(run, position.hour)
    if (erased === 'backlog') return 'backlog'
    if (erased === 'timeout' || !mayRead(run)) return fresh ? 'backlog' : { done: false, position }
    return writePhase(run, position, async (cursor) => {
      const page = await query(run, pk, options(cursor))
      if (page === null) return null
      const items = page.items.map((item) => eventLines(item, erased))
      const unreadable = items.filter((item) => item === null).length
      if (unreadable > 0) {
        logger.error('export_documents_unreadable', { kind: 'buffer', count: unreadable })
        throw new StoredDataError('export buffer')
      }
      return { items: items.filter((item) => item !== null), cursor: page.cursor }
    })
  }

  async function erasuresPhase(run: Run, position: Position): Promise<PhaseResult> {
    const atStart = position.cursor === null && position.file === 0
    if (atStart && position.hour + erasureLifetimeMs - EXPORT_LIMITS.expiryMarginMs < clock.now()) {
      run.state = { ...run.state, missedErasures: withRange(run.state.missedErasures, position.hour) }
    }
    const range = keys.exportErasures(position.hour, position.hour + HOUR_MS)
    return writePhase(run, position, async (cursor) => {
      const page = await query(run, range.pk, {
        ...(range.skFrom === undefined ? {} : { skFrom: range.skFrom }),
        ...(range.skTo === undefined ? {} : { skTo: range.skTo }),
        limit: EXPORT_LIMITS.pageSize,
        ...(cursor === null ? {} : { cursor }),
      })
      if (page === null) return null
      return { items: page.items.map((item) => erasureLines(item)), cursor: page.cursor }
    })
  }

  function nextPosition(position: Position): Position {
    if (position.phase === 'events') return { ...position, phase: 'erasures', cursor: null, file: 0 }
    return { hour: position.hour + HOUR_MS, phase: 'events', cursor: null, file: 0 }
  }

  async function exportHours(run: Run): Promise<void> {
    let position: Position = run.state.position ?? {
      hour: firstExportHour(run.started),
      phase: 'events',
      cursor: null,
      file: 0,
    }
    while (
      position.hour + HOUR_MS + EXPORT_LIMITS.settleMs <= clock.now() &&
      readTimeLeft(run) &&
      run.files < EXPORT_LIMITS.runFiles
    ) {
      const result =
        position.phase === 'events' ? await eventsPhase(run, position) : await erasuresPhase(run, position)
      if (result === 'backlog') {
        run.outcome = 'erasure_backlog'
        run.state = { ...run.state, problem: 'erasure_backlog' }
        break
      }
      if (position.phase === 'events' && run.state.problem !== null) {
        run.state = { ...run.state, problem: null }
      }
      if (!result.done) {
        position = result.position
        break
      }
      if (position.phase === 'erasures')
        run.state = { ...run.state, exportedThrough: position.hour + HOUR_MS }
      position = nextPosition(position)
    }
    run.state = { ...run.state, position }
  }

  return {
    async run(): Promise<ExportRunSummary> {
      const started = clock.now()
      const lease = await takeLease(started)
      if (lease === null) return { outcome: 'busy', files: 0, rows: 0 }
      const run: Run = {
        started,
        ...lease,
        saved: lease.state,
        files: 0,
        rows: 0,
        readBytes: 0,
        erasures: null,
        outcome: 'done',
      }
      try {
        await exportHours(run)
        run.state = { ...run.state, lease: null, lastRunAt: clock.now(), lastRunRows: run.rows }
        await save(run)
      } catch (error) {
        if (!(error instanceof LeaseLostError)) {
          await releaseAfterFailure(run)
          throw error
        }
        run.outcome = 'lease_lost'
      }
      logger.info('export_run_done', { outcome: run.outcome, files: run.files, rows: run.rows })
      return { outcome: run.outcome, files: run.files, rows: run.rows }
    },
  }
}
