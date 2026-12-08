import { dateSpanDays, overviewResponseSchema, type OverviewResponse } from '@ayumi-cx/core'
import { keepPreviousData, useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { useApiClient } from '../../api/index.js'
import { useViewport } from '../../app/header.js'
import { usePermissions } from '../../app/index.js'
import {
  interpolate,
  parseCalendarDay,
  useFormatters,
  useLanguage,
  useMessages,
  type Formatters,
  type Language,
} from '../../i18n/index.js'
import {
  Checkbox,
  DateRangePicker,
  EmptyState,
  ErrorState,
  Icon,
  PageHeader,
  Segmented,
  Skeleton,
  addDays,
  cx,
  lastDays,
  type DateRange,
} from '../../ui/index.js'
import { changeRatio } from './chart-scale.js'
import { BarChart, LineChart, type ChartSeries } from './charts.js'
import { GettingStarted, useChecklist } from './getting-started.js'
import { LiveCampaigns } from './live-campaigns.js'
import { insightMessages, type InsightText } from './messages.js'

const PRESET_DAYS = [7, 30, 90] as const
const OTHER_EVENTS = '_other'
const MEASURES = ['events', 'sessions', 'newProfiles'] as const

type Preset = '7' | '30' | '90' | 'custom'
type Measure = (typeof MEASURES)[number]
type Day = OverviewResponse['days'][number]

function localeOf(language: Language): string {
  return language === 'ja' ? 'ja-JP' : 'en-US'
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0)
}

function totalOf(overview: OverviewResponse, measure: Measure): number {
  return sum(overview.days.map((day) => day[measure]))
}

function rangeLength(range: DateRange): number {
  return dateSpanDays(range.from, range.to) + 1
}

export function precedingRange(range: DateRange): DateRange {
  const days = rangeLength(range)
  return { from: addDays(range.from, -days), to: addDays(range.from, -1) }
}

function rangeWords(range: DateRange, language: Language): string {
  const from = parseCalendarDay(range.from)
  const to = parseCalendarDay(range.to)
  if (!from || !to) return `${range.from} – ${range.to}`
  const formatter = new Intl.DateTimeFormat(localeOf(language), {
    year: from.getUTCFullYear() === to.getUTCFullYear() ? undefined : 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
    timeZone: 'UTC',
  })
  return `${formatter.format(from)} – ${formatter.format(to)}`
}

function dayLabels(days: readonly Day[], language: Language): string[] {
  const formatter = new Intl.DateTimeFormat(localeOf(language), {
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    timeZone: 'UTC',
  })
  return days.map((entry) => {
    const date = parseCalendarDay(entry.day)
    return date ? formatter.format(date) : entry.day
  })
}

function useOverview(range: DateRange, enabled: boolean): UseQueryResult<OverviewResponse> {
  const client = useApiClient()
  return useQuery({
    queryKey: ['analytics', 'overview', range.from, range.to],
    queryFn: ({ signal }) =>
      client.get('/analytics/overview', overviewResponseSchema, {
        query: { from: range.from, to: range.to },
        signal,
      }),
    placeholderData: keepPreviousData,
    enabled,
  })
}

interface Comparison {
  enabled: boolean
  days: number
  updating: boolean
  requestedDays: number
  previous: UseQueryResult<OverviewResponse>
}

function signedPercent(ratio: number, format: Formatters): string {
  const text = format.percent(Math.abs(ratio), 1)
  if (ratio > 0) return `+${text}`
  return ratio < 0 ? `−${text}` : text
}

