import { exportStatusSchema, type ExportRange, type ExportStatus } from '@ayumi-cx/core'
import { useQuery } from '@tanstack/react-query'
import { useApiClient, type ApiClient } from '../../api/index.js'
import { interpolate, useFormatters, useMessages, type Formatters } from '../../i18n/index.js'
import { ErrorState, Notice, Skeleton } from '../../ui/index.js'
import { operationsMessages } from './messages.js'
import { Section } from './shared.js'

export const EXPORT_STATUS_QUERY_KEY = ['operations', 'export-status'] as const
export const EXPORT_DELAY_WARNING_HOURS = 3
const HOUR_MS = 60 * 60 * 1000

type Text = ReturnType<typeof useMessages<(typeof operationsMessages)['en']>>

export function readExportStatus(client: ApiClient, signal?: AbortSignal): Promise<ExportStatus> {
  return client.get('/export/status', exportStatusSchema, signal ? { signal } : {})
}

export function exportDelayHours(exportedThrough: string | undefined, now: number): number | null {
  if (exportedThrough === undefined) return null
  const hours = Math.floor((now - Date.parse(exportedThrough)) / HOUR_MS)
  return hours >= EXPORT_DELAY_WARNING_HOURS ? hours : null
}

function rangeText(template: string, range: ExportRange, format: Formatters): string {
  return interpolate(template, { from: format.dateTime(range.from), to: format.dateTime(range.to) })
}

function ExportWarnings({ status, now }: { status: ExportStatus; now: number }) {
  const m = useMessages(operationsMessages)
  const format = useFormatters()
  const delay = exportDelayHours(status.exportedThrough, now)
  const neverSince = status.exportedThrough === undefined ? exportDelayHours(status.startedAt, now) : null
  return (
    <>
      {status.problem === 'erasure_backlog' ? (
        <Notice tone="danger" title={m.exportBacklogTitle}>
          {status.exportedThrough === undefined
            ? m.exportBacklog
            : interpolate(m.exportBacklogFrom, { time: format.dateTime(status.exportedThrough) })}
        </Notice>
      ) : null}
      {status.missedErasures.map((range) => (
        <Notice key={`erasures-${range.from}`} tone="danger">
          {rangeText(m.exportMissedErasures, range, format)}
        </Notice>
      ))}
      {status.missed.map((range) => (
        <Notice key={`events-${range.from}`} tone="warning">
          {rangeText(m.exportMissed, range, format)}
        </Notice>
      ))}
      {delay === null ? null : (
        <Notice tone="warning">{interpolate(m.exportDelayed, { hours: format.number(delay) })}</Notice>
      )}
      {neverSince === null ? null : (
        <Notice tone="warning">
          {interpolate(m.exportNeverDelayed, { hours: format.number(neverSince) })}
        </Notice>
      )}
    </>
  )
}

function lastRunText(status: ExportStatus, m: Text, format: Formatters): string | null {
  if (status.lastRunAt === undefined || status.lastRunRows === undefined) return null
  return interpolate(m.exportLastRun, {
    time: format.dateTime(status.lastRunAt),
    rows: format.number(status.lastRunRows),
  })
}

function ConfiguredExport({ status, now }: { status: ExportStatus; now: number }) {
  const m = useMessages(operationsMessages)
  const format = useFormatters()
  const lastRun = lastRunText(status, m, format)
  return (
    <div className="flex flex-col gap-3 text-sm">
      <ExportWarnings status={status} now={now} />
      <p>
        {status.location === undefined
          ? m.exportTargetUnknown
          : interpolate(m.exportTarget, { location: status.location })}
      </p>
      <p>
        {status.exportedThrough === undefined
          ? m.exportNever
          : interpolate(m.exportedThrough, { time: format.dateTime(status.exportedThrough) })}
      </p>
      {lastRun === null ? null : <p className="text-muted">{lastRun}</p>}
      {status.retentionDays === undefined ? null : (
        <p>{interpolate(m.exportRetention, { days: format.number(status.retentionDays) })}</p>
      )}
      <p className="text-muted">{m.exportPrivacy}</p>
      <p className="text-muted">{m.exportLimits}</p>
    </div>
  )
}

export function ExportSection({ now = Date.now }: { now?: () => number }) {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const query = useQuery({
    queryKey: EXPORT_STATUS_QUERY_KEY,
    queryFn: ({ signal }) => readExportStatus(client, signal),
  })
  let body
  if (query.isPending) body = <Skeleton lines={2} label={m.exportTitle} />
  else if (query.isError) {
    body = (
      <ErrorState
        error={query.error}
        onRetry={() => {
          void query.refetch()
        }}
      />
    )
  } else if (!query.data.configured) body = <p className="text-sm text-muted">{m.exportOff}</p>
  else body = <ConfiguredExport status={query.data} now={now()} />
  return (
    <Section id="settings-export" title={m.exportTitle} description={m.exportIntro}>
      {body}
    </Section>
  )
}
