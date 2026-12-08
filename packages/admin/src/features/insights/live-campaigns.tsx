import {
  campaignReportRowPageSchema,
  type ArmCounters,
  type CampaignReportRow,
  type CampaignStatus,
} from '@ayumi-cx/core'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { pageQuery, useApiClient, useCursorPager } from '../../api/index.js'
import { useViewport } from '../../app/header.js'
import { usePermissions } from '../../app/index.js'
import { interpolate, useFormatters, useMessages, type Formatters } from '../../i18n/index.js'
import { Badge, ErrorState, Icon, Pagination, RateBar, Skeleton, cx } from '../../ui/index.js'
import { insightMessages, type InsightText } from './messages.js'
import { campaignStatusLabel } from './status.js'

/** SPEC §13.1: a rate needs this many exposed profiles. */
export const MIN_PROFILES_FOR_RATE = 30
/** SPEC §13.1 and §11.2: the difference from the holdout needs this many exposed profiles in each group. */
export const MIN_PROFILES_FOR_DIFFERENCE = 100

export type HoldoutDifference =
  | { kind: 'no-holdout' }
  | { kind: 'no-impressions' }
  | { kind: 'holdout-short'; missing: number }
  | { kind: 'variants-short'; missing: number }
  | { kind: 'no-conversions' }
  | { kind: 'difference'; points: number; holdoutRate: number }

function conversionRate(counters: ArmCounters): number {
  return counters.exposedProfiles > 0 ? counters.conversions / counters.exposedProfiles : 0
}

export function holdoutDifference(row: CampaignReportRow): HoldoutDifference {
  const { variants, holdout } = row
  if (row.holdoutBasisPoints <= 0) return { kind: 'no-holdout' }
  if (variants.exposedProfiles + holdout.exposedProfiles === 0) return { kind: 'no-impressions' }
  if (holdout.exposedProfiles < MIN_PROFILES_FOR_DIFFERENCE) {
    return { kind: 'holdout-short', missing: MIN_PROFILES_FOR_DIFFERENCE - holdout.exposedProfiles }
  }
  if (variants.exposedProfiles < MIN_PROFILES_FOR_DIFFERENCE) {
    return { kind: 'variants-short', missing: MIN_PROFILES_FOR_DIFFERENCE - variants.exposedProfiles }
  }
  if (variants.conversions + holdout.conversions === 0) return { kind: 'no-conversions' }
  const holdoutRate = conversionRate(holdout)
  return { kind: 'difference', points: (conversionRate(variants) - holdoutRate) * 100, holdoutRate }
}

function signedPoints(points: number, format: Formatters): string {
  const rounded = Math.round(points * 10) / 10
  const magnitude = format.number(Math.abs(rounded), 1)
  const fixed = magnitude.includes('.') ? magnitude : `${magnitude}.0`
  if (rounded > 0) return `+${fixed}`
  return rounded < 0 ? `−${fixed}` : fixed
}

function DifferenceCell({ row }: { row: CampaignReportRow }) {
  const messages = useMessages(insightMessages)
  const format = useFormatters()
  const result = holdoutDifference(row)
  const quiet = (text: string) => <span className="text-[13px] leading-5 text-muted">{text}</span>
  switch (result.kind) {
    case 'no-holdout':
      return quiet(messages.dashboardHoldoutNone)
    case 'no-impressions':
      return quiet(messages.dashboardNoImpressions)
    case 'holdout-short':
      return quiet(interpolate(messages.dashboardHoldoutMore, { count: format.number(result.missing) }))
    case 'variants-short':
      return quiet(interpolate(messages.dashboardVariantsMore, { count: format.number(result.missing) }))
    case 'no-conversions':
      return quiet(messages.dashboardNoConversions)
    case 'difference':
      return <DifferenceValue points={result.points} holdoutRate={result.holdoutRate} />
  }
}

function DifferenceValue({ points, holdoutRate }: { points: number; holdoutRate: number }) {
  const messages = useMessages(insightMessages)
  const format = useFormatters()
  const text = signedPoints(points, format)
  const up = text.startsWith('+')
  const down = text.startsWith('−')
  return (
    <span className="flex flex-col">
      <span
        className={cx(
          'inline-flex items-center gap-1 text-sm leading-5 font-semibold tabular-nums',
          up && 'text-success',
          down && 'text-danger',
          !up && !down && 'text-ink',
        )}
      >
        {up || down ? <Icon name={up ? 'up' : 'down'} size={12} /> : null}
        {interpolate(messages.dashboardPoints, { value: text })}
      </span>
      <span className="text-xs leading-4 text-muted tabular-nums">
        {interpolate(messages.dashboardHoldoutRate, { rate: format.percent(holdoutRate, 1) })}
      </span>
    </span>
  )
}