function ChangeLine({
  current,
  measure,
  comparison,
}: {
  current: number
  measure: Measure
  comparison: Comparison
}) {
  const messages = useMessages(insightMessages)
  const format = useFormatters()
  const { days, previous } = comparison
  const quiet = (text: string) => <span className="text-muted">{text}</span>
  if (!comparison.enabled) return quiet(interpolate(messages.dashboardPeriodTotal, { days }))
  if (previous.isPending || comparison.updating) {
    return quiet(interpolate(messages.dashboardPreviousLoading, { days: comparison.requestedDays }))
  }
  if (previous.isError) return quiet(interpolate(messages.dashboardPreviousFailed, { days }))
  const before = totalOf(previous.data, measure)
  const words = interpolate(messages.dashboardPreviousValue, { days, value: format.number(before) })
  const ratio = changeRatio(current, before)
  if (ratio === null) return quiet(words)
  const up = ratio > 0
  const down = ratio < 0
  return (
    <>
      <span
        className={cx(
          'inline-flex items-center gap-0.5 font-semibold',
          up && 'text-success',
          down && 'text-danger',
          !up && !down && 'text-ink',
        )}
      >
        {up || down ? <Icon name={up ? 'up' : 'down'} size={12} /> : null}
        {signedPercent(ratio, format)}
      </span>
      {quiet(words)}
    </>
  )
}

function Sparkline({ values }: { values: readonly number[] }) {
  const largest = Math.max(...values, 0)
  if (values.length < 2 || largest === 0) return null
  const step = 72 / (values.length - 1)
  const points = values
    .map((value, index) => `${(index * step).toFixed(1)},${(24 - (value / largest) * 22).toFixed(1)}`)
    .join(' ')
  return (
    <svg
      aria-hidden="true"
      width="72"
      height="26"
      viewBox="0 0 72 26"
      className="shrink-0 text-chart-ref max-md:hidden"
    >
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function measureLabel(measure: Measure, messages: InsightText): string {
  const labels: Record<Measure, string> = {
    events: messages.dashboardEvents,
    sessions: messages.dashboardSessions,
    newProfiles: messages.dashboardNewProfiles,
  }
  return labels[measure]
}

function chartTitle(measure: Measure, messages: InsightText): string {
  const titles: Record<Measure, string> = {
    events: messages.dashboardEventsChart,
    sessions: messages.dashboardSessionsChart,
    newProfiles: messages.dashboardProfilesChart,
  }
  return titles[measure]
}

function MeasureTabs({
  overview,
  selected,
  onSelect,
  panelId,
  baseId,
  comparison,
}: {
  overview: OverviewResponse
  selected: Measure
  onSelect: (measure: Measure) => void
  panelId: string
  baseId: string
  comparison: Comparison
}) {
  const messages = useMessages(insightMessages)
  const format = useFormatters()
  const buttons = useRef(new Map<Measure, HTMLButtonElement>())
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = MEASURES.indexOf(selected)
    const targets: Record<string, number> = {
      ArrowRight: (index + 1) % MEASURES.length,
      ArrowLeft: (index + MEASURES.length - 1) % MEASURES.length,
      Home: 0,
      End: MEASURES.length - 1,
    }
    if (!Object.hasOwn(targets, event.key)) return
    event.preventDefault()
    const next = MEASURES[targets[event.key] ?? 0] ?? 'events'
    onSelect(next)
    buttons.current.get(next)?.focus()
  }
  return (
    <div
      role="tablist"
      aria-label={messages.dashboardMeasures}
      onKeyDown={onKeyDown}
      className="grid divide-line max-md:divide-y md:grid-cols-[1.25fr_1fr_1fr] md:divide-x"
    >
      {MEASURES.map((measure) => {
        const active = measure === selected
        const total = totalOf(overview, measure)
        return (
          <button
            key={measure}
            ref={(element) => {
              if (element) buttons.current.set(measure, element)
              else buttons.current.delete(measure)
            }}
            type="button"
            role="tab"
            id={`${baseId}-${measure}`}
            aria-selected={active}
            aria-controls={panelId}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(measure)}
            className={cx(
              'flex min-w-0 items-end justify-between gap-3 px-4 py-4 text-left hover:bg-canvas',
              active &&
                'md:[box-shadow:inset_0_-2px_0_var(--ay-accent)] max-md:[box-shadow:inset_3px_0_0_var(--ay-accent)]',
            )}
          >
            <span className="flex min-w-0 flex-col">
              <span className={cx('text-[13px] leading-5', active ? 'font-semibold text-ink' : 'text-muted')}>
                {measureLabel(measure, messages)}
              </span>
              <span
                data-measure-value={measure}
                className={cx(
                  'font-semibold text-ink tabular-nums',
                  active
                    ? 'text-[40px] leading-[48px] md:text-[48px] md:leading-[56px]'
                    : 'text-[26px] leading-[34px]',
                )}
              >
                {format.number(total)}
              </span>
              <span className="flex flex-wrap items-center gap-x-2 text-xs leading-4 tabular-nums">
                <ChangeLine current={total} measure={measure} comparison={comparison} />
              </span>
            </span>
            {active ? null : <Sparkline values={overview.days.map((day) => day[measure])} />}
          </button>
        )
      })}
    </div>
  )
}

