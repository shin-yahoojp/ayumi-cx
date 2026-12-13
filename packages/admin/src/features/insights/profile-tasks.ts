import type {
  DeviceRecord,
  Profile,
  ProfileEraseResponse,
  ProfileExportPage,
  StoredEvent,
} from '@ayumi-cx/core'

export const MAX_TASK_PAGES = 10_000

export class TaskProtocolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskProtocolError'
  }
}

export interface ProfileExportDocument {
  format: 'ayumi-profile-export'
  version: 1
  emailSubscription?: ProfileExportPage['emailSubscription']
  exportedAt: string
  profile: Profile | null
  devices: DeviceRecord[]
  events: StoredEvent[]
}

export interface ExportProgress {
  pages: number
  events: number
}

export async function collectExport(
  fetchPage: (cursor: string | null, signal?: AbortSignal) => Promise<ProfileExportPage>,
  options: { signal?: AbortSignal; now: () => Date; onProgress?: (progress: ExportProgress) => void },
): Promise<ProfileExportDocument> {
  const devices = new Map<string, DeviceRecord>()
  const events: StoredEvent[] = []
  const seen = new Set<string>()
  let emailSubscription: ProfileExportPage['emailSubscription']
  let profile: Profile | null = null
  let cursor: string | null = null
  for (let pages = 1; pages <= MAX_TASK_PAGES; pages += 1) {
    options.signal?.throwIfAborted()
    const page: ProfileExportPage = await fetchPage(cursor, options.signal)
    emailSubscription ??= page.emailSubscription
    profile ??= page.profile ?? null
    for (const device of page.devices ?? []) devices.set(device.visitorId, device)
    events.push(...page.events)
    options.onProgress?.({ pages, events: events.length })
    if (page.nextCursor === null) {
      return {
        format: 'ayumi-profile-export',
        version: 1,
        exportedAt: options.now().toISOString(),
        profile,
        ...(emailSubscription ? { emailSubscription } : {}),
        devices: [...devices.values()],
        events,
      }
    }
    if (seen.has(page.nextCursor)) throw new TaskProtocolError('the export repeated a cursor')
    seen.add(page.nextCursor)
    cursor = page.nextCursor
  }
  throw new TaskProtocolError('the export did not finish within the page limit')
}

export interface ErasureProgress {
  cursor: string | null
  erased: number
  pages: number
  done: boolean
}

export const ERASURE_START: ErasureProgress = { cursor: null, erased: 0, pages: 0, done: false }

export async function runErasure(
  erasePage: (cursor: string | null, signal?: AbortSignal) => Promise<ProfileEraseResponse>,
  start: ErasureProgress,
  options: { signal?: AbortSignal; onProgress: (progress: ErasureProgress) => void },
): Promise<ErasureProgress> {
  let progress = start
  let previousCursor: string | null = null
  while (!progress.done) {
    if (progress.pages - start.pages >= MAX_TASK_PAGES)
      throw new TaskProtocolError('the erasure did not finish within the page limit')
    options.signal?.throwIfAborted()
    const page = await erasePage(progress.cursor, options.signal)
    if (!page.done && page.cursor === null)
      throw new TaskProtocolError('the erasure stopped without a cursor')
    if (!page.done && page.cursor === previousCursor && page.erased === 0)
      throw new TaskProtocolError('the erasure made no progress')
    previousCursor = page.cursor
    progress = {
      cursor: page.done ? null : page.cursor,
      erased: progress.erased + page.erased,
      pages: progress.pages + 1,
      done: page.done,
    }
    options.onProgress(progress)
  }
  return progress
}
