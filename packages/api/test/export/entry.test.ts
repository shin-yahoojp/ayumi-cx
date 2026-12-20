import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type * as Drivers from '../../src/drivers/index.js'
import { isExportTickEvent, runExport } from '../../src/entry/export.js'
import { ConfigError } from '../../src/kernel/config/index.js'
import { createFakeClock } from '../support/fake-clock.js'

const { closedObjectStores } = vi.hoisted(() => ({ closedObjectStores: { count: 0 } }))
vi.mock('../../src/drivers/index.js', async (importOriginal) => {
  const drivers = await importOriginal<typeof Drivers>()
  return {
    ...drivers,
    openObjectStore: async (...args: Parameters<typeof drivers.openObjectStore>) => {
      const objects = await drivers.openObjectStore(...args)
      if (objects === null) return null
      return {
        ...objects,
        close: () => {
          closedObjectStores.count += 1
          return objects.close()
        },
      }
    },
  }
})

const directory = mkdtempSync(join(tmpdir(), 'ayumi-export-'))

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})

function sink(): { lines: string[]; write(line: string): void } {
  const lines: string[] = []
  return { lines, write: (line) => lines.push(line) }
}

describe('the entry points of the export worker', () => {
  it('accepts only the input of the scheduler', () => {
    expect(isExportTickEvent({ ayumi: 'export-tick' })).toBe(true)
    for (const event of [
      null,
      [],
      'export-tick',
      { ayumi: 'push-tick' },
      { ayumi: 'export-tick', hour: '2026120100' },
      { ayumi: 'export-tick', location: 's3://elsewhere' },
    ]) {
      expect(isExportTickEvent(event)).toBe(false)
    }
  })

  it('does nothing while export is off', async () => {
    const logs = sink()
    expect(await runExport({ AYUMI_CLOUD: 'local', AYUMI_STORAGE: 'memory' }, { logSink: logs })).toEqual({
      ok: true,
    })
    expect(logs.lines.map((line) => (JSON.parse(line) as { event: string }).event)).toEqual([
      'export_disabled',
    ])
  })

  it('refuses to start with a secret in its environment', async () => {
    await expect(
      runExport({
        AYUMI_CLOUD: 'local',
        AYUMI_STORAGE: 'memory',
        AYUMI_MASTER_SECRET: 'A'.repeat(44),
      }),
    ).rejects.toThrow(ConfigError)
  })

  it('runs once against the configured stores and logs counts only', async () => {
    const logs = sink()
    const result = await runExport(
      {
        AYUMI_CLOUD: 'local',
        AYUMI_STORAGE: 'memory',
        AYUMI_EXPORT: 'on',
        AYUMI_EXPORT_STORAGE: 'directory',
        AYUMI_EXPORT_DIR: directory,
      },
      { logSink: logs, clock: createFakeClock(), sleep: () => Promise.resolve() },
    )
    expect(result).toEqual({ ok: true, outcome: 'done', files: 0, rows: 0 })
    expect(closedObjectStores.count).toBe(1)
    expect(readdirSync(directory)).toEqual([])
    const records = logs.lines.map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(records.map((record) => record.event)).toEqual(['export_run_done'])
    expect(logs.lines.join('\n')).not.toContain(directory)
  })
})
