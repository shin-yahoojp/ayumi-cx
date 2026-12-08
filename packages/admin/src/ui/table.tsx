import type { ReactNode } from 'react'
import { interpolate, useFormatters, useMessages } from '../i18n/index.js'
import { Button } from './button.js'
import { cx } from './cx.js'
import { Icon } from './icon.js'
import { Tooltip } from './menu.js'
import { uiMessages } from './messages.js'

export type SortDirection = 'ascending' | 'descending'

export interface SortState {
  column: string
  direction: SortDirection
}

export interface Column<Row> {
  id: string
  header: string
  cell: (row: Row) => ReactNode
  sortable?: boolean
  align?: 'start' | 'end'
  rowHeader?: boolean
  widthClass?: string
  cardCorner?: boolean
}

export interface DataTableProps<Row> {
  caption: ReactNode
  captionHidden?: boolean
  columns: readonly Column<Row>[]
  rows: readonly Row[]
  rowKey: (row: Row) => string
  sort?: SortState | null
  onSortChange?: (sort: SortState) => void
  empty?: ReactNode
  dense?: boolean
  refreshing?: boolean
  isRowOpen?: (row: Row) => boolean
  cardsBelowMd?: boolean
}

export function nextSort(current: SortState | null | undefined, column: string): SortState {
  if (current?.column === column) {
    return { column, direction: current.direction === 'ascending' ? 'descending' : 'ascending' }
  }
  return { column, direction: 'ascending' }
}

const CARD_ROW =
  'max-md:grid max-md:h-auto max-md:grid-cols-[minmax(0,1fr)_auto] max-md:items-start max-md:gap-x-3 max-md:rounded-[10px] max-md:border max-md:border-line max-md:bg-raised max-md:px-4 max-md:py-2'

const CARD_LABEL =
  'max-md:col-span-2 max-md:before:block max-md:before:text-xs max-md:before:leading-4 max-md:before:text-muted max-md:before:content-[attr(data-label)]'

function cardCellClass<Row>(column: Column<Row>): string {
  const base = 'max-md:block max-md:px-0 max-md:py-1 max-md:text-left'
  if (column.rowHeader) return cx(base, 'max-md:col-start-1 max-md:row-start-1')
  if (column.cardCorner) return cx(base, 'max-md:col-start-2 max-md:row-start-1 max-md:text-right')
  return cx(base, CARD_LABEL)
}

function SortIndicator({ direction }: { direction: SortDirection | null }) {
  const name = direction === 'ascending' ? 'up' : direction === 'descending' ? 'down' : 'chevUpDown'
  return <Icon name={name} size={12} className={direction ? 'text-ink' : 'text-faint'} />
}

