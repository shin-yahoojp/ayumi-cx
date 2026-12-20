import { createHmac, hkdfSync } from 'node:crypto'
import { formatTimestamp, userKey } from '@ayumi-cx/core'
import type { ExportStatus, ProfileEraseResponse, ProfileLookupResponse } from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { OBJECT_KEY_PATTERN } from '../../src/kernel/ports/object-store.js'
import { StorageKeyError, expiry, keys } from '../../src/storage/keys.js'
import { addOperator } from '../support/campaigns.js'
import { TEST_SECRET_VALUES } from '../support/config.js'
import { createVisitor } from '../support/ingestion.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication } from '../support/index.js'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const ON = { AYUMI_EXPORT: 'on' }

let test: TestApplication

function closeAfterEach(): void {
  afterEach(async () => {
    await test.close()
  })
}

function keyed(label: string, input: string): string {
  const master = Buffer.from(TEST_SECRET_VALUES.master, 'base64')
  const key = Buffer.from(hkdfSync('sha256', master, test.config.env, 'ayumi/export/v1', 32))
  return createHmac('sha256', key)
    .update(`${label}\n${input}`, 'utf8')
    .digest()
    .subarray(0, 16)
    .toString('base64url')
}

interface BufferRow {
  readonly event_key: string
  readonly subject_key: string
  readonly device_key?: string
  readonly received_at: string
  readonly type: string
  readonly name?: string
}

async function bufferDocuments(hour: number): Promise<{ sk: string; rows: BufferRow[] }[]> {
  const page = await test.store.query<{ rows: BufferRow[] }>(keys.exportHour(hour).pk, { limit: 1000 })
  return page.items.map((item) => ({ sk: item.sk, rows: item.data.rows }))
}

describe('keys and lifetimes of the export documents (11.7)', () => {
  it('writes the buffer key of 11.7 and refuses what does not fit it', () => {
    const at = Date.UTC(2026, 11, 3, 7, 5, 9, 12)
    const subject = 'A'.repeat(22)
    expect(keys.exportBuffer(at, subject, 'r'.repeat(12), 7)).toEqual({
      pk: 'EXPORT#2026120307',
      sk: `${String(at).padStart(13, '0')}#${subject}#rrrrrrrrrrrr#07`,
    })
    expect(keys.exportHour(at)).toEqual({ pk: 'EXPORT#2026120307' })
    expect(() => keys.exportBuffer(at, subject, 'r'.repeat(12), 100)).toThrow(StorageKeyError)
    expect(() => keys.exportBuffer(at, 'v:visitor', 'r'.repeat(12), 0)).toThrow(StorageKeyError)
    expect(() => keys.exportBuffer(at, subject, 'r#'.repeat(6), 0)).toThrow(StorageKeyError)
    expect(keys.exportErasure(at, '0123456789abcdef')).toEqual({
      pk: 'EXPORT_ERASED',
      sk: `${String(at).padStart(13, '0')}#0123456789abcdef`,
    })
    expect(() => keys.exportErasure(at, 'not-hex-digits!!')).toThrow(StorageKeyError)
    expect(keys.exportState()).toEqual({ pk: 'EXPORT_STATE', sk: 'STATE' })
  })

  it('lets a buffer document expire 72 hours after the end of its hour', () => {
    const hourStart = Date.UTC(2026, 11, 3, 7)
    for (const at of [hourStart, hourStart + HOUR - 1]) {
      expect(expiry.exportBuffer(at)).toBe((hourStart + HOUR + 72 * HOUR) / 1000)
    }
  })

  it('keeps an erasure entry for the event retention, and at least 4 days', () => {
    const at = Date.UTC(2026, 11, 3, 7)
    expect(expiry.exportErasure(at, { eventRetentionDays: 180, profileRetentionDays: 395 })).toBe(
      (at + 180 * DAY) / 1000,
    )
    expect(expiry.exportErasure(at, { eventRetentionDays: 1, profileRetentionDays: 395 })).toBe(
      (at + 4 * DAY) / 1000,
    )
  })

  it('accepts the file names of 11.7 as object keys', () => {
    expect(OBJECT_KEY_PATTERN.test('v1/events/dt=2026-12-03/07-0000.ndjson.gz')).toBe(true)
    expect(OBJECT_KEY_PATTERN.test('v1/erasures/dt=2026-12-03/23-9999.ndjson.gz')).toBe(true)
    expect(OBJECT_KEY_PATTERN.test('=v1/events')).toBe(false)
  })
})