function RateCell({ part, exposed, label }: { part: number; exposed: number; label: string }) {
  const messages = useMessages(insightMessages)
  const format = useFormatters()
  if (exposed < MIN_PROFILES_FOR_RATE) {
    return (
      <span className="text-[13px] leading-5 text-muted">
        {interpolate(messages.dashboardRateLater, {
          count: format.number(exposed),
          min: MIN_PROFILES_FOR_RATE,
        })}
      </span>
    )
  }
  return (
    <span className="flex flex-col gap-1">
      <span className="text-sm leading-5 font-semibold text-ink tabular-nums">
        <span className="sr-only">{label} </span>
        {format.percent(part / exposed, 1)}
      </span>
      <RateBar ratio={part / exposed} />
    </span>
  )
}

function StatusWord({ status, messages }: { status: CampaignStatus; messages: InsightText }) {
  return (
    <span className="inline-flex items-center gap-2 text-[13px] leading-5 text-ink">
      {status === 'paused' ? (
        <Icon name="pause" size={12} className="text-warning" />
      ) : (
        <span aria-hidden="true" className="size-2 rounded-full bg-success" />
      )}
      {campaignStatusLabel(status, messages)}
    </span>
  )
}

function ExposureCell({ row }: { row: CampaignReportRow }) {
  const messages = useMessages(insightMessages)
  const format = useFormatters()
  return (
    <span className="flex flex-col">
      <span className="text-sm leading-5 font-semibold text-ink tabular-nums">
        {format.number(row.variants.exposedProfiles)}
      </span>
      <span className="text-xs leading-4 text-muted tabular-nums">
        {row.holdoutBasisPoints > 0
          ? interpolate(messages.dashboardHoldoutCount, { count: format.number(row.holdout.exposedProfiles) })
          : messages.dashboardHoldoutAbsent}
      </span>
    </span>
  )
}

function CampaignName({ row }: { row: CampaignReportRow }) {
  const messages = useMessages(insightMessages)
  const format = useFormatters()
  return (
    <span className="flex min-w-0 flex-col">
      <span className="text-sm leading-5 font-semibold text-ink">{row.name}</span>
      <span className="text-xs leading-4 font-normal text-muted">
        {interpolate(messages.reportRevision, { revision: row.revision })} ·{' '}
        {interpolate(messages.reportRevisionOpen, { from: format.date(row.startedAt) })}
      </span>
    </span>
  )
}

function ReportLink({ row }: { row: CampaignReportRow }) {
  const messages = useMessages(insightMessages)
  return (
    <Link
      to={`/reports/${row.campaignId}`}
      aria-label={interpolate(messages.dashboardLiveReport, { name: row.name })}
      className="inline-flex min-h-6 items-center gap-1 text-[13px] whitespace-nowrap text-muted hover:text-ink max-md:min-h-11"
    >
      {messages.dashboardLiveReportShort}
      <span aria-hidden="true">›</span>
    </Link>
  )
}

const HEAD = 'h-9 px-4 text-left text-xs leading-4 font-normal whitespace-nowrap text-muted'
const CELL = 'h-[54px] px-4 py-2 align-middle'

function LiveTable({ rows, caption }: { rows: readonly CampaignReportRow[]; caption: string }) {
  const messages = useMessages(insightMessages)
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b border-line">
          <tr>
            <th scope="col" className={HEAD}>
              {messages.dashboardLiveCampaign}
            </th>
            <th scope="col" className={HEAD}>
              {messages.segmentUsageStatus}
            </th>
            <th scope="col" className={cx(HEAD, 'text-right')}>
              {messages.dashboardLiveExposure}
            </th>
            <th scope="col" className={HEAD}>
              {messages.dashboardLiveClickRate}
            </th>
            <th scope="col" className={HEAD}>
              {messages.dashboardLiveConversionRate}
            </th>
            <th scope="col" className={HEAD}>
              {messages.dashboardLiveDifference}
            </th>
            <th scope="col" className={HEAD}>
              <span className="sr-only">{messages.dashboardLiveReportShort}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.campaignId} className="border-t border-line first:border-t-0 hover:bg-canvas">
              <th scope="row" className={cx(CELL, 'text-left')}>
                <CampaignName row={row} />
              </th>
              <td className={CELL}>
                <StatusWord status={row.status} messages={messages} />
              </td>
              <td className={cx(CELL, 'text-right')}>
                <ExposureCell row={row} />
              </td>
              <td className={CELL}>
                <RateCell
                  part={row.variants.clickedProfiles}
                  exposed={row.variants.exposedProfiles}
                  label={messages.dashboardLiveClickRate}
                />
              </td>
              <td className={CELL}>
                <RateCell
                  part={row.variants.conversions}
                  exposed={row.variants.exposedProfiles}
                  label={messages.dashboardLiveConversionRate}
                />
              </td>
              <td className={CELL}>
                <DifferenceCell row={row} />
              </td>
              <td className={cx(CELL, 'text-right')}>
                <ReportLink row={row} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <p className="text-xs leading-4 text-muted">{label}</p>
      {children}
    </div>
  )
}

