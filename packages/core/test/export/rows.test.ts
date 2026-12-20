import { createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  MAX_EXPORT_BUFFER_BYTES,
  deriveKeys,
  exportFileLine,
  exportRowSchema,
  exportRows,
  exportSubjectKey,
  splitExportRows,
  storedEventSchema,
} from '../../src/index.js'
import type { ExportRow, StoredEvent } from '../../src/index.js'

const MASTER = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
const masterBytes = Uint8Array.from({ length: 32 }, (_, index) => index)
const VISITOR = 'visitor-aaaa-0001'
const SESSION = 'session-bbbb-0001'
const USER_KEY = `k1.${'A'.repeat(43)}`
const CAMPAIGN = 'cmp_01hzy3m8k6t9w2q4r5s7v8x9ya'
const ARM = 'var_01hzy3m8k6t9w2q4r5s7v8x9yb'
const PUSH_CAMPAIGN = 'psh_01hzy3m8k6t9w2q4r5s7v8x9yc'

function expectedKey(label: string, input: string, environment = 'prod'): string {
  const key = Buffer.from(hkdfSync('sha256', masterBytes, environment, 'ayumi/export/v1', 32))
  return createHmac('sha256', key)
    .update(`${label}\n${input}`, 'utf8')
    .digest()
    .subarray(0, 16)
    .toString('base64url')
}

function stored(overrides: Partial<StoredEvent> = {}): StoredEvent {
  return storedEventSchema.parse({
    id: 'event-cccc-000001',
    type: 'page_view',
    timestamp: '2026-12-20T03:04:05.000Z',
    occurredAt: '2026-12-20T03:04:05.000Z',
    receivedAt: '2026-12-20T03:04:06.000Z',
    profileId: `v:${VISITOR}`,
    visitorId: VISITOR,
    sessionId: SESSION,
    platform: 'web',
    source: 'client',
    page: {
      url: 'https://shop.example.com/items?utm_source=news',
      path: '/items',
      title: 'Spring sale for Hanako',
      referrer: 'https://search.example.org/results?q=hanako',
    },
    device: { deviceType: 'mobile', locale: 'ja-JP', timezone: 'Asia/Tokyo' },
    ...overrides,
  })
}

describe('exportRows', () => {
  it('builds the row of Table 11.7 with keyed values and no raw identifiers', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    const [row] = await exportRows(keys.export, `v:${VISITOR}`, [stored()])
    expect(row).toEqual({
      event_key: expectedKey('e', `v:${VISITOR}\nevent-cccc-000001`),
      type: 'page_view',
      occurred_at: '2026-12-20T03:04:05.000Z',
      received_at: '2026-12-20T03:04:06.000Z',
      subject_key: expectedKey('p', `v:${VISITOR}`),
      subject_kind: 'anonymous',
      device_key: expectedKey('v', VISITOR),
      session_key: expectedKey('s', `${VISITOR}\n${SESSION}`),
      platform: 'web',
      source: 'client',
      page_url: 'https://shop.example.com/items?utm_source=news',
      page_path: '/items',
      referrer_origin: 'https://search.example.org',
      device_type: 'mobile',
      locale: 'ja-JP',
      timezone: 'Asia/Tokyo',
    })
    const text = JSON.stringify(row)
    for (const raw of [VISITOR, SESSION, 'event-cccc-000001', 'Hanako', 'hanako'])
      expect(text).not.toContain(raw)
    expect(exportRowSchema.safeParse(row).success).toBe(true)
  })

  it('leaves out preview events and keeps campaign, push and custom fields', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    const rows = await exportRows(keys.export, `u:${USER_KEY}`, [
      stored({ id: 'event-preview-0001', preview: true }),
      stored({
        id: 'event-custom-0001',
        type: 'custom',
        name: 'purchase',
        profileId: `u:${USER_KEY}`,
        properties: { plan: 'gold', amount: 3, gift: true },
        profile: { member_rank: 'gold' },
      }),
      stored({
        id: 'event-click-0001',
        type: 'campaign_click',
        campaign: { campaignId: CAMPAIGN, arm: ARM, revision: 2, label: 'buy', applied: true },
      }),
      stored({
        id: 'event-open-000001',
        type: 'push_open',
        platform: 'ios',
        push: { campaignId: PUSH_CAMPAIGN, applied: false },
      }),
    ])
    expect(rows).toHaveLength(3)
    const [custom, click, open] = rows
    expect(custom).toMatchObject({
      name: 'purchase',
      subject_kind: 'identified',
      subject_key: expectedKey('p', `u:${USER_KEY}`),
      event_key: expectedKey('e', `u:${USER_KEY}\nevent-custom-0001`),
      properties: { plan: 'gold', amount: 3, gift: true },
    })
    expect(JSON.stringify(custom)).not.toContain('member_rank')
    expect(JSON.stringify(custom)).not.toContain(USER_KEY)
    expect(click).toMatchObject({
      campaign_id: CAMPAIGN,
      campaign_arm: ARM,
      campaign_revision: 2,
      campaign_label: 'buy',
      campaign_applied: true,
    })
    expect(open).toMatchObject({ push_campaign_id: PUSH_CAMPAIGN, push_applied: false, platform: 'ios' })
  })

  it('gives the same id in different partitions different event keys, and different keys per environment', async () => {
    const prod = await deriveKeys(MASTER, 'prod')
    const other = await deriveKeys(MASTER, 'stage')
    const event = stored({ visitorId: undefined, sessionId: undefined, profileId: `u:${USER_KEY}` })
    const [inUser] = await exportRows(prod.export, `u:${USER_KEY}`, [event])
    const [inVisitor] = await exportRows(prod.export, `v:${VISITOR}`, [event])
    const [again] = await exportRows(prod.export, `u:${USER_KEY}`, [event])
    const [elsewhere] = await exportRows(other.export, `u:${USER_KEY}`, [event])
    expect(inUser?.event_key).not.toBe(inVisitor?.event_key)
    expect(again).toEqual(inUser)
    expect(elsewhere?.subject_key).toBe(expectedKey('p', `u:${USER_KEY}`, 'stage'))
    expect(elsewhere?.subject_key).not.toBe(inUser?.subject_key)
    expect(inUser).not.toHaveProperty('device_key')
    expect(inUser).not.toHaveProperty('session_key')
  })

  it('refuses a partition that is not a profile id', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    await expect(exportRows(keys.export, `EVENT#v:${VISITOR}`, [stored()])).rejects.toThrow(TypeError)
    await expect(exportRows(keys.export, VISITOR, [stored()])).rejects.toThrow(TypeError)
  })
})