describe('the export buffer in step 3 of 4.4', () => {
  closeAfterEach()

  it('writes no export document while export is off', async () => {
    test = await createTestApplication()
    const visitor = createVisitor(test)
    expect((await visitor.send([visitor.sessionStart(), visitor.custom('browse')])).status).toBe(200)
    expect(await bufferDocuments(test.clock.now())).toEqual([])
  })

  it('stores the pseudonymized rows in the same batch as the events', async () => {
    test = await createTestApplication({ environment: ON })
    const visitor = createVisitor(test)
    test.store.resetCalls()
    const sent = await visitor.send([visitor.sessionStart(), visitor.custom('browse', { plan: 'tea' })])
    expect(sent.status).toBe(200)
    const history = await visitor.history()
    expect(history).toHaveLength(2)
    const batches = test.store.calls.filter((call) => call.operation === 'batchPut' && !call.failed)
    expect(batches.map((call) => call.items)).toContain(3)
    const documents = await bufferDocuments(test.clock.now())
    expect(documents).toHaveLength(1)
    const [document] = documents
    const profileId = `v:${visitor.visitorId}`
    expect(document?.sk).toMatch(
      new RegExp(
        `^${String(test.clock.now()).padStart(13, '0')}#${keyed('p', profileId)}#[A-Za-z0-9_-]{12}#00$`,
      ),
    )
    expect(document?.rows.map((row) => [row.type, row.name ?? null])).toEqual([
      ['session_start', null],
      ['custom', 'browse'],
    ])
    for (const row of document?.rows ?? []) {
      expect(row.subject_key).toBe(keyed('p', profileId))
      expect(row.device_key).toBe(keyed('v', visitor.visitorId))
      expect(row.received_at).toBe(formatTimestamp(test.clock.now()))
    }
    expect(new Set(document?.rows.map((row) => row.event_key))).toEqual(
      new Set(history.map((event) => keyed('e', `${profileId}\n${event.id}`))),
    )
    const text = JSON.stringify(documents)
    expect(text).not.toContain(visitor.visitorId)
    for (const event of history) expect(text).not.toContain(event.id)
    const stored = await test.store.get(
      document?.sk === undefined ? '' : keys.exportHour(test.clock.now()).pk,
      document?.sk ?? '',
    )
    expect(stored?.expiresAt).toBe(expiry.exportBuffer(test.clock.now()))
  })

  it('keeps the rows of 100 visitors that send the same event id apart', async () => {
    test = await createTestApplication({ environment: ON })
    const id = 'shared-event-id-0001'
    const visitors = Array.from({ length: 100 }, (_, index) =>
      createVisitor(test, { address: `198.51.100.${String(index + 1)}` }),
    )
    for (const visitor of visitors) {
      expect((await visitor.send([{ ...visitor.custom('same'), id }])).status).toBe(200)
    }
    const rows = (await bufferDocuments(test.clock.now())).flatMap((document) => document.rows)
    expect(rows).toHaveLength(100)
    expect(new Set(rows.map((row) => row.event_key)).size).toBe(100)
    expect(new Set(rows.map((row) => row.subject_key)).size).toBe(100)
  })

  it('writes the same buffer document again when a client repeats a piece', async () => {
    test = await createTestApplication({ environment: ON })
    const visitor = createVisitor(test)
    const events = [visitor.custom('first'), visitor.custom('second')]
    expect((await visitor.send(events)).status).toBe(200)
    expect((await visitor.send(events)).status).toBe(200)
    const documents = await bufferDocuments(test.clock.now())
    expect(documents.flatMap((document) => document.rows)).toHaveLength(2)
  })
})

