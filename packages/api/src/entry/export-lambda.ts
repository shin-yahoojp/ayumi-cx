import { ConfigError, parseExportWorkerConfig } from '../kernel/config/config.js'
import { systemClock } from '../kernel/ports/clock.js'
import { isExportTickEvent, runExport } from './export.js'
import type { ExportRunResult } from './export.js'
import { startupFailureRecord } from './startup.js'

function initialize(): (event: unknown) => Promise<ExportRunResult> {
  const parsed = parseExportWorkerConfig(process.env)
  if (!parsed.ok) {
    process.stdout.write(`${startupFailureRecord(new ConfigError(parsed.violations), systemClock)}\n`)
    throw new Error('the Ayumi export worker did not start')
  }
  return async (event) => {
    if (!isExportTickEvent(event)) return { ok: false }
    return runExport(process.env)
  }
}

export const handler = initialize()
