import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { expect, test } from '@playwright/test'
import { runExportWorkerOnce, startApi, type ApiProcess } from '../support/api-process.js'
import { signInWithPassword } from '../support/console.js'

// SPEC §11.7, Table 11.7, with `properties` written as `properties_json`.
const EXPORT_COLUMNS = new Set([
  'event_key',
  'type',
  'name',
  'occurred_at',
  'received_at',
  'subject_key',
  'subject_kind',
  'device_key',
  'session_key',
  'platform',
  'source',
  'page_url',
  'page_path',
  'referrer_origin',
  'screen_name',
  'dwell_ms',
  'max_scroll_percent',
  'properties_json',
  'properties_dropped',
  'campaign_id',
  'campaign_arm',
  'campaign_revision',
  'campaign_label',
  'campaign_dismiss_reason',
  'campaign_render_error',
  'campaign_applied',
  'push_campaign_id',
  'push_applied',
  'device_type',
  'locale',
  'timezone',
  'app_version',
  'os_version',
])
const KEYED_VALUE = /^[A-Za-z0-9_-]{22}$/
const EVENT_FILE = /^v1\/events\/dt=(\d{4}-\d{2}-\d{2})\/(\d{2})-\d{4}\.ndjson\.gz$/

interface AppDevice {
  readonly clientKey: string
  readonly visitorId: string
  readonly sessionId: string
}

interface Workspace {
  readonly directory: string
  readonly database: string
  readonly exportDirectory: string
}

function workspace(): Workspace {
  const directory = mkdtempSync(join(tmpdir(), 'ayumi-e2e-export-'))
  return {
    directory,
    database: join(directory, 'ayumi.sqlite'),
    exportDirectory: join(directory, 'export'),
  }
}

function startApiWithApp(space: Workspace, iosKey: string, exportOn: boolean): Promise<ApiProcess> {
  return startApi({
    mfa: 'optional',
    approval: 'off',
    allowedOrigin: 'https://shop.example.com',
    environment: {
      AYUMI_STORAGE: 'sqlite',
      AYUMI_SQLITE_PATH: space.database,
      AYUMI_CLIENT_KEY_IOS: iosKey,
      ...(exportOn ? { AYUMI_EXPORT: 'on', AYUMI_EXPORT_RETENTION_DAYS: '7' } : {}),
    },
  })
}

function workerEnvironment(space: Workspace): Record<string, string> {
  return {
    AYUMI_CLOUD: 'local',
    AYUMI_STORAGE: 'sqlite',
    AYUMI_SQLITE_PATH: space.database,
    AYUMI_EXPORT: 'on',
    AYUMI_EXPORT_STORAGE: 'directory',
    AYUMI_EXPORT_DIR: space.exportDirectory,
  }
}