function LiveCards({ rows, caption }: { rows: readonly CampaignReportRow[]; caption: string }) {
  const messages = useMessages(insightMessages)
  return (
    <ul aria-label={caption} className="flex flex-col">
      {rows.map((row) => (
        <li key={row.campaignId} className="flex flex-col gap-3 border-t border-line px-4 py-4">
          <CampaignName row={row} />
          <StatusWord status={row.status} messages={messages} />
          <Labelled label={messages.dashboardLiveExposure}>
            <ExposureCell row={row} />
          </Labelled>
          <div className="grid grid-cols-2 gap-3">
            <Labelled label={messages.dashboardLiveClickRate}>
              <RateCell
                part={row.variants.clickedProfiles}
                exposed={row.variants.exposedProfiles}
                label={messages.dashboardLiveClickRate}
              />
            </Labelled>
            <Labelled label={messages.dashboardLiveConversionRate}>
              <RateCell
                part={row.variants.conversions}
                exposed={row.variants.exposedProfiles}
                label={messages.dashboardLiveConversionRate}
              />
            </Labelled>
          </div>
          <Labelled label={messages.dashboardLiveDifference}>
            <DifferenceCell row={row} />
          </Labelled>
          <ReportLink row={row} />
        </li>
      ))}
    </ul>
  )
}

export function LiveCampaigns() {
  const messages = useMessages(insightMessages)
  const client = useApiClient()
  const pager = useCursorPager()
  const { can } = usePermissions()
  const narrow = useViewport() === 'narrow'
  const rows = useQuery({
    queryKey: ['analytics', 'campaigns', pager.cursor],
    queryFn: ({ signal }) =>
      client.get('/analytics/campaigns', campaignReportRowPageSchema, {
        query: pageQuery(pager.cursor),
        signal,
      }),
    placeholderData: keepPreviousData,
  })
  return (
    <section aria-labelledby="live-campaigns-title" className="rounded-[10px] border border-line bg-raised">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id="live-campaigns-title" className="text-sm leading-5 font-semibold text-ink">
            {messages.dashboardLiveTitle}
          </h2>
          <Badge>{messages.reportApproximate}</Badge>
          <p className="text-[13px] leading-5 text-muted">{messages.dashboardLiveNote}</p>
        </div>
        {can('campaign:read') ? (
          <Link
            to="/campaigns"
            className="inline-flex min-h-6 items-center gap-1 text-[13px] text-muted hover:text-ink max-md:min-h-11"
          >
            {messages.dashboardLiveAll}
            <span aria-hidden="true">›</span>
          </Link>
        ) : null}
      </div>
      {rows.isPending ? (
        <div className="px-4 pb-4">
          <Skeleton lines={3} />
        </div>
      ) : rows.isError ? (
        <div className="px-4 pb-4">
          <ErrorState
            error={rows.error}
            onRetry={() => {
              void rows.refetch()
            }}
          />
        </div>
      ) : rows.data.items.length === 0 && pager.pageIndex === 0 ? (
        <p className="px-4 pb-4 text-sm text-muted">{messages.dashboardLiveEmpty}</p>
      ) : (
        <>
          {narrow ? (
            <LiveCards rows={rows.data.items} caption={messages.dashboardLiveTitle} />
          ) : (
            <LiveTable rows={rows.data.items} caption={messages.dashboardLiveTitle} />
          )}
          <div className="px-4 pb-2">
            <Pagination
              pageIndex={pager.pageIndex}
              hasPrevious={pager.hasPrevious}
              hasNext={rows.data.nextCursor !== null}
              busy={rows.isFetching}
              onPrevious={pager.previous}
              onNext={() => {
                pager.next(rows.data.nextCursor)
              }}
            />
          </div>
        </>
      )}
    </section>
  )
}
