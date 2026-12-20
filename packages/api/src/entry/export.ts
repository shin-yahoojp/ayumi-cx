import { MAX_EXPORT_LOCATION_UNITS } from '@ayumi-cx/core'
import { openObjectStore, openStore } from '../drivers/index.js'
import { loadExportWorkerConfig } from '../kernel/config/config.js'
import type { ExportStorageConfig, ExportWorkerConfig } from '../kernel/config/config.js'
import { systemClock } from '../kernel/ports/clock.js'
import type { Clock } from '../kernel/ports/clock.js'
import { createLogger, describeError, standardOutputSink } from '../kernel/ports/logger.js'
import type { LogSink, Logger } from '../kernel/ports/logger.js'
import type { ObjectStore } from '../kernel/ports/object-store.js'
import { systemRandom } from '../kernel/ports/random.js'
import type { Random } from '../kernel/ports/random.js'
import { createExportWorker } from '../modules/export/worker.js'
import type { ExportRunSummary } from '../modules/export/worker.js'

export interface ExportRunOptions {
  readonly clock?: Clock
  readonly random?: Random
  readonly logSink?: LogSink
  readonly sleep?: (ms: number) => Promise<unknown>
}

export type ExportRunResult = { readonly ok: boolean } & Partial<ExportRunSummary>

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function exportLocation(storage: ExportStorageConfig): string {
  const location = ((): string => {
    switch (storage.kind) {
      case 'memory':
        return 'memory'
      case 'directory':
        return storage.path
      case 's3':
        return `s3://${storage.bucket}`
      case 'gcs':
        return `gs://${storage.bucket}`
      case 'azure-blob':
        return `${storage.endpoint.replace(/\/+$/, '')}/${storage.container}`
    }
  })()
  return location.slice(0, MAX_EXPORT_LOCATION_UNITS)
}

export function isExportTickEvent(event: unknown): boolean {
  if (typeof event !== 'object' || event === null || Array.isArray(event)) return false
  const keys = Object.keys(event)
  return keys.length === 1 && keys[0] === 'ayumi' && (event as { ayumi: unknown }).ayumi === 'export-tick'
}

async function runWorker(
  config: ExportWorkerConfig,
  exportStorage: ExportStorageConfig,
  logger: Logger,
  options: ExportRunOptions,
): Promise<ExportRunSummary> {
  const clock = options.clock ?? systemClock
  const random = options.random ?? systemRandom
  const store = await openStore(config, { clock })
  let objects: ObjectStore | null = null
  try {
    objects = await openObjectStore({ objectStorage: exportStorage, region: config.region }, { random })
    if (objects === null) throw new TypeError('the export store did not open')
    const worker = createExportWorker({
      store,
      objects,
      clock,
      random,
      logger,
      sleep: options.sleep ?? sleep,
      readBytesPerSecond: config.readBytesPerSecond,
      eventRetentionDays: config.eventRetentionDays,
      location: exportLocation(exportStorage),
    })
    return await worker.run()
  } finally {
    await Promise.all([store.close(), objects?.close()])
  }
}

// Start-up failures throw; a failed run is logged and reported as not ok.
export async function runExport(
  variables: NodeJS.ProcessEnv,
  options: ExportRunOptions = {},
): Promise<ExportRunResult> {
  const config = loadExportWorkerConfig(variables)
  const logger = createLogger({
    level: config.logLevel,
    clock: options.clock ?? systemClock,
    sink: options.logSink ?? standardOutputSink,
  })
  if (!config.enabled || config.exportStorage === null) {
    logger.info('export_disabled')
    return { ok: true }
  }
  try {
    return { ok: true, ...(await runWorker(config, config.exportStorage, logger, options)) }
  } catch (error) {
    logger.error('export_run_failed', describeError(error))
    return { ok: false }
  }
}
