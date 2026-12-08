import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Button, DataTable, Icon, cx, type Column } from '../../ui/index.js'
import {
  axisLabels as placeAxisLabels,
  bandPositions,
  estimateTextWidth,
  linearScale,
  nearestIndex,
  spreadApart,
} from './chart-scale.js'
import { insightMessages } from './messages.js'

export interface ChartSeries {
  id: string
  label: string
  values: readonly number[]
  /** A comparison series (the preceding period): drawn dashed in the reference color. */
  reference?: boolean
}

export interface ChartProps {
  title: string
  categories: readonly string[]
  series: readonly ChartSeries[]
  formatValue: (value: number) => string
  /** Writes the title as a heading, for a chart that is the panel's only title. */
  titleAs?: 'h2'
}

export interface LineChartProps extends ChartProps {
  /** Drawing width in pixels. Without it the chart measures its container. */
  width?: number
  tall?: boolean
  partialLast?: boolean
  showPeak?: boolean
}

interface PointFocus {
  series: number
  index: number
}

const FONT_SIZE = 12
const DEFAULT_WIDTH = 640
const HEIGHT = 220
const TALL_HEIGHT = 292
const NARROW_WIDTH = 520
const TOP_ROOM = 28
const BOTTOM_ROOM = 28
const LABEL_GAP = 12
const END_LABEL_GAP = 16
const SERIES_CLASSES = ['text-chart-1', 'text-chart-2', 'text-chart-3'] as const
const SERIES_DASHES = [undefined, '6 4', '2 3'] as const
const REFERENCE_DASH = '5 4'
const PARTIAL_DASH = '2 4'
const RANK_ROWS = 10

interface SeriesLook {
  className: string
  dash: string | undefined
  width: number
}

function seriesLooks(series: readonly ChartSeries[]): SeriesLook[] {
  let drawn = 0
  return series.map((entry) => {
    if (entry.reference) return { className: 'text-chart-ref', dash: REFERENCE_DASH, width: 1.5 }
    const slot = drawn % SERIES_CLASSES.length
    drawn += 1
    return { className: SERIES_CLASSES[slot] ?? 'text-chart-1', dash: SERIES_DASHES[slot], width: 2 }
  })
}

function moveFocus(
  key: string,
  focus: PointFocus,
  seriesCount: number,
  pointCount: number,
): PointFocus | null {
  switch (key) {
    case 'ArrowRight':
      return { ...focus, index: Math.min(pointCount - 1, focus.index + 1) }
    case 'ArrowLeft':
      return { ...focus, index: Math.max(0, focus.index - 1) }
    case 'ArrowDown':
      return { ...focus, series: Math.min(seriesCount - 1, focus.series + 1) }
    case 'ArrowUp':
      return { ...focus, series: Math.max(0, focus.series - 1) }
    case 'Home':
      return { ...focus, index: 0 }
    case 'End':
      return { ...focus, index: pointCount - 1 }
    default:
      return null
  }
}

function useRovingPoints(seriesCount: number, pointCount: number) {
  const [focus, setFocus] = useState<PointFocus>({ series: 0, index: 0 })
  const [engaged, setEngaged] = useState(false)
  const [byPointer, setByPointer] = useState(false)
  const refs = useRef(new Map<string, Element & { focus(): void }>())
  const current: PointFocus = {
    series: Math.min(focus.series, Math.max(0, seriesCount - 1)),
    index: Math.min(focus.index, Math.max(0, pointCount - 1)),
  }
  const register = (series: number, index: number) => (element: (Element & { focus(): void }) | null) => {
    const key = `${String(series)}:${String(index)}`
    if (element) refs.current.set(key, element)
    else refs.current.delete(key)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const next = moveFocus(event.key, current, seriesCount, pointCount)
    if (!next) return
    event.preventDefault()
    setFocus(next)
    setEngaged(true)
    setByPointer(false)
    refs.current.get(`${String(next.series)}:${String(next.index)}`)?.focus()
  }
  const select = (series: number, index: number) => {
    setFocus({ series, index })
    setEngaged(true)
    setByPointer(false)
  }
  const point = (index: number) => {
    setFocus((previous) => ({ ...previous, index }))
    setEngaged(true)
    setByPointer(true)
  }
  return {
    current,
    engaged,
    byPointer,
    register,
    onKeyDown,
    select,
    point,
    release: () => setEngaged(false),
  }
}

