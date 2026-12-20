import { randomBytes } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { formatTimestamp } from '@ayumi-cx/core'
import type { ExportStatus, ProfileEraseResponse, ProfileLookupResponse } from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryObjectStore } from '../../src/drivers/object-memory.js'
import { ConditionFailedError } from '../../src/kernel/ports/document-store.js'
import type { DocumentStore } from '../../src/kernel/ports/document-store.js'
import { createLogger } from '../../src/kernel/ports/logger.js'
import type { ObjectMetadata, ObjectStore } from '../../src/kernel/ports/object-store.js'
import { createExportWorker, exportFileKey } from '../../src/modules/export/worker.js'
import type { ExportRunSummary } from '../../src/modules/export/worker.js'
import { keys } from '../../src/storage/keys.js'
import { addOperator } from '../support/campaigns.js'
import type { TestOperator } from '../support/campaigns.js'
import { createVisitor } from '../support/ingestion.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication } from '../support/index.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const H0 = Date.UTC(2026, 11, 1, 0)
const LOCATION = 's3://ayumi-export-test'

interface Written {
  readonly key: string
  readonly bytes: Uint8Array
  readonly metadata: ObjectMetadata
}

interface Harness {
  readonly objects: ObjectStore
  readonly written: Written[]
  readonly logs: string[]
  readonly sleeps: number[]
  run(options?: { readBytesPerSecond?: number; eventRetentionDays?: number }): Promise<ExportRunSummary>
}

let test: TestApplication

afterEach(async () => {
  await test.close()
})

function harness(
  onPut: (key: string) => Promise<void> = () => Promise.resolve(),
  store: DocumentStore = test.store,
): Harness {
  const memory = createMemoryObjectStore()
  const written: Written[] = []
  const logs: string[] = []
  const sleeps: number[] = []
  const objects: ObjectStore = {
    async put(key, bytes, metadata) {
      await memory.put(key, bytes, metadata)
      written.push({ key, bytes, metadata })
      await onPut(key)
    },
    get: (key) => memory.get(key),
    delete: (key) => memory.delete(key),
    close: () => memory.close(),
  }
  return {
    objects,
    written,
    logs,
    sleeps,
    run(options = {}) {
      const worker = createExportWorker({
        store,
        objects,
        clock: test.clock,
        random: test.random,
        logger: createLogger({
          level: 'debug',
          clock: test.clock,
          sink: { write: (line) => logs.push(line) },
        }),
        sleep: (ms) => {
          sleeps.push(ms)
          test.clock.advance(ms)
          return Promise.resolve()
        },
        readBytesPerSecond: options.readBytesPerSecond ?? 409_600,
        eventRetentionDays: options.eventRetentionDays ?? 180,
        location: LOCATION,
      })
      return worker.run()
    },
  }
}