export function DataTable<Row>({
  caption,
  captionHidden = false,
  columns,
  rows,
  rowKey,
  sort,
  onSortChange,
  empty,
  dense = false,
  refreshing = false,
  isRowOpen,
  cardsBelowMd: cards = false,
}: DataTableProps<Row>) {
  const messages = useMessages(uiMessages)
  const fixed = columns.some((column) => column.widthClass !== undefined)
  // A table whose display is changed by CSS can lose its table semantics in some browsers; the explicit roles keep them.
  const role = (name: string) => (cards ? name : undefined)
  return (
    <div
      aria-busy={refreshing || undefined}
      className={cx(
        'overflow-x-auto rounded-[10px] border border-line bg-raised',
        cards && 'max-md:overflow-visible max-md:rounded-none max-md:border-0 max-md:bg-transparent',
        refreshing && 'opacity-60 motion-safe:transition-opacity',
      )}
    >
      <table
        role={role('table')}
        className={cx('w-full border-collapse text-sm', fixed && 'table-fixed', cards && 'max-md:block')}
      >
        <caption className={captionHidden ? 'sr-only' : 'px-4 py-3 text-left font-semibold text-ink'}>
          {caption}
        </caption>
        <thead
          role={role('rowgroup')}
          className={cx('text-left text-xs leading-4 text-muted', cards && 'max-md:sr-only')}
        >
          <tr role={role('row')}>
            {columns.map((column) => {
              const direction = sort?.column === column.id ? sort.direction : null
              return (
                <th
                  key={column.id}
                  scope="col"
                  role={role('columnheader')}
                  aria-sort={column.sortable ? (direction ?? 'none') : undefined}
                  className={cx(
                    'h-8 border-b border-line px-4 py-2 font-normal whitespace-nowrap',
                    column.widthClass,
                    column.align === 'end' && 'text-right',
                  )}
                >
                  {column.sortable && onSortChange ? (
                    <button
                      type="button"
                      onClick={() => {
                        onSortChange(nextSort(sort, column.id))
                      }}
                      className={cx(
                        'inline-flex items-center gap-1 rounded hover:text-ink',
                        column.align === 'end' && 'flex-row-reverse',
                      )}
                      aria-label={interpolate(messages.sortBy, { column: column.header })}
                    >
                      {column.header}
                      <SortIndicator direction={direction} />
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody role={role('rowgroup')} className={cx(cards && 'max-md:grid max-md:gap-2')}>
          {rows.length === 0 ? (
            <tr role={role('row')} className={cx(cards && 'max-md:block')}>
              <td
                colSpan={columns.length}
                role={role('cell')}
                className={cx(
                  'px-4 py-6 text-center text-muted',
                  cards &&
                    'max-md:block max-md:rounded-[10px] max-md:border max-md:border-line max-md:bg-raised',
                )}
              >
                {empty ?? messages.emptyTable}
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr
                key={rowKey(row)}
                role={role('row')}
                className={cx(
                  'border-t border-line first:border-t-0',
                  dense ? 'h-9' : 'h-11',
                  isRowOpen?.(row)
                    ? 'bg-accent-soft [box-shadow:inset_2px_0_0_var(--ay-accent)]'
                    : 'hover:bg-canvas',
                  cards && CARD_ROW,
                )}
              >
                {columns.map((column) => {
                  const className = cx(
                    'px-4 align-middle break-words text-ink',
                    dense ? 'py-1' : 'py-2',
                    column.align === 'end' ? 'text-right tabular-nums' : 'text-left',
                    cards && cardCellClass(column),
                  )
                  return column.rowHeader ? (
                    <th
                      key={column.id}
                      scope="row"
                      role={role('rowheader')}
                      className={cx(className, 'font-semibold')}
                    >
                      {column.cell(row)}
                    </th>
                  ) : (
                    <td
                      key={column.id}
                      role={role('cell')}
                      data-label={cards && column.cardCorner !== true ? column.header : undefined}
                      className={className}
                    >
                      {column.cell(row)}
                    </td>
                  )
                })}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}

export interface PaginationProps {
  pageIndex: number
  hasPrevious: boolean
  hasNext: boolean
  onPrevious: () => void
  onNext: () => void
  busy?: boolean
}

export function Pagination({ pageIndex, hasPrevious, hasNext, onPrevious, onNext, busy }: PaginationProps) {
  const messages = useMessages(uiMessages)
  if (pageIndex === 0 && !hasPrevious && !hasNext && busy !== true) return null
  return (
    <nav aria-label={messages.pagination} className="mt-3 flex items-center justify-end gap-3 text-sm">
      <span className="text-muted tabular-nums" aria-live="polite">
        {interpolate(messages.pageNumber, { page: pageIndex + 1 })}
      </span>
      <Button size="sm" onClick={onPrevious} disabled={!hasPrevious || busy === true}>
        <Icon name="chevRight" size={12} className="rotate-180" />
        {messages.previousPage}
      </Button>
      <Button size="sm" onClick={onNext} disabled={!hasNext || busy === true}>
        {messages.nextPage}
        <Icon name="chevRight" size={12} />
      </Button>
    </nav>
  )
}

export interface RelativeTimeProps {
  value: string | number | null | undefined
  align?: 'center' | 'start'
}

export function RelativeTime({ value, align }: RelativeTimeProps) {
  const format = useFormatters()
  const exact = format.exact(value)
  const relative = format.relative(value)
  if (exact === relative || relative === format.exact(null)) return <>{relative}</>
  const instant = new Date(value ?? 0)
  return (
    <Tooltip text={exact} align={align}>
      <time dateTime={instant.toISOString()} tabIndex={0} className="rounded whitespace-nowrap">
        {relative}
        <span className="sr-only"> ({exact})</span>
      </time>
    </Tooltip>
  )
}

export function RateBar({ ratio }: { ratio: number }) {
  const width = Number.isFinite(ratio) ? Math.round(Math.min(1, Math.max(0, ratio)) * 72) : 0
  return (
    <svg aria-hidden="true" width="72" height="4" viewBox="0 0 72 4" className="block">
      <rect width="72" height="4" rx="2" className="fill-subtle" />
      <rect width={width} height="4" rx="2" className="fill-accent" />
    </svg>
  )
}

export interface SelectionBarProps {
  count: number
  onClear: () => void
  children?: ReactNode
}

export function SelectionBar({ count, onClear, children }: SelectionBarProps) {
  const messages = useMessages(uiMessages)
  if (count === 0) return null
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 text-sm text-ink" role="status">
      <span className="font-semibold tabular-nums">{interpolate(messages.selectedCount, { count })}</span>
      {children}
      <Button size="sm" variant="ghost" onClick={onClear}>
        {messages.clearSelection}
      </Button>
    </div>
  )
}