function measureSeries(
  measure: Measure,
  overview: OverviewResponse,
  previous: OverviewResponse | undefined,
  messages: InsightText,
  days: number,
): ChartSeries[] {
  const own =
    measure === 'newProfiles'
      ? [
          {
            id: 'active',
            label: messages.dashboardActiveProfiles,
            values: overview.days.map((day) => day.activeProfiles),
          },
          {
            id: 'new',
            label: messages.dashboardNewProfiles,
            values: overview.days.map((day) => day.newProfiles),
          },
        ]
      : [
          {
            id: measure,
            label: messages.dashboardThisPeriod,
            values: overview.days.map((day) => day[measure]),
          },
        ]
  if (!previous || previous.days.length !== overview.days.length) return own
  return [
    ...own,
    {
      id: 'previous',
      label: interpolate(messages.dashboardPrevious, { days }),
      values: previous.days.map((day) => day[measure]),
      reference: true,
    },
  ]
}

function TopEvents({ overview }: { overview: OverviewResponse }) {
  const messages = useMessages(insightMessages)
  const format = useFormatters()
  const entries = overview.topCustomEvents
  const kinds = entries.filter((entry) => entry.name !== OTHER_EVENTS).length
  const count = (value: number) => format.number(value)
  return (
    <section className="flex flex-col gap-3 rounded-[10px] border border-line bg-raised p-4">
      <BarChart
        title={messages.dashboardTopEvents}
        titleAs="h2"
        categories={entries.map((entry) =>
          entry.name === OTHER_EVENTS ? messages.dashboardOtherEvents : entry.name,
        )}
        series={[
          { id: 'count', label: messages.dashboardEvents, values: entries.map((entry) => entry.count) },
        ]}
        formatValue={count}
      />
      {entries.length > 0 ? (
        <p className="px-2 text-xs leading-4 text-muted tabular-nums">
          {interpolate(messages.dashboardTopSummary, {
            kinds: format.number(kinds),
            total: format.number(sum(entries.map((entry) => entry.count))),
          })}
        </p>
      ) : null}
    </section>
  )
}