function lines(written: Written): Record<string, unknown>[] {
  const text = gunzipSync(written.bytes).toString('utf8')
  expect(text.endsWith('\n')).toBe(true)
  return text
    .slice(0, -1)
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

function filesOf(h: Harness, phase: 'events' | 'erasures'): Written[] {
  return h.written.filter((file) => file.key.startsWith(`v1/${phase}/`))
}

async function bufferedRows(hour: number): Promise<Record<string, unknown>[]> {
  const page = await test.store.query<{ rows: Record<string, unknown>[] }>(keys.exportHour(hour).pk, {
    limit: 1000,
  })
  return page.items.flatMap((item) => item.data.rows)
}

interface StateData {
  readonly lease: { owner: string; until: number } | null
  readonly position: unknown
  readonly exportedThrough: number | null
}

async function exportState(): Promise<StateData | undefined> {
  return (await test.store.get<StateData>('EXPORT_STATE', 'STATE'))?.data
}

function rowOf(subject: string, receivedAt: number) {
  return { ...syntheticRow(0, receivedAt, {}), subject_key: subject }
}

async function putRows(rows: readonly ReturnType<typeof rowOf>[]): Promise<void> {
  await test.store.batchPut(
    rows.map((row, index) => ({
      ...keys.exportBuffer(
        Date.parse(row.received_at),
        row.subject_key,
        `ring${String(index).padStart(8, '0')}`,
        0,
      ),
      data: { rows: [row] },
    })),
  )
}

async function putErasure(subject: string, erasedAt: number, nonce: number): Promise<void> {
  await test.store.put({
    ...keys.exportErasure(erasedAt, nonce.toString(16).padStart(16, '0')),
    data: { erasedAt: formatTimestamp(erasedAt), subjectKeys: [subject] },
  })
}

function logRecords(h: Harness, event: string): Record<string, unknown>[] {
  return h.logs
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((record) => record.event === event)
}

async function status(operator: TestOperator): Promise<ExportStatus> {
  const response = await operator.http.get('/v1/admin/export/status')
  expect(response.status).toBe(200)
  return (await response.json()) as ExportStatus
}

async function eraseVisitor(visitorId: string): Promise<void> {
  const operator = await addOperator(test, 'admin')
  const lookup = await operator.http.post('/v1/admin/profiles/lookup', { subject: { visitorId } })
  const { handle } = (await lookup.json()) as ProfileLookupResponse
  const response = await operator.http.post('/v1/admin/profiles/erase', { handle })
  expect(((await response.json()) as ProfileEraseResponse).done).toBe(true)
}

function syntheticRow(index: number, receivedAt: number, properties: Record<string, string>) {
  const key = randomBytes(16).toString('base64url')
  return {
    event_key: key,
    type: 'custom',
    name: 'bulk',
    occurred_at: formatTimestamp(receivedAt),
    received_at: formatTimestamp(receivedAt),
    subject_key: randomBytes(16).toString('base64url'),
    subject_kind: 'anonymous',
    platform: 'web',
    source: 'client',
    properties: { index: String(index), ...properties },
  }
}

async function putSyntheticBuffer(
  receivedAt: number,
  documents: number,
  rowsPerDocument: number,
  filler = 0,
) {
  const inputs = []
  for (let d = 0; d < documents; d += 1) {
    const rows = []
    for (let r = 0; r < rowsPerDocument; r += 1) {
      const properties: Record<string, string> = {}
      for (let p = 0; p < filler; p += 1) properties[`f${String(p)}`] = randomBytes(768).toString('base64')
      rows.push(syntheticRow(d * rowsPerDocument + r, receivedAt, properties))
    }
    const subject = rows[0]?.subject_key ?? ''
    inputs.push({
      ...keys.exportBuffer(receivedAt, subject, `ring${String(d).padStart(8, '0')}`, 0),
      data: { rows },
    })
  }
  for (let start = 0; start < inputs.length; start += 1000) {
    await test.store.batchPut(inputs.slice(start, start + 1000))
  }
}

describe('the export worker (11.7)', () => {
  it('writes the rows of an hour that ended 10 minutes ago, with the metadata of 11.7, and records the status', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 5 * MINUTE })
    const admin = await addOperator(test, 'admin')
    const first = createVisitor(test)
    const second = createVisitor(test, { address: '198.51.100.7' })
    await first.send([first.sessionStart(), first.custom('browse', { plan: 'tea "green"' })])
    await second.send([second.screenView('Home')])
    const expected = await bufferedRows(H0)
    expect(expected).toHaveLength(3)
    const h = harness()

    test.clock.set(H0 + HOUR + 10 * MINUTE - 1)
    expect(await h.run()).toEqual({ outcome: 'done', files: 0, rows: 0 })
    expect(h.written).toEqual([])

    test.clock.set(H0 + HOUR + 10 * MINUTE)
    expect(await h.run()).toEqual({ outcome: 'done', files: 1, rows: 3 })
    expect(h.written.map((file) => file.key)).toEqual(['v1/events/dt=2026-12-01/00-0000.ndjson.gz'])
    expect(h.written[0]?.metadata).toEqual({
      contentType: 'application/gzip',
      cacheControl: 'no-store',
      contentDisposition: 'attachment',
    })
    const exported = lines(h.written[0] as Written)
    const withText = expected.map(({ properties, ...rest }) =>
      properties === undefined ? rest : { ...rest, properties_json: JSON.stringify(properties) },
    )
    expect(new Set(exported.map((row) => JSON.stringify(row)))).toEqual(
      new Set(withText.map((row) => JSON.stringify(row))),
    )
    const tea = exported.find((row) => row.name === 'browse')
    expect(JSON.parse(String(tea?.properties_json))).toEqual({ plan: 'tea "green"' })

    expect(await status(admin)).toEqual({
      configured: true,
      retentionDays: 30,
      location: LOCATION,
      startedAt: formatTimestamp(H0 + HOUR + 10 * MINUTE - 1),
      exportedThrough: formatTimestamp(H0 + HOUR),
      lastRunAt: expect.stringMatching(/^2026-12-01T01:10:00\.\d{3}Z$/u),
      lastRunRows: 3,
      missed: [],
      missedErasures: [],
    })
    const log = h.logs.join('\n')
    for (const row of exported) expect(log).not.toContain(String(row.subject_key))
    expect(log).not.toContain(first.visitorId)
    expect(log).not.toContain(LOCATION)

    test.clock.advance(HOUR)
    expect(await h.run()).toEqual({ outcome: 'done', files: 0, rows: 0 })
    expect(h.written).toHaveLength(1)
  })

  it('leaves out the rows received before an erasure and writes the erasure rows', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 5 * MINUTE })
    const erased = createVisitor(test)
    const kept = createVisitor(test, { address: '198.51.100.8' })
    await erased.send([erased.custom('before')])
    await kept.send([kept.custom('kept')])
    test.clock.set(H0 + 20 * MINUTE)
    await eraseVisitor(erased.visitorId)
    test.clock.set(H0 + 30 * MINUTE)
    await erased.send([erased.custom('after')])
    const h = harness()
    test.clock.set(H0 + 2 * HOUR)
    expect((await h.run()).outcome).toBe('done')
    const events = filesOf(h, 'events').flatMap(lines)
    expect(events.map((row) => row.name).sort()).toEqual(['after', 'kept'])
    const erasedKey = events.find((row) => row.name === 'after')?.subject_key
    const erasures = filesOf(h, 'erasures')
    expect(erasures.map((file) => file.key)).toEqual(['v1/erasures/dt=2026-12-01/00-0000.ndjson.gz'])
    expect(lines(erasures[0] as Written)).toEqual([
      { erased_at: formatTimestamp(H0 + 20 * MINUTE), subject_key: erasedKey },
    ])
  })

  it('leaves out the rows of a person erased while export was off, once it is on again', async () => {
    const on = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 5 * MINUTE })
    test = on
    const erased = createVisitor(test)
    await erased.send([erased.custom('before')])
    const off = await createTestApplication({ store: on.store, clock: on.clock })
    test = off
    test.clock.set(H0 + 20 * MINUTE)
    await eraseVisitor(erased.visitorId)
    test = on
    const h = harness()
    test.clock.set(H0 + 2 * HOUR)
    expect(await h.run()).toEqual({ outcome: 'done', files: 1, rows: 1 })
    expect(filesOf(h, 'events')).toEqual([])
    const erasures = filesOf(h, 'erasures')
    expect(erasures.map((file) => file.key)).toEqual(['v1/erasures/dt=2026-12-01/00-0000.ndjson.gz'])
    expect(lines(erasures[0] as Written)).toEqual([
      { erased_at: formatTimestamp(H0 + 20 * MINUTE), subject_key: expect.any(String) },
    ])
  })

  it('does nothing while another run holds the lease, and takes over a lease that has ended', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 5 * MINUTE })
    const visitor = createVisitor(test)
    await visitor.send([visitor.custom('leased')])
    test.clock.set(H0 + 2 * HOUR)
    await test.store.put(
      {
        ...keys.exportState(),
        data: {
          lease: { owner: 'a'.repeat(32), until: test.clock.now() + 1 },
          position: null,
          startedAt: null,
          exportedThrough: null,
          lastRunAt: null,
          lastRunRows: null,
          missed: [],
          missedErasures: [],
          problem: null,
          location: null,
        },
      },
      { ifAbsent: true },
    )
    const h = harness()
    expect(await h.run()).toEqual({ outcome: 'busy', files: 0, rows: 0 })
    test.clock.advance(1)
    expect(await h.run()).toEqual({ outcome: 'done', files: 1, rows: 1 })
  })

  it('stops without writing more when another run took the lease after a file', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 5 * MINUTE })
    const visitor = createVisitor(test)
    await visitor.send([visitor.custom('first_hour')])
    test.clock.set(H0 + HOUR + 5 * MINUTE)
    await visitor.send([visitor.custom('second_hour')])
    test.clock.set(H0 + 3 * HOUR)
    const h = harness(async () => {
      const state = keys.exportState()
      const current = await test.store.get<Record<string, unknown>>(state.pk, state.sk)
      await test.store.put({
        ...state,
        data: { ...current?.data, lease: { owner: 'b'.repeat(32), until: test.clock.now() + 330_000 } },
      })
    })
    expect(await h.run()).toEqual({ outcome: 'lease_lost', files: 1, rows: 1 })
    expect(h.written).toHaveLength(1)
  })

  it('records an hour whose buffer has 10 minutes or less left as missed', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 5 * MINUTE })
    const admin = await addOperator(test, 'admin')
    const visitor = createVisitor(test)
    await visitor.send([visitor.custom('too_late')])
    await test.store.put({
      ...keys.exportState(),
      data: {
        lease: null,
        position: { hour: H0, phase: 'events', cursor: null, file: 0 },
        startedAt: null,
        exportedThrough: H0,
        lastRunAt: null,
        lastRunRows: null,
        missed: [],
        missedErasures: [],
        problem: null,
        location: null,
      },
    })
    test.clock.set(H0 + HOUR + 72 * HOUR - 10 * MINUTE)
    const h = harness()
    expect((await h.run()).outcome).toBe('done')
    expect(filesOf(h, 'events')).toEqual([])
    const after = await status(admin)
    expect(after.missed).toEqual([{ from: formatTimestamp(H0), to: formatTimestamp(H0 + HOUR) }])
    expect(after.missedErasures).toEqual([])
  })

  it('records the erasures of an hour as missed once their entries may have expired', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 })
    const admin = await addOperator(test, 'admin')
    await test.store.put({
      ...keys.exportState(),
      data: {
        lease: null,
        position: { hour: H0, phase: 'erasures', cursor: null, file: 0 },
        startedAt: null,
        exportedThrough: null,
        lastRunAt: null,
        lastRunRows: null,
        missed: [],
        missedErasures: [],
        problem: null,
        location: null,
      },
    })
    test.clock.set(H0 + 4 * DAY - 10 * MINUTE + 1)
    const h = harness()
    expect((await h.run({ eventRetentionDays: 1 })).outcome).toBe('done')
    const after = await status(admin)
    expect(after.missedErasures).toEqual([{ from: formatTimestamp(H0), to: formatTimestamp(H0 + HOUR) }])
    expect(after.missed).toEqual([{ from: formatTimestamp(H0 + HOUR), to: formatTimestamp(H0 + 24 * HOUR) }])
  })

  it('paces its reads, stops reading after 220 seconds and continues in the next run without losing or repeating a row', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 2 * HOUR })
    await putSyntheticBuffer(H0 + 5 * MINUTE, 200, 25)
    const h = harness()
    const runs: ExportRunSummary[] = []
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const started = test.clock.now()
      runs.push(await h.run({ readBytesPerSecond: 4096 }))
      expect(test.clock.now() - started).toBeLessThan(330_000)
      test.clock.advance(HOUR)
      const state = await test.store.get<{ exportedThrough: number | null }>('EXPORT_STATE', 'STATE')
      if (state?.data.exportedThrough === H0 + HOUR) break
    }
    expect(runs.length).toBeGreaterThan(1)
    expect(h.sleeps.length).toBeGreaterThan(0)
    const keysWritten = filesOf(h, 'events')
      .flatMap(lines)
      .map((row) => row.event_key)
    expect(keysWritten).toHaveLength(5000)
    expect(new Set(keysWritten).size).toBe(5000)
    expect(filesOf(h, 'events').map((file) => file.key)).toEqual(
      filesOf(h, 'events').map((_, index) => exportFileKey('events', H0, index)),
    )
  })

  it('keeps every run within the lease at the lowest rate, one large page at a time', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 2 * HOUR })
    await putSyntheticBuffer(H0 + 5 * MINUTE, 60, 8, 31)
    const h = harness()
    let runs = 0
    for (; runs < 10; runs += 1) {
      const started = test.clock.now()
      expect((await h.run({ readBytesPerSecond: 4096 })).outcome).toBe('done')
      expect(test.clock.now() - started).toBeLessThan(220_000)
      test.clock.advance(HOUR)
      const state = await test.store.get<{ exportedThrough: number | null }>('EXPORT_STATE', 'STATE')
      if (state?.data.exportedThrough === H0 + HOUR) break
    }
    expect(runs).toBeGreaterThanOrEqual(2)
    const rows = filesOf(h, 'events').flatMap(lines)
    expect(new Set(rows.map((row) => row.event_key)).size).toBe(480)
    expect(rows).toHaveLength(480)
  }, 60_000)

  it('counts erasure entries that do not fit in the read window as a backlog', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 5 * MINUTE })
    const visitor = createVisitor(test)
    await visitor.send([visitor.custom('held_back')])
    const entries = []
    for (let index = 0; index < 12_000; index += 1) {
      entries.push({
        ...keys.exportErasure(H0 + 6 * MINUTE, index.toString(16).padStart(16, '0')),
        data: {
          erasedAt: formatTimestamp(H0 + 6 * MINUTE),
          subjectKeys: [randomBytes(16).toString('base64url'), randomBytes(16).toString('base64url')],
        },
      })
    }
    await test.store.batchPut(entries.slice(0, 6000))
    await test.store.batchPut(entries.slice(6000))
    test.clock.set(H0 + 2 * HOUR)
    const h = harness()
    expect(await h.run({ readBytesPerSecond: 4096 })).toEqual({
      outcome: 'erasure_backlog',
      files: 0,
      rows: 0,
    })
    expect(h.written).toEqual([])
    expect((await test.store.get<{ problem: string | null }>('EXPORT_STATE', 'STATE'))?.data.problem).toBe(
      'erasure_backlog',
    )

    expect((await h.run({ readBytesPerSecond: 100_000_000 })).outcome).toBe('done')
    expect(
      filesOf(h, 'events')
        .flatMap(lines)
        .map((row) => row.name),
    ).toEqual(['held_back'])
    expect(
      (await test.store.get<{ problem: string | null }>('EXPORT_STATE', 'STATE'))?.data.problem,
    ).toBeNull()
  })

  it('fails without writing a file when an erasure entry cannot be read', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 5 * MINUTE })
    const visitor = createVisitor(test)
    await visitor.send([visitor.custom('held_back')])
    await test.store.put({
      ...keys.exportErasure(H0 + 6 * MINUTE, '0'.repeat(16)),
      data: {
        erasedAt: formatTimestamp(H0 + 6 * MINUTE),
        subjectKeys: ['a', 'b', 'c'].map((letter) => letter.repeat(22)),
      },
    })
    test.clock.set(H0 + 2 * HOUR)
    const h = harness()
    await expect(h.run()).rejects.toThrow('export erasure entry')
    expect(h.written).toEqual([])
  })

  it('leaves out a row received at the very time of the erasure and keeps one received after it', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 2 * HOUR })
    const erasedAt = H0 + 20 * MINUTE
    const subject = 'S'.repeat(22)
    const at = syntheticRow(0, erasedAt, {})
    const after = syntheticRow(1, erasedAt + 1, {})
    await test.store.batchPut([
      {
        ...keys.exportBuffer(erasedAt, subject, 'ring00000000', 0),
        data: { rows: [{ ...at, subject_key: subject }] },
      },
      {
        ...keys.exportBuffer(erasedAt + 1, subject, 'ring00000001', 0),
        data: { rows: [{ ...after, subject_key: subject }] },
      },
      {
        ...keys.exportErasure(erasedAt, '0'.repeat(16)),
        data: { erasedAt: formatTimestamp(erasedAt), subjectKeys: [subject] },
      },
    ])
    const h = harness()
    expect((await h.run()).outcome).toBe('done')
    expect(
      filesOf(h, 'events')
        .flatMap(lines)
        .map((row) => row.event_key),
    ).toEqual([after.event_key])
  })

  it('uses the erasure entries it collected for the first hour of a run for its later hours, with the same rows left out', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 4 * HOUR })
    const [a, b, c] = ['A', 'B', 'C'].map((letter) => letter.repeat(22)) as [string, string, string]
    const rows = [
      rowOf(a, H0 + 5 * MINUTE),
      rowOf(a, H0 + HOUR + 5 * MINUTE),
      rowOf(a, H0 + HOUR + 20 * MINUTE),
      rowOf(a, H0 + 2 * HOUR + 10 * MINUTE),
      rowOf(b, H0 + HOUR + 30 * MINUTE),
      rowOf(c, H0 + 2 * HOUR + 5 * MINUTE),
      rowOf(c, H0 + 2 * HOUR + 31 * MINUTE),
    ]
    await putRows(rows)
    await putErasure(a, H0 + 30 * MINUTE, 1)
    await putErasure(a, H0 + HOUR + 20 * MINUTE, 2)
    await putErasure(b, H0 + 10 * MINUTE, 3)
    await putErasure(c, H0 + 2 * HOUR + 30 * MINUTE, 4)
    const collections: string[] = []
    const store: DocumentStore = {
      ...test.store,
      query: (pk, options) => {
        if (pk === 'EXPORT_ERASED' && options?.skTo === undefined) collections.push(options?.skFrom ?? '')
        return test.store.query(pk, options)
      },
    }
    const h = harness(undefined, store)

    expect((await h.run()).outcome).toBe('done')

    expect((await exportState())?.exportedThrough).toBe(H0 + 3 * HOUR)
    expect(filesOf(h, 'events').map((file) => file.key)).toEqual([
      'v1/events/dt=2026-12-01/01-0000.ndjson.gz',
      'v1/events/dt=2026-12-01/02-0000.ndjson.gz',
    ])
    const exported = filesOf(h, 'events')
      .flatMap(lines)
      .map((row) => row.event_key)
    expect(exported).toEqual([rows[4], rows[3], rows[6]].map((row) => row?.event_key))
    expect(collections).toEqual([keys.exportErasures(H0).skFrom])
  })

  it('fails without moving on when a buffer document has a field this version does not know, and keeps the document', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 2 * HOUR })
    const known = syntheticRow(0, H0 + 5 * MINUTE, {})
    const newer = { ...syntheticRow(1, H0 + 6 * MINUTE, {}), future_column: 'value of a newer version' }
    await test.store.batchPut([
      {
        ...keys.exportBuffer(H0 + 5 * MINUTE, known.subject_key, 'ring00000000', 0),
        data: { rows: [known] },
      },
      {
        ...keys.exportBuffer(H0 + 6 * MINUTE, newer.subject_key, 'ring00000001', 0),
        data: { rows: [newer] },
      },
    ])
    const h = harness()

    await expect(h.run()).rejects.toThrow('export buffer')

    expect(h.written).toEqual([])
    const state = await exportState()
    expect(state?.position).toBeNull()
    expect(state?.exportedThrough).toBeNull()
    expect(state?.lease).toBeNull()
    expect((await bufferedRows(H0)).map((row) => row.event_key)).toEqual([known.event_key, newer.event_key])
    expect(logRecords(h, 'export_documents_unreadable')).toEqual([
      expect.objectContaining({ level: 'error', kind: 'buffer', count: 1 }),
    ])
    const log = h.logs.join('\n')
    for (const text of [newer.subject_key, newer.event_key, 'future_column', 'newer version']) {
      expect(log).not.toContain(text)
    }

    await expect(h.run()).rejects.toThrow('export buffer')
    expect(h.written).toEqual([])

    const { future_column: _unknown, ...understood } = newer
    await test.store.put({
      ...keys.exportBuffer(H0 + 6 * MINUTE, newer.subject_key, 'ring00000001', 0),
      data: { rows: [understood] },
    })
    expect(await h.run()).toEqual({ outcome: 'done', files: 1, rows: 2 })
  })

  it('releases its lease when a run fails, so that the next start continues at once', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 5 * MINUTE })
    const visitor = createVisitor(test)
    await visitor.send([visitor.custom('first_hour')])
    test.clock.set(H0 + HOUR + 5 * MINUTE)
    const broken = rowOf('B'.repeat(22), H0 + HOUR + 6 * MINUTE)
    await test.store.put({
      ...keys.exportBuffer(H0 + HOUR + 6 * MINUTE, broken.subject_key, 'ring00000009', 0),
      data: { rows: [{ ...broken, type: 'unknown_type' }] },
    })
    test.clock.set(H0 + 3 * HOUR)
    const h = harness()

    await expect(h.run()).rejects.toThrow('export buffer')

    expect(filesOf(h, 'events').map((file) => file.key)).toEqual([
      'v1/events/dt=2026-12-01/00-0000.ndjson.gz',
    ])
    const state = await exportState()
    expect(state?.lease).toBeNull()
    expect(state?.exportedThrough).toBe(H0)
    expect(state?.position).toEqual({ hour: H0, phase: 'events', cursor: expect.any(String), file: 1 })
    await expect(h.run()).rejects.toThrow('export buffer')
    expect(logRecords(h, 'export_documents_unreadable')).toHaveLength(2)
  })

  it('keeps the lease of another run and reports the original failure when it cannot release its own', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 2 * HOUR })
    const broken = rowOf('B'.repeat(22), H0 + 6 * MINUTE)
    await test.store.put({
      ...keys.exportBuffer(H0 + 6 * MINUTE, broken.subject_key, 'ring00000000', 0),
      data: { rows: [{ ...broken, type: 'unknown_type' }] },
    })
    const other = { owner: 'b'.repeat(32), until: H0 + 2 * HOUR + 330_000 }
    const store: DocumentStore = {
      ...test.store,
      query: async (pk, options) => {
        if (pk.startsWith('EXPORT#') && options?.limit !== 1) {
          const current = await test.store.get<Record<string, unknown>>('EXPORT_STATE', 'STATE')
          await test.store.put({ ...keys.exportState(), data: { ...current?.data, lease: other } })
        }
        return test.store.query(pk, options)
      },
    }

    await expect(harness(undefined, store).run()).rejects.toThrow('export buffer')

    expect((await exportState())?.lease).toEqual(other)
  })

  it('reports the original failure when releasing the lease fails', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 2 * HOUR })
    const broken = rowOf('B'.repeat(22), H0 + 6 * MINUTE)
    await test.store.put({
      ...keys.exportBuffer(H0 + 6 * MINUTE, broken.subject_key, 'ring00000000', 0),
      data: { rows: [{ ...broken, type: 'unknown_type' }] },
    })
    const store: DocumentStore = {
      ...test.store,
      put: (document, condition) =>
        (document.data as { lease?: unknown }).lease === null
          ? Promise.reject(new Error('the database is unavailable'))
          : test.store.put(document, condition),
    }

    await expect(harness(undefined, store).run()).rejects.toThrow('export buffer')

    expect((await exportState())?.lease).not.toBeNull()
  })

  it('closes a file before it would pass 3.5 MiB compressed', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 2 * HOUR })
    await putSyntheticBuffer(H0 + 5 * MINUTE, 30, 8, 31)
    const h = harness()
    expect((await h.run({ readBytesPerSecond: 100_000_000 })).outcome).toBe('done')
    const files = filesOf(h, 'events')
    expect(files.length).toBeGreaterThan(1)
    for (const file of files) expect(file.bytes.byteLength).toBeLessThanOrEqual(3_670_016)
    expect(files.flatMap(lines)).toHaveLength(240)
    expect(h.logs.join('\n')).not.toContain('export_documents_unreadable')
  })

  it('exports nothing and records the problem when more than 100,000 keys were erased', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' }, startMs: H0 + 5 * MINUTE })
    const admin = await addOperator(test, 'admin')
    const visitor = createVisitor(test)
    await visitor.send([visitor.custom('held_back')])
    const entries = []
    for (let index = 0; index < 50_001; index += 1) {
      entries.push({
        ...keys.exportErasure(H0 + 6 * MINUTE, index.toString(16).padStart(16, '0')),
        data: {
          erasedAt: formatTimestamp(H0 + 6 * MINUTE),
          subjectKeys: [randomBytes(16).toString('base64url'), randomBytes(16).toString('base64url')],
        },
      })
    }
    for (let start = 0; start < entries.length; start += 10_000) {
      await test.store.batchPut(entries.slice(start, start + 10_000))
    }
    test.clock.set(H0 + 2 * HOUR)
    const h = harness()
    expect(await h.run({ readBytesPerSecond: 100_000_000 })).toEqual({
      outcome: 'erasure_backlog',
      files: 0,
      rows: 0,
    })
    expect(h.written).toEqual([])
    expect((await status(admin)).problem).toBe('erasure_backlog')
  }, 60_000)

  it('refuses a state document that does not have the expected form', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' } })
    await test.store.put({ ...keys.exportState(), data: { lease: 'mine' } })
    await expect(harness().run()).rejects.toThrow('export state')
  })

  it('treats a refused first lease as busy', async () => {
    test = await createTestApplication({ environment: { AYUMI_EXPORT: 'on' } })
    const store: DocumentStore = {
      ...test.store,
      put: () => Promise.reject(new ConditionFailedError()),
    }
    const worker = createExportWorker({
      store,
      objects: createMemoryObjectStore(),
      clock: test.clock,
      random: test.random,
      logger: createLogger({ level: 'error', clock: test.clock, sink: { write: () => undefined } }),
      sleep: () => Promise.resolve(),
      readBytesPerSecond: 4096,
      eventRetentionDays: 180,
      location: LOCATION,
    })
    expect(await worker.run()).toEqual({ outcome: 'busy', files: 0, rows: 0 })
  })
})