describe('erasure entries (11.7, 12.4)', () => {
  closeAfterEach()

  async function eraseUser(userId: string): Promise<void> {
    const admin = await addOperator(test, 'admin')
    const lookup = await admin.http.post('/v1/admin/profiles/lookup', { subject: { userId } })
    expect(lookup.status).toBe(200)
    const { handle } = (await lookup.json()) as ProfileLookupResponse
    let cursor: string | null = null
    for (let calls = 0; calls < 20; calls += 1) {
      const response = await admin.http.post('/v1/admin/profiles/erase', {
        handle,
        ...(cursor === null ? {} : { cursor }),
      })
      expect(response.status).toBe(200)
      const page = (await response.json()) as ProfileEraseResponse
      if (page.done) return
      cursor = page.cursor
    }
    throw new Error('the erasure did not end')
  }

  async function entries(): Promise<{ erasedAt: string; subjectKeys: string[] }[]> {
    const page = await test.store.query<{ erasedAt: string; subjectKeys: string[] }>('EXPORT_ERASED', {
      limit: 1000,
    })
    return page.items.map((item) => item.data)
  }

  it('records the subject key of the person and of a merged device before the events go', async () => {
    test = await createTestApplication({ environment: ON })
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.custom('browse')])
    await visitor.send([await visitor.userLink('member-export-1')])
    test.clock.advance(1000)
    test.store.resetCalls()
    await eraseUser('member-export-1')
    const person = `u:${await userKey(test.secrets.keys, 'member-export-1')}`
    const recorded = await entries()
    expect(recorded.length).toBeGreaterThanOrEqual(2)
    for (const entry of recorded) expect(entry.erasedAt).toBe(formatTimestamp(test.clock.now()))
    const subjects = new Set(recorded.flatMap((entry) => entry.subjectKeys))
    expect(subjects).toEqual(new Set([keyed('p', person), keyed('p', `v:${visitor.visitorId}`)]))
    const writes = test.store.calls.map((call) => `${call.operation} ${String(call.pk)}`)
    const firstEntry = writes.indexOf('put EXPORT_ERASED')
    const firstDelete = writes.findIndex(
      (write) => write.startsWith('delete EVENT#') || write.startsWith('batchDelete'),
    )
    expect(firstEntry).toBeGreaterThanOrEqual(0)
    if (firstDelete >= 0) expect(firstEntry).toBeLessThan(firstDelete)
    expect(JSON.stringify(recorded)).not.toContain(visitor.visitorId)
  })

  it('records the erasure also while export is off, for the copies an earlier on left behind', async () => {
    test = await createTestApplication()
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.custom('browse')])
    await visitor.send([await visitor.userLink('member-export-2')])
    await eraseUser('member-export-2')
    const person = `u:${await userKey(test.secrets.keys, 'member-export-2')}`
    const subjects = new Set((await entries()).flatMap((entry) => entry.subjectKeys))
    expect(subjects).toEqual(new Set([keyed('p', person), keyed('p', `v:${visitor.visitorId}`)]))
    expect(await bufferDocuments(test.clock.now())).toEqual([])
  })
})

describe('GET /v1/admin/export/status', () => {
  closeAfterEach()

  it('answers that export is not configured while it is off', async () => {
    test = await createTestApplication()
    const admin = await addOperator(test, 'admin')
    const response = await admin.http.get('/v1/admin/export/status')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ configured: false, missed: [], missedErasures: [] })
  })

  it('answers the configuration before the first run and needs settings:read', async () => {
    test = await createTestApplication({ environment: { ...ON, AYUMI_EXPORT_RETENTION_DAYS: '14' } })
    const admin = await addOperator(test, 'admin')
    const status: ExportStatus = await (await admin.http.get('/v1/admin/export/status')).json()
    expect(status).toEqual({ configured: true, retentionDays: 14, missed: [], missedErasures: [] })
    const viewer = await addOperator(test, 'viewer')
    expect((await viewer.http.get('/v1/admin/export/status')).status).toBe(403)
  })
})