function filesUnder(root: string): string[] {
  try {
    return readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
      .sort()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function sendAppEvents(api: ApiProcess, device: AppDevice, ids: readonly string[]): Promise<void> {
  const now = new Date().toISOString()
  const [start, screen, purchase] = ids
  const response = await fetch(`${api.origin}/v1/events`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({
      clientKey: device.clientKey,
      platform: 'ios',
      visitorId: device.visitorId,
      clientVersion: '1.0.0',
      clientTime: now,
      events: [
        { id: start, timestamp: now, sessionId: device.sessionId, type: 'session_start' },
        {
          id: screen,
          timestamp: now,
          sessionId: device.sessionId,
          type: 'screen_view',
          screen: { name: 'Cart' },
        },
        {
          id: purchase,
          timestamp: now,
          sessionId: device.sessionId,
          type: 'custom',
          name: 'purchase',
          properties: { plan: 'gold', quantity: 3 },
        },
      ],
    }),
  })
  expect(response.status).toBe(200)
}

function newDevice(clientKey: string): AppDevice {
  return { clientKey, visitorId: randomUUID(), sessionId: randomUUID() }
}

function eventIds(): string[] {
  return [randomUUID(), randomUUID(), randomUUID()]
}

test('export: nothing is written while the API does not export, even with the worker configured', async ({
  page,
}) => {
  const space = workspace()
  const iosKey = `ck_ios_${randomBytes(16).toString('hex')}`
  const api = await startApiWithApp(space, iosKey, false)
  try {
    await sendAppEvents(api, newDevice(iosKey), eventIds())

    const configured = await runExportWorkerOnce(workerEnvironment(space))
    expect(configured.code, configured.output).toBe(0)
    expect(filesUnder(space.exportDirectory).filter((path) => path.startsWith('v1/'))).toEqual([])

    const off = await runExportWorkerOnce({ ...workerEnvironment(space), AYUMI_EXPORT: 'off' })
    expect(off.code, off.output).toBe(0)
    expect(off.output).toContain('"event":"export_disabled"')

    await signInWithPassword(page, api.origin, api.owner)
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
    await page.goto(`${api.origin}/admin/#/settings`)
    const section = page.getByRole('region', { name: 'Export for analytics' })
    await expect(section.getByText(/^Export is not set up\./)).toBeVisible()
  } finally {
    await api.stop()
    rmSync(space.directory, { recursive: true, force: true })
  }
})

test('export: one run writes the pseudonymized rows of the ended hour to the configured directory', async ({
  page,
}) => {
  const space = workspace()
  const iosKey = `ck_ios_${randomBytes(16).toString('hex')}`
  const api = await startApiWithApp(space, iosKey, true)
  const device = newDevice(iosKey)
  const ids = eventIds()
  try {
    await sendAppEvents(api, device, ids)

    const run = await runExportWorkerOnce(workerEnvironment(space))
    expect(run.code, run.output).toBe(0)
    expect(run.output).toContain('"event":"export_run_done"')
    expect(run.output).not.toContain(device.visitorId)

    const files = filesUnder(space.exportDirectory).filter((path) => path.startsWith('v1/'))
    expect(files.length).toBeGreaterThan(0)
    const rows = files.flatMap((path) => {
      const match = EVENT_FILE.exec(path)
      expect(match, path).not.toBeNull()
      const text = gunzipSync(readFileSync(join(space.exportDirectory, path))).toString('utf8')
      expect(text.endsWith('\n')).toBe(true)
      for (const secret of [device.visitorId, device.sessionId, iosKey, ...ids]) {
        expect(text).not.toContain(secret)
      }
      return text
        .slice(0, -1)
        .split('\n')
        .map((line) => {
          const row = JSON.parse(line) as Record<string, unknown>
          expect(String(row.received_at).slice(0, 13)).toBe(`${match?.[1] ?? ''}T${match?.[2] ?? ''}`)
          return row
        })
    })

    expect(rows.map((row) => row.type).sort()).toEqual(['custom', 'screen_view', 'session_start'])
    for (const row of rows) {
      expect(Object.keys(row).filter((column) => !EXPORT_COLUMNS.has(column))).toEqual([])
      expect(row.platform).toBe('ios')
      expect(row.subject_kind).toBe('anonymous')
      for (const column of ['event_key', 'subject_key', 'device_key', 'session_key']) {
        expect(row[column]).toMatch(KEYED_VALUE)
      }
    }
    expect(new Set(rows.map((row) => row.event_key)).size).toBe(3)
    expect(new Set(rows.map((row) => row.subject_key)).size).toBe(1)
    expect(rows.find((row) => row.type === 'screen_view')?.screen_name).toBe('Cart')
    const purchase = rows.find((row) => row.type === 'custom')
    expect(purchase?.name).toBe('purchase')
    expect(JSON.parse(String(purchase?.properties_json))).toEqual({ plan: 'gold', quantity: 3 })

    await signInWithPassword(page, api.origin, api.owner)
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
    await page.goto(`${api.origin}/admin/#/settings`)
    const section = page.getByRole('region', { name: 'Export for analytics' })
    await expect(
      section.getByText(`Every hour, events are written as files to ${space.exportDirectory}.`),
    ).toBeVisible()
    await expect(section.getByText(/^Events received up to .+ have been exported\.$/)).toBeVisible()
    await expect(
      section.getByText(
        'Exported files are deleted automatically 7 days after they were written; the deletion can take up to about one more day.',
      ),
    ).toBeVisible()
  } finally {
    await api.stop()
    rmSync(space.directory, { recursive: true, force: true })
  }
})
