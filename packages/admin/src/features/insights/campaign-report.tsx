import {
  campaignIdSchema,
  campaignReportSchema,
  type ArmCounters,
  type CampaignReport,
  type CampaignReportArm,
} from '@ayumi-cx/core'
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { apiPath, useApiClient } from '../../api/index.js'
import { useBreadcrumbTitle } from '../../app/index.js'
import { interpolate, useFormatters, useMessages, type Formatters } from '../../i18n/index.js'
import {
  Badge,
  Button,
  Card,
  DataTable,
  DateRangePicker,
  EmptyState,
  ErrorState,
  Notice,
  PageHeader,
  Select,
  Skeleton,
  describeError,
  lastDays,
  uiMessages,
  type Column,
  type DateRange,
} from '../../ui/index.js'
import { LineChart } from './charts.js'
import { safeFileName, saveTextFile } from './download.js'
import { insightMessages, type InsightText } from './messages.js'
import {
  formatAllocation,
  formatLift,
  formatPValue,
  formatRate,
  metricRate,
  reportVerdict,
} from './report-format.js'

type Messages = InsightText
type CounterKey = keyof ArmCounters

const REPORT_DAYS = 30
const CSV_TYPE = 'text/csv'
const COUNTER_KEYS: readonly CounterKey[] = [
  'exposedProfiles',
  'clickedProfiles',
  'conversions',
  'exposures',
  'impressions',
  'clicks',
  'dismissals',
]

function counterLabel(key: CounterKey, messages: Messages): string {
  const labels: Record<CounterKey, string> = {
    exposures: messages.counterExposures,
    impressions: messages.counterImpressions,
    clicks: messages.counterClicks,
    dismissals: messages.counterDismissals,
    conversions: messages.counterConversions,
    exposedProfiles: messages.counterExposedProfiles,
    clickedProfiles: messages.counterClickedProfiles,
  }
  return labels[key]
}

const INTERVAL_WIDTH = 36
const INTERVAL_HEIGHT = 10
const TRACK_Y = 5

function IntervalBar({ rate, max }: { rate: NonNullable<CampaignReportArm['clickRate']>; max: number }) {
  const scale = (value: number) => (max > 0 ? Math.min(1, value / max) * INTERVAL_WIDTH : 0)
  const low = scale(rate.low)
  const high = Math.max(scale(rate.high), low + 1)
  return (
    <svg
      aria-hidden="true"
      width={INTERVAL_WIDTH}
      height={INTERVAL_HEIGHT}
      viewBox={`0 0 ${String(INTERVAL_WIDTH)} ${String(INTERVAL_HEIGHT)}`}
      className="block shrink-0"
    >
      <rect y={TRACK_Y - 1} width={INTERVAL_WIDTH} height="2" rx="1" className="fill-interval-track" />
      <rect x={low} y={TRACK_Y - 2} width={high - low} height="4" rx="2" className="fill-interval-band" />
      <rect x={Math.max(0, scale(rate.value) - 1)} y="1" width="2" height="8" rx="1" className="fill-ink" />
    </svg>
  )
}

function RateCell({
  rate,
  max,
  format,
  messages,
}: {
  rate: CampaignReportArm['clickRate']
  max: number
  format: Formatters
  messages: Messages
}) {
  const text = formatRate(rate, format)
  return (
    <span className="relative flex items-center justify-end gap-2 whitespace-nowrap">
      {rate ? <IntervalBar rate={rate} max={max} /> : null}
      <span className="min-w-10 text-right tabular-nums">{text.value}</span>
      {rate && text.interval ? (
        <span className="sr-only">{interpolate(messages.reportInterval, { range: text.interval })}</span>
      ) : null}
    </span>
  )
}