function useDrawingWidth(container: RefObject<HTMLElement | null>, fixed: number | undefined): number {
  const [measured, setMeasured] = useState<number | null>(null)
  useLayoutEffect(() => {
    const element = container.current
    if (fixed !== undefined || !element || typeof ResizeObserver !== 'function') return
    const update = () => {
      const width = Math.floor(element.clientWidth)
      if (width > 0) setMeasured(width)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [container, fixed])
  return fixed ?? measured ?? DEFAULT_WIDTH
}

function ChartFrame({
  title,
  titleAs,
  note,
  table,
  frameRef,
  children,
}: {
  title: string
  titleAs?: 'h2'
  note?: ReactNode
  table: { columns: readonly Column<number>[]; rows: readonly number[] }
  frameRef?: RefObject<HTMLDivElement | null>
  children: ReactNode
}) {
  const messages = useMessages(insightMessages)
  const [showTable, setShowTable] = useState(false)
  return (
    <figure className="flex min-w-0 flex-col gap-2">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          <figcaption className="text-sm leading-5 font-semibold text-ink">
            {titleAs === 'h2' ? <h2>{title}</h2> : title}
          </figcaption>
          {note ? <span className="text-xs leading-4 text-muted">{note}</span> : null}
        </div>
        <Button
          size="sm"
          variant="ghost"
          className="shrink-0 whitespace-nowrap"
          aria-pressed={showTable}
          onClick={() => setShowTable(!showTable)}
        >
          <Icon name={showTable ? 'chart' : 'table'} size={14} />
          {showTable ? messages.chartShowChart : messages.chartShowTable}
        </Button>
      </div>
      <div ref={frameRef} className="min-w-0">
        {showTable ? (
          <DataTable<number>
            caption={title}
            captionHidden
            columns={table.columns}
            rows={table.rows}
            rowKey={(row) => String(row)}
          />
        ) : (
          children
        )}
      </div>
    </figure>
  )
}

function tableFor(props: ChartProps, categoryHeader: string) {
  const columns: Column<number>[] = [
    {
      id: 'category',
      header: categoryHeader,
      cell: (row) => props.categories[row] ?? '',
      rowHeader: true,
    },
    ...props.series.map((entry): Column<number> => ({
      id: entry.id,
      header: entry.label,
      cell: (row) => props.formatValue(entry.values[row] ?? 0),
      align: 'end',
    })),
  ]
  return { columns, rows: props.categories.map((_, index) => index) }
}

function Legend({ series, looks }: { series: readonly ChartSeries[]; looks: readonly SeriesLook[] }) {
  const messages = useMessages(insightMessages)
  return (
    <ul aria-label={messages.chartLegend} className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
      {series.map((entry, index) => (
        <li key={entry.id} className="flex items-center gap-1.5">
          <svg width="24" height="8" aria-hidden="true" className={looks[index]?.className}>
            <line
              x1="0"
              y1="4"
              x2="24"
              y2="4"
              stroke="currentColor"
              strokeWidth={looks[index]?.width ?? 2}
              strokeDasharray={looks[index]?.dash}
            />
          </svg>
          {entry.label}
        </li>
      ))}
    </ul>
  )
}

interface Geometry {
  width: number
  height: number
  left: number
  right: number
  plotWidth: number
  plotHeight: number
  wide: boolean
}

function geometryOf(
  width: number,
  tall: boolean,
  tickLabels: readonly string[],
  endLabels: readonly string[],
): Geometry {
  const wide = width >= NARROW_WIDTH
  const height = tall && wide ? TALL_HEIGHT : HEIGHT
  const left = Math.max(...tickLabels.map((label) => estimateTextWidth(label)), 8) + LABEL_GAP
  const right = wide ? Math.max(...endLabels.map((label) => estimateTextWidth(label)), 0) + 24 : 12
  return {
    width,
    height,
    left,
    right,
    plotWidth: Math.max(40, width - left - right),
    plotHeight: height - TOP_ROOM - BOTTOM_ROOM,
    wide,
  }
}

function pointList(points: readonly (readonly [number, number])[]): string {
  return points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
}

function SeriesLine({
  points,
  look,
  partialLast,
  area,
  plotHeight,
}: {
  points: readonly (readonly [number, number])[]
  look: SeriesLook
  partialLast: boolean
  area: boolean
  plotHeight: number
}) {
  const split = partialLast && points.length > 1
  const settled = split ? points.slice(0, -1) : points
  const last = points[points.length - 1]
  const first = points[0]
  return (
    <g aria-hidden="true">
      {area && first && last ? (
        <polygon
          points={`${pointList(points)} ${last[0].toFixed(1)},${String(plotHeight)} ${first[0].toFixed(1)},${String(plotHeight)}`}
          className="fill-current opacity-[0.07]"
        />
      ) : null}
      <polyline
        points={pointList(settled)}
        fill="none"
        stroke="currentColor"
        strokeWidth={look.width}
        strokeDasharray={look.dash}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {split && last ? (
        <>
          <polyline
            points={pointList(points.slice(-2))}
            fill="none"
            stroke="currentColor"
            strokeWidth={look.width}
            strokeDasharray={PARTIAL_DASH}
            strokeLinecap="round"
          />
          <circle
            cx={last[0]}
            cy={last[1]}
            r={4}
            className="fill-raised"
            stroke="currentColor"
            strokeWidth={2}
          />
        </>
      ) : null}
    </g>
  )
}

function Tooltip({
  x,
  top,
  geometry,
  title,
  rows,
  looks,
}: {
  x: number
  top: number
  geometry: Geometry
  title: string
  rows: readonly { label: string; value: string }[]
  looks: readonly SeriesLook[]
}) {
  const labelWidth = Math.max(...rows.map((row) => estimateTextWidth(row.label)), 0)
  const valueWidth = Math.max(...rows.map((row) => estimateTextWidth(row.value)), 0)
  const width = Math.max(estimateTextWidth(title), 22 + labelWidth + 16 + valueWidth) + 24
  const height = 34 + rows.length * 20
  const placeRight = x + 12 + width <= geometry.plotWidth
  const boxX = placeRight ? x + 12 : Math.max(0, x - 12 - width)
  const boxY = Math.min(Math.max(0, top), Math.max(0, geometry.plotHeight - height))
  return (
    <g transform={`translate(${boxX.toFixed(1)} ${boxY.toFixed(1)})`} aria-hidden="true">
      <rect width={width} height={height} rx={8} className="fill-raised stroke-line" strokeWidth={1} />
      <text x={12} y={20} fontSize={FONT_SIZE} className="fill-muted">
        {title}
      </text>
      {rows.map((row, index) => {
        const y = 40 + index * 20
        return (
          <g key={row.label} className={looks[index]?.className}>
            <line
              x1={12}
              x2={26}
              y1={y - 4}
              y2={y - 4}
              stroke="currentColor"
              strokeWidth={2}
              strokeDasharray={looks[index]?.dash === undefined ? undefined : '3 2'}
            />
            <text x={34} y={y} fontSize={FONT_SIZE} className="fill-ink">
              {row.label}
            </text>
            <text
              x={width - 12}
              y={y}
              fontSize={FONT_SIZE}
              textAnchor="end"
              className="fill-ink font-semibold tabular-nums"
            >
              {row.value}
            </text>
          </g>
        )
      })}
    </g>
  )
}

function peakOf(values: readonly number[]): number | null {
  let best: number | null = null
  values.forEach((value, index) => {
    if (value > 0 && (best === null || value > (values[best] ?? 0))) best = index
  })
  return best
}

export function LineChart(props: LineChartProps) {
  const messages = useMessages(insightMessages)
  const descriptionId = useId()
  const frame = useRef<HTMLDivElement>(null)
  const {
    categories,
    series,
    formatValue,
    title,
    tall = false,
    partialLast = false,
    showPeak = false,
  } = props
  const width = useDrawingWidth(frame, props.width)
  const roving = useRovingPoints(series.length, categories.length)
  const [focusWithin, setFocusWithin] = useState(false)
  const looks = seriesLooks(series)
  const table = tableFor(props, messages.chartCategory)
  const note = partialLast ? messages.chartPartial : undefined

  if (categories.length === 0 || series.length === 0) {
    return (
      <ChartFrame title={title} titleAs={props.titleAs} table={table} frameRef={frame}>
        <p className="text-sm text-muted">{messages.chartNoData}</p>
      </ChartFrame>
    )
  }

  const scale = linearScale(
    series.flatMap((entry) => entry.values),
    1,
  )
  const tickLabels = scale.ticks.map((tick) => formatValue(tick))
  const geometry = geometryOf(
    width,
    tall,
    tickLabels,
    series.map((entry) => entry.label),
  )
  const { plotWidth, plotHeight, wide } = geometry
  const yOf = (value: number) => plotHeight - scale.position(value) * plotHeight
  const xs = bandPositions(categories.length, plotWidth)
  const axisLabels = categories.map((category, index) =>
    partialLast && index === categories.length - 1 ? messages.chartToday : category,
  )
  const placedLabels = placeAxisLabels(
    xs,
    axisLabels.map((label) => estimateTextWidth(label)),
    -geometry.left + 4,
    plotWidth + geometry.right - 4,
  )
  const active = roving.current.index
  const focused = series[roving.current.series]
  const pointText = (entry: ChartSeries, index: number) =>
    interpolate(messages.chartPoint, {
      series: entry.label,
      category: categories[index] ?? '',
      value: formatValue(entry.values[index] ?? 0),
    })
  const dayText = `${categories[active] ?? ''} · ${series
    .map((entry) =>
      interpolate(messages.chartSeriesValue, {
        series: entry.label,
        value: formatValue(entry.values[active] ?? 0),
      }),
    )
    .join(' · ')}`
  const readout = roving.engaged && focused ? dayText : ''
  const lastIndex = categories.length - 1
  const endYs = spreadApart(
    series.map((entry) => yOf(entry.values[lastIndex] ?? 0)),
    END_LABEL_GAP,
    plotHeight,
  )
  const firstDrawn = series.findIndex((entry) => !entry.reference)
  const peak = showPeak && firstDrawn >= 0 ? peakOf(series[firstDrawn]?.values ?? []) : null
  const activeX = xs[active] ?? 0
  const activeTop = Math.min(...series.map((entry) => yOf(entry.values[active] ?? 0)))

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    roving.point(nearestIndex(xs, event.clientX - box.left - geometry.left))
  }

  return (
    <ChartFrame title={title} titleAs={props.titleAs} note={note} table={table} frameRef={frame}>
      <div className="flex flex-col gap-2">
        {wide || series.length < 2 ? null : <Legend series={series} looks={looks} />}
        {wide ? null : (
          <p
            className="min-h-5 text-xs leading-5 text-ink tabular-nums"
            aria-live={roving.byPointer ? 'off' : 'polite'}
          >
            {readout}
          </p>
        )}
        <svg
          width={geometry.width}
          height={geometry.height}
          viewBox={`0 0 ${String(geometry.width)} ${String(geometry.height)}`}
          className="block max-w-full touch-pan-y"
          role="group"
          aria-label={title}
          aria-describedby={descriptionId}
          onKeyDown={roving.onKeyDown}
          onPointerMove={onPointerMove}
          onPointerLeave={roving.release}
          onFocus={() => setFocusWithin(true)}
          onBlur={() => setFocusWithin(false)}
        >
          <g transform={`translate(${String(geometry.left)} ${String(TOP_ROOM)})`}>
            {scale.ticks.map((tick, index) => {
              const y = yOf(tick)
              return (
                <g key={tick} aria-hidden="true">
                  <line x1={0} x2={plotWidth} y1={y} y2={y} className="stroke-line" strokeWidth={1} />
                  <text
                    x={-LABEL_GAP}
                    y={y}
                    dy="0.32em"
                    textAnchor="end"
                    fontSize={FONT_SIZE}
                    className="fill-muted tabular-nums"
                  >
                    {tickLabels[index]}
                  </text>
                </g>
              )
            })}
            {placedLabels.map(({ index, x }) => (
              <text
                key={categories[index] ?? index}
                x={x}
                y={plotHeight + 20}
                textAnchor="middle"
                fontSize={FONT_SIZE}
                className={cx(
                  'tabular-nums',
                  roving.engaged && index === active ? 'fill-ink font-semibold' : 'fill-muted',
                )}
                aria-hidden="true"
              >
                {axisLabels[index]}
              </text>
            ))}
            {roving.engaged ? (
              <line
                x1={activeX}
                x2={activeX}
                y1={0}
                y2={plotHeight}
                className="stroke-line-strong"
                strokeWidth={1}
                aria-hidden="true"
              />
            ) : null}
            {series.map((entry, seriesIndex) => {
              const look = looks[seriesIndex] ?? { className: 'text-chart-1', dash: undefined, width: 2 }
              const points = entry.values.map((value, index) => [xs[index] ?? 0, yOf(value)] as const)
              return (
                <g key={entry.id} className={look.className}>
                  <SeriesLine
                    points={points}
                    look={look}
                    partialLast={partialLast && !entry.reference}
                    area={seriesIndex === firstDrawn}
                    plotHeight={plotHeight}
                  />
                  {wide ? (
                    <text
                      x={plotWidth + 10}
                      y={endYs[seriesIndex] ?? 0}
                      dy="0.32em"
                      fontSize={FONT_SIZE}
                      className={seriesIndex === firstDrawn ? 'fill-accent font-semibold' : 'fill-muted'}
                      aria-hidden="true"
                    >
                      {entry.label}
                    </text>
                  ) : null}
                  {points.map(([x, y], index) => {
                    const current = roving.current.series === seriesIndex && index === active
                    const shown = roving.engaged && index === active
                    return (
                      <circle
                        key={categories[index] ?? index}
                        ref={roving.register(seriesIndex, index)}
                        cx={x}
                        cy={y}
                        r={shown ? (current ? 5 : 4) : 3}
                        tabIndex={current ? 0 : -1}
                        role="img"
                        aria-label={pointText(entry, index)}
                        className={cx(
                          'cursor-pointer',
                          shown ? 'fill-current stroke-raised' : 'fill-transparent',
                        )}
                        strokeWidth={shown ? 2 : 0}
                        onFocus={() => roving.select(seriesIndex, index)}
                        onBlur={roving.release}
                      />
                    )
                  })}
                </g>
              )
            })}
            {peak !== null ? (
              <PeakMark
                x={xs[peak] ?? 0}
                y={yOf(series[firstDrawn]?.values[peak] ?? 0)}
                plotWidth={plotWidth}
                label={interpolate(messages.chartPeak, {
                  value: formatValue(series[firstDrawn]?.values[peak] ?? 0),
                })}
                className={looks[firstDrawn]?.className ?? 'text-chart-1'}
              />
            ) : null}
            {wide && roving.engaged ? (
              <Tooltip
                x={activeX}
                top={activeTop + 16}
                geometry={geometry}
                title={categories[active] ?? ''}
                rows={series.map((entry) => ({
                  label: entry.label,
                  value: formatValue(entry.values[active] ?? 0),
                }))}
                looks={looks}
              />
            ) : null}
          </g>
        </svg>
        <p id={descriptionId} className="min-h-4 text-xs leading-4 text-muted">
          {focusWithin ? messages.chartReadoutHint : null}
        </p>
      </div>
    </ChartFrame>
  )
}

function PeakMark({
  x,
  y,
  plotWidth,
  label,
  className,
}: {
  x: number
  y: number
  plotWidth: number
  label: string
  className: string
}) {
  const half = estimateTextWidth(label) / 2
  const textX = Math.min(Math.max(x, half), Math.max(half, plotWidth - half))
  return (
    <g aria-hidden="true" className={className}>
      <circle cx={x} cy={y} r={3.5} className="fill-current" />
      <text
        x={textX}
        y={y - 10}
        textAnchor="middle"
        fontSize={FONT_SIZE}
        className="fill-ink font-semibold tabular-nums"
      >
        {label}
      </text>
    </g>
  )
}

export function BarChart(props: ChartProps) {
  const messages = useMessages(insightMessages)
  const descriptionId = useId()
  const { categories, series, formatValue, title } = props
  const values = series[0]?.values ?? []
  const label = series[0]?.label ?? title
  const rows = categories.slice(0, RANK_ROWS)
  const largest = Math.max(...values.slice(0, RANK_ROWS), 0)
  const roving = useRovingPoints(1, rows.length)
  const [focusWithin, setFocusWithin] = useState(false)
  const pointLabel = (index: number) =>
    interpolate(messages.chartPoint, {
      series: label,
      category: categories[index] ?? '',
      value: formatValue(values[index] ?? 0),
    })

  if (categories.length === 0) {
    return (
      <ChartFrame title={title} titleAs={props.titleAs} table={tableFor(props, messages.chartCategory)}>
        <p className="text-sm text-muted">{messages.chartNoData}</p>
      </ChartFrame>
    )
  }

  return (
    <ChartFrame title={title} titleAs={props.titleAs} table={tableFor(props, messages.chartCategory)}>
      <div
        role="group"
        aria-label={title}
        aria-describedby={descriptionId}
        onKeyDown={roving.onKeyDown}
        onFocus={() => setFocusWithin(true)}
        onBlur={() => setFocusWithin(false)}
        className="flex flex-col gap-1.5"
      >
        {rows.map((category, index) => {
          const share = largest > 0 ? Math.max(0.01, (values[index] ?? 0) / largest) : 0
          const current = roving.current.index === index
          return (
            <div
              key={category}
              ref={roving.register(0, index)}
              role="img"
              aria-label={pointLabel(index)}
              tabIndex={current ? 0 : -1}
              onFocus={() => roving.select(0, index)}
              onBlur={roving.release}
              className="relative flex h-[30px] items-center justify-between gap-3 overflow-hidden rounded-[5px] px-2"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 100 1"
                preserveAspectRatio="none"
                className="absolute inset-0 size-full"
              >
                <rect width={(share * 100).toFixed(2)} height={1} className="fill-accent-soft" />
              </svg>
              <span aria-hidden="true" className="relative min-w-0 truncate font-mono text-[13px] text-ink">
                {category}
              </span>
              <span aria-hidden="true" className="relative shrink-0 text-[13px] text-ink tabular-nums">
                {formatValue(values[index] ?? 0)}
              </span>
            </div>
          )
        })}
      </div>
      <p id={descriptionId} className="sr-only">
        {focusWithin ? messages.chartReadoutHint : null}
      </p>
    </ChartFrame>
  )
}