function bytesOf(rows: readonly ExportRow[]): number {
  return Buffer.byteLength(JSON.stringify({ rows }), 'utf8')
}

describe('splitExportRows', () => {
  async function customRows(count: number, properties: Record<string, string>): Promise<ExportRow[]> {
    const keys = await deriveKeys(MASTER, 'prod')
    const events = Array.from({ length: count }, (_, index) =>
      stored({
        id: `event-split-${String(index).padStart(4, '0')}`,
        type: 'custom',
        name: 'note',
        properties,
      }),
    )
    return exportRows(keys.export, `v:${VISITOR}`, events)
  }

  it('keeps every document within 300,000 bytes for properties that grow when escaped', async () => {
    const mails = Object.fromEntries(
      Array.from({ length: 11 }, (_, index) => [`p${String(index)}`, 'a@b.cc '.repeat(585)]),
    )
    const quotes = { first: '"'.repeat(1024), second: '"'.repeat(1024) }
    for (const rows of [await customRows(50, mails), await customRows(50, quotes)]) {
      const parts = splitExportRows(rows)
      expect(parts.flat()).toEqual(rows)
      expect(parts.length).toBeLessThanOrEqual(rows.length)
      for (const part of parts) expect(bytesOf(part)).toBeLessThanOrEqual(MAX_EXPORT_BUFFER_BYTES)
    }
  })

  it('puts small rows into one document and splits exactly at the limit', async () => {
    const rows = await customRows(3, { plan: 'gold' })
    expect(splitExportRows(rows)).toEqual([rows])
    const limit = bytesOf(rows.slice(0, 2))
    const parts = splitExportRows(rows, limit)
    expect(parts).toEqual([rows.slice(0, 2), rows.slice(2)])
    expect(splitExportRows([])).toEqual([])
  })

  it('drops the properties of a row that alone does not fit and marks it', async () => {
    const [row] = await customRows(1, { big: 'x'.repeat(2000) })
    if (row === undefined) throw new Error('no row')
    const parts = splitExportRows([row], 1500)
    expect(parts).toHaveLength(1)
    expect(parts[0]?.[0]).not.toHaveProperty('properties')
    expect(parts[0]?.[0]?.properties_dropped).toBe(true)
    expect(bytesOf(parts[0] ?? [])).toBeLessThanOrEqual(1500)
    expect(() => splitExportRows([row], 100)).toThrow(TypeError)
  })
})

describe('exportFileLine', () => {
  it('writes one JSON line with the properties as JSON text', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    const [row] = await exportRows(keys.export, `v:${VISITOR}`, [
      stored({ type: 'custom', name: 'note', properties: { text: 'line "one"\nline two' } }),
    ])
    if (row === undefined) throw new Error('no row')
    const line = exportFileLine(row)
    expect(line.endsWith('\n')).toBe(true)
    expect(line.slice(0, -1)).not.toContain('\n')
    const parsed = JSON.parse(line) as Record<string, unknown>
    expect(parsed).not.toHaveProperty('properties')
    expect(parsed['properties_json']).toBe('{"text":"line \\"one\\"\\nline two"}')
    expect(parsed['event_key']).toBe(row.event_key)
  })
})

describe('exportSubjectKey', () => {
  it('equals the subject_key of the rows and refuses what is not a profile id', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    expect(await exportSubjectKey(keys.export, `u:${USER_KEY}`)).toBe(expectedKey('p', `u:${USER_KEY}`))
    await expect(exportSubjectKey(keys.export, USER_KEY)).rejects.toThrow(TypeError)
  })
})