// The name may break only before an opening parenthesis, never inside a word.
function WholeWords({ text }: { text: string }) {
  return (
    <span>
      {text.split(/(?=\()/).map((part, index) => (
        <span key={index} className="whitespace-nowrap">
          {part}
        </span>
      ))}
    </span>
  )
}

function armColumns(
  report: CampaignReport,
  format: Formatters,
  messages: Messages,
): Column<CampaignReportArm>[] {
  const clickMax = Math.max(...report.arms.map((arm) => arm.clickRate?.high ?? 0))
  const conversionMax = Math.max(...report.arms.map((arm) => arm.conversionRate?.high ?? 0))
  return [
    {
      id: 'arm',
      header: messages.reportArm,
      rowHeader: true,
      cell: (arm) => (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {arm.kind === 'holdout' ? <WholeWords text={messages.reportHoldout} /> : arm.name}
          {report.baseline === arm.arm ? <Badge>{messages.reportBaseline}</Badge> : null}
        </span>
      ),
    },
    {
      id: 'allocation',
      header: messages.reportAllocation,
      align: 'end',
      cell: (arm) => formatAllocation(arm.allocation, format),
    },
    {
      id: 'exposed',
      header: messages.counterExposedProfiles,
      align: 'end',
      cell: (arm) => format.number(arm.totals.exposedProfiles),
    },
    {
      id: 'clicked',
      header: messages.counterClickedProfiles,
      align: 'end',
      cell: (arm) => format.number(arm.totals.clickedProfiles),
    },
    {
      id: 'conversions',
      header: messages.counterConversions,
      align: 'end',
      cell: (arm) => format.number(arm.totals.conversions),
    },
    {
      id: 'clickRate',
      header: messages.reportClickRate,
      align: 'end',
      cell: (arm) => <RateCell rate={arm.clickRate} max={clickMax} format={format} messages={messages} />,
    },
    {
      id: 'conversionRate',
      header: messages.reportConversionRate,
      align: 'end',
      cell: (arm) => (
        <RateCell rate={arm.conversionRate} max={conversionMax} format={format} messages={messages} />
      ),
    },
    { id: 'lift', header: messages.reportLift, align: 'end', cell: (arm) => formatLift(arm.lift, format) },
    {
      id: 'pValue',
      header: messages.reportPValue,
      align: 'end',
      cell: (arm) => formatPValue(arm.pValue, format),
    },
    {
      id: 'significant',
      header: messages.reportSignificant,
      cell: (arm) =>
        report.baseline === arm.arm ? (
          messages.reportNotApplicable
        ) : arm.significant ? (
          <Badge tone="success">{messages.reportSignificantYes}</Badge>
        ) : (
          messages.reportSignificantNo
        ),
    },
  ]
}

function DailyChart({
  report,
  format,
  messages,
}: {
  report: CampaignReport
  format: Formatters
  messages: Messages
}) {
  const [counter, setCounter] = useState<CounterKey>(
    report.metric === 'conversion' ? 'conversions' : 'clickedProfiles',
  )
  const series = report.arms.map((arm) => ({
    id: arm.arm,
    label: arm.kind === 'holdout' ? messages.reportHoldout : arm.name,
    values: report.daily.map((day) =>
      Object.hasOwn(day.arms, arm.arm) ? (day.arms[arm.arm]?.[counter] ?? 0) : 0,
    ),
  }))
  return (
    <Card title={messages.reportDailyTitle}>
      <label className="mb-3 flex max-w-xs flex-col gap-1 text-sm text-ink">
        {messages.reportDailyCounter}
        <Select<CounterKey>
          value={counter}
          onValueChange={setCounter}
          options={COUNTER_KEYS.map((key) => ({ value: key, label: counterLabel(key, messages) }))}
        />
      </label>
      <LineChart
        title={interpolate(messages.reportDailyChart, { counter: counterLabel(counter, messages) })}
        categories={report.daily.map((day) => format.day(day.day))}
        series={series}
        formatValue={(value) => format.number(value)}
      />
    </Card>
  )
}

function Verdict({
  report,
  format,
  messages,
}: {
  report: CampaignReport
  format: Formatters
  messages: Messages
}) {
  const verdict = reportVerdict(report)
  const nameOf = (arm: CampaignReportArm) => (arm.kind === 'holdout' ? messages.reportHoldout : arm.name)
  const text =
    verdict.kind === 'alone'
      ? messages.reportVerdictAlone
      : verdict.kind === 'unclear'
        ? interpolate(messages.reportVerdictUnclear, { baseline: nameOf(verdict.baseline) })
        : interpolate(verdict.higher ? messages.reportVerdictHigher : messages.reportVerdictLower, {
            name: nameOf(verdict.arm),
            baseline: nameOf(verdict.baseline),
            metric: report.metric === 'conversion' ? messages.reportConversionRate : messages.reportClickRate,
            value: formatRate(metricRate(verdict.arm, report.metric), format).value,
            range: formatRate(metricRate(verdict.arm, report.metric), format).interval ?? '',
            lift: formatLift(verdict.arm.lift, format),
          })
  return <p className="text-base leading-6 font-semibold text-ink">{text}</p>
}

function revisionLabel(
  report: CampaignReport,
  revision: CampaignReport['revisions'][number],
  format: Formatters,
  messages: Messages,
) {
  const period = revision.endedAt
    ? interpolate(messages.reportRevisionClosed, {
        from: format.date(revision.startedAt),
        to: format.date(revision.endedAt),
      })
    : interpolate(messages.reportRevisionOpen, { from: format.date(revision.startedAt) })
  const newest = report.revisions.every((other) => other.revision <= revision.revision)
  return `${interpolate(messages.reportRevision, { revision: revision.revision })} · ${period}${newest ? ` · ${messages.reportRevisionNewest}` : ''}`
}

function useCsvDownload(campaignId: string, query: Record<string, string | number | undefined>) {
  const client = useApiClient()
  return useMutation({
    mutationFn: async () => {
      const response = await client.getText(apiPath`/analytics/campaigns/${campaignId}`, CSV_TYPE, {
        query: { ...query, format: 'csv' },
      })
      if (!response.contentType.toLowerCase().startsWith(CSV_TYPE))
        throw new TypeError('unexpected content type')
      saveTextFile(safeFileName(response.fileName, 'campaign-report.csv'), response.text, CSV_TYPE)
    },
  })
}

function ReportBody({ campaignId }: { campaignId: string }) {
  const messages = useMessages(insightMessages)
  const ui = useMessages(uiMessages)
  const format = useFormatters()
  const client = useApiClient()
  const [range, setRange] = useState<DateRange>(() => lastDays(format.today(), REPORT_DAYS))
  const [revision, setRevision] = useState<number | undefined>(undefined)
  const query = { revision, from: range.from, to: range.to }
  const report = useQuery({
    queryKey: ['analytics', 'campaign', campaignId, revision ?? 'newest', range.from, range.to],
    queryFn: ({ signal }) =>
      client.get(apiPath`/analytics/campaigns/${campaignId}`, campaignReportSchema, { query, signal }),
    placeholderData: keepPreviousData,
  })
  const csv = useCsvDownload(campaignId, query)
  useBreadcrumbTitle(report.data?.name)

  if (report.isPending) return <Skeleton lines={6} label={ui.loading} />
  if (report.isError)
    return (
      <>
        <PageHeader title={messages.reportTitle} />
        <ErrorState
          error={report.error}
          onRetry={() => {
            void report.refetch()
          }}
        />
      </>
    )
  const data = report.data
  const metricName = data.metric === 'conversion' ? messages.reportConversionRate : messages.reportClickRate
  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {data.name}
            <Badge tone="warning">{messages.reportApproximate}</Badge>
          </span>
        }
        description={interpolate(messages.reportDescription, { metric: metricName })}
        actions={
          <Button
            loading={csv.isPending}
            onClick={() => {
              csv.mutate()
            }}
          >
            {messages.reportDownloadCsv}
          </Button>
        }
      />
      {csv.isError ? (
        <div className="mb-4">
          <Notice tone="danger" title={messages.reportCsvFailed} urgent>
            {describeError(csv.error, ui)}
          </Notice>
        </div>
      ) : null}
      <div className="mb-6 flex flex-col gap-1">
        <Verdict report={data} format={format} messages={messages} />
        <p className="text-xs leading-4 text-muted">{messages.reportApproximateBody}</p>
      </div>
      <div className="mb-4 flex flex-wrap items-end gap-4">
        <label className="flex min-w-64 flex-col gap-1 text-sm text-ink">
          {messages.reportRevisionLabel}
          <Select<string>
            value={String(data.revision)}
            onValueChange={(value) => setRevision(Number(value))}
            options={[...data.revisions]
              .sort((a, b) => b.revision - a.revision)
              .map((entry) => ({
                value: String(entry.revision),
                label: revisionLabel(data, entry, format, messages),
              }))}
          />
        </label>
        <DateRangePicker
          label={messages.reportRange}
          value={range}
          onChange={setRange}
          max={format.today()}
        />
      </div>
      <div className="flex flex-col gap-4">
        <Card title={messages.reportArmsTitle}>
          {data.arms.length === 0 ? (
            <EmptyState title={messages.reportNoArms} />
          ) : (
            <div className="[&_td]:px-2.5 [&_th]:px-2.5">
              <DataTable<CampaignReportArm>
                caption={interpolate(messages.reportArmsCaption, { revision: data.revision })}
                captionHidden
                dense
                columns={armColumns(data, format, messages)}
                rows={data.arms}
                rowKey={(arm) => arm.arm}
              />
            </div>
          )}
          <p className="mt-2 text-xs text-muted">{messages.reportSignificanceRule}</p>
        </Card>
        <DailyChart
          key={`${String(data.revision)}-${data.metric}`}
          report={data}
          format={format}
          messages={messages}
        />
      </div>
    </>
  )
}

export function CampaignReportScreen() {
  const messages = useMessages(insightMessages)
  const { campaignId } = useParams()
  const parsed = campaignIdSchema.safeParse(campaignId)
  if (!parsed.success) {
    return (
      <>
        <PageHeader title={messages.reportTitle} />
        <EmptyState title={messages.reportUnknown} />
      </>
    )
  }
  return <ReportBody key={parsed.data} campaignId={parsed.data} />
}