function Activity({ overview, comparison }: { overview: OverviewResponse; comparison: Comparison }) {
  const messages = useMessages(insightMessages)
  const format = useFormatters()
  const { language } = useLanguage()
  const [measure, setMeasure] = useState<Measure>('events')
  const baseId = useId()
  const panelId = `${baseId}-panel`
  const previous = comparison.enabled && !comparison.updating ? comparison.previous.data : undefined
  const lastDay = overview.days[overview.days.length - 1]?.day ?? ''
  const partialLast = parseCalendarDay(lastDay)?.toISOString().slice(0, 10) === format.today()
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
      <section
        aria-busy={comparison.updating || undefined}
        className={cx(
          'min-w-0 rounded-[10px] border border-line bg-raised transition-opacity',
          comparison.updating && 'opacity-60',
        )}
      >
        <MeasureTabs
          overview={overview}
          selected={measure}
          onSelect={setMeasure}
          panelId={panelId}
          baseId={baseId}
          comparison={comparison}
        />
        <div
          id={panelId}
          role="tabpanel"
          aria-labelledby={`${baseId}-${measure}`}
          className="border-t border-line px-4 pt-3 pb-4"
        >
          <LineChart
            title={chartTitle(measure, messages)}
            titleAs="h2"
            categories={dayLabels(overview.days, language)}
            series={measureSeries(measure, overview, previous, messages, comparison.days)}
            formatValue={(value) => format.number(value)}
            tall
            partialLast={partialLast}
            showPeak
          />
        </div>
      </section>
      <TopEvents overview={overview} />
    </div>
  )
}

function presetOptions(messages: InsightText) {
  return [
    ...PRESET_DAYS.map((days, index) => ({
      value: String(days) as Preset,
      label: interpolate(index === 0 ? messages.dashboardPresetLast : messages.dashboardPresetDays, { days }),
    })),
    { value: 'custom' as const, label: messages.dashboardPresetCustom },
  ]
}

export function DashboardScreen() {
  const messages = useMessages(insightMessages)
  const format = useFormatters()
  const { language } = useLanguage()
  const { can } = usePermissions()
  const narrow = useViewport() === 'narrow'
  const [preset, setPreset] = useState<Preset>('7')
  const [range, setRange] = useState<DateRange>(() => lastDays(format.today(), PRESET_DAYS[0]))
  const [compare, setCompare] = useState(true)
  const days = rangeLength(range)
  const overview = useOverview(range, true)
  const previous = useOverview(precedingRange(range), compare)
  const checklist = useChecklist(can('settings:read'))
  const comparison: Comparison = {
    enabled: compare,
    days: overview.data ? rangeLength(overview.data) : days,
    updating: overview.isPlaceholderData || (compare && previous.isPlaceholderData),
    requestedDays: days,
    previous,
  }
  const noEvents = overview.data !== undefined && totalOf(overview.data, 'events') === 0
  const firstRun = checklist !== null && noEvents

  const choosePreset = (value: Preset) => {
    setPreset(value)
    if (value !== 'custom') setRange(lastDays(format.today(), Number(value)))
  }
  const controls = (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 max-md:flex-col max-md:items-stretch">
      <Checkbox
        label={interpolate(messages.dashboardCompare, { days })}
        checked={compare}
        onChange={setCompare}
      />
      <Segmented
        label={messages.dashboardRange}
        value={preset}
        options={presetOptions(messages)}
        onChange={choosePreset}
      />
    </div>
  )

  return (
    <>
      <PageHeader
        title={messages.dashboardTitle}
        description={interpolate(messages.dashboardRangeWords, {
          range: rangeWords(range, language),
          days,
          zone: overview.data?.timezone ?? format.timeZone,
        })}
        actions={narrow ? undefined : controls}
      />
      <div className="flex flex-col gap-4">
        {narrow ? controls : null}
        {preset === 'custom' ? (
          <DateRangePicker
            label={messages.dashboardCustomRange}
            value={range}
            onChange={setRange}
            max={format.today()}
            presets={[]}
          />
        ) : null}
        {checklist ? <GettingStarted checklist={checklist} /> : null}
        {overview.isPending ? (
          <Skeleton lines={6} />
        ) : overview.isError ? (
          <ErrorState
            error={overview.error}
            onRetry={() => {
              void overview.refetch()
            }}
          />
        ) : firstRun ? (
          <EmptyState title={messages.dashboardNoDataTitle} description={messages.dashboardNoDataBody} />
        ) : (
          <Activity overview={overview.data} comparison={comparison} />
        )}
        <LiveCampaigns />
      </div>
    </>
  )
}
