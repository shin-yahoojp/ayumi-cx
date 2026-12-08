import {
  CAMPAIGN_STATUSES,
  campaignReportRowPageSchema,
  campaignSummaryPageSchema,
  type CampaignCounts,
  type CampaignStatus,
  type CampaignSummary,
} from '@ayumi-cx/core'
import { keepPreviousData, skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { Suspense, lazy, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { pageQuery, useApiClient, useCursorPager } from '../../api/index.js'
import { useSession } from '../../app/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Icon,
  Menu,
  PageHeader,
  Pagination,
  RelativeTime,
  SelectionBar,
  Skeleton,
  Tabs,
  TextInput,
  buttonClasses,
  cx,
  type MenuItem,
} from '../../ui/index.js'
import { ExportDialog, ImportDialog } from './bundle-dialogs.js'
import { FiguresCell, type FiguresView } from './list-figures.js'
import { PositionArt, SplitBar, StatusMark } from './list-parts.js'
import { campaignMessages } from './messages.js'
import { campaignKeys, countsWanted, keepCounts } from './query-keys.js'
import { rowActionsOffered, useRowActions } from './row-actions.js'
import { useSidePanelAvailable } from './use-side-panel.js'

const CampaignPanel = lazy(async () => {
  const module = await import('./campaign-panel.js')
  return { default: module.CampaignPanel }
})

type StatusFilter = CampaignStatus | 'all'
const MAX_SEARCH_UNITS = 120
const MAX_EXPORT_SELECTION = 50
const SEARCH_DELAY_MS = 250
const STATUS_TABS: readonly StatusFilter[] = ['all', ...CAMPAIGN_STATUSES]

type Dialog = { kind: 'import' } | { kind: 'export'; ids: readonly string[] } | null

function tabCount(counts: CampaignCounts | undefined, status: StatusFilter): number | undefined {
  if (!counts || status === 'archived') return undefined
  if (status !== 'all') return counts[status]
  return counts.draft + counts.in_review + counts.published + counts.paused
}

function useFigures(enabled: boolean): FiguresView {
  const client = useApiClient()
  const query = useQuery({
    queryKey: ['analytics', 'campaigns', null],
    enabled,
    queryFn: ({ signal }) =>
      client.get('/analytics/campaigns', campaignReportRowPageSchema, {
        query: pageQuery(null),
        signal,
      }),
  })
  return useMemo<FiguresView>(() => {
    if (!enabled) return { kind: 'denied' }
    if (query.isError) return { kind: 'failed' }
    if (!query.data) return { kind: 'loading' }
    return {
      kind: 'ready',
      rows: new Map(query.data.items.map((row) => [row.campaignId, row])),
      complete: query.data.nextCursor === null,
    }
  }, [enabled, query.isError, query.data])
}

export function CampaignList() {
  const m = useMessages(campaignMessages)
  const client = useApiClient()
  const { can } = useSession()
  const pager = useCursorPager()
  const panelAvailable = useSidePanelAvailable()
  const panelId = useId()
  const [status, setStatus] = useState<StatusFilter>('all')
  const [searchText, setSearchText] = useState('')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [dialog, setDialog] = useState<Dialog>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const queryClient = useQueryClient()
  const countsOnOpen = useRef(true)
  const counts = useQuery<CampaignCounts>({ queryKey: campaignKeys.counts(), queryFn: skipToken }).data
  const openers = useRef(new Map<string, HTMLButtonElement>())
  const actions = useRowActions()
  const canExport = can(['campaign:read', 'segment:read'])
  const canImport = can(['campaign:write', 'segment:write'])
  const filtered = status !== 'all' || search !== ''
  const figures = useFigures(can('analytics:read'))

  const query = useQuery({
    queryKey: campaignKeys.list(status, search, pager.cursor),
    queryFn: async ({ signal }) => {
      const withCounts = pager.cursor === null && (countsOnOpen.current || countsWanted(queryClient))
      const page = await client.get('/campaigns', campaignSummaryPageSchema, {
        query: pageQuery(pager.cursor, undefined, {
          status: status === 'all' ? undefined : status,
          q: search === '' ? undefined : search,
          counts: withCounts ? true : undefined,
        }),
        signal,
      })
      if (page.counts) {
        countsOnOpen.current = false
        keepCounts(queryClient, page.counts)
      }
      return page
    },
    placeholderData: keepPreviousData,
  })
  const listSettled = query.data !== undefined && !query.isFetching
  useEffect(() => {
    if (listSettled) countsOnOpen.current = false
  }, [listSettled])

  useEffect(() => {
    const next = searchText.trim().slice(0, MAX_SEARCH_UNITS)
    if (next === search) return
    const timer = setTimeout(() => {
      setSearch(next)
      pager.reset()
    }, SEARCH_DELAY_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [searchText, search, pager])

  function selectStatus(next: StatusFilter) {
    setStatus(next)
    pager.reset()
  }

  function clearFilters() {
    setSearchText('')
    setSearch('')
    selectStatus('all')
  }

  function toggle(id: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const items = query.data?.items ?? []
  const openRow = panelAvailable ? (items.find((row) => row.id === openId) ?? null) : null

  function closePanel() {
    const opener = openId === null ? undefined : openers.current.get(openId)
    setOpenId(null)
    opener?.focus()
  }

  const openGone =
    openId !== null &&
    query.data !== undefined &&
    !query.isPlaceholderData &&
    !items.some((row) => row.id === openId)
  if (openGone) setOpenId(null)
  const previousOpenId = useRef<string | null>(null)
  useEffect(() => {
    const lostPanel = previousOpenId.current !== null && openId === null
    previousOpenId.current = openId
    if (lostPanel && document.activeElement === document.body) {
      openers.current.values().next().value?.focus()
    }
  }, [openId])

  const table = query.isPending ? (
    <Skeleton lines={5} />
  ) : query.isError ? (
    <ErrorState
      error={query.error}
      onRetry={() => {
        void query.refetch()
      }}
    />
  ) : items.length === 0 && pager.pageIndex === 0 ? (
    filtered ? (
      <EmptyState
        title={m.emptyFilteredTitle}
        description={m.emptyFilteredBody}
        action={<Button onClick={clearFilters}>{m.clearFilters}</Button>}
      />
    ) : (
      <EmptyState
        title={m.emptyTitle}
        description={m.emptyBody}
        action={
          can('campaign:write') ? (
            <Link to="/campaigns/new" className={buttonClasses('primary', 'md')}>
              {m.newCampaign}
            </Link>
          ) : undefined
        }
      />
    )
  ) : (
    <>
      <SelectionBar
        count={selected.size}
        onClear={() => {
          setSelected(new Set())
        }}
      >
        <Button
          size="sm"
          onClick={() => {
            setDialog({ kind: 'export', ids: [...selected] })
          }}
        >
          {m.exportSelected}
        </Button>
      </SelectionBar>
      <CampaignTable
        rows={items}
        figures={figures}
        refreshing={query.isFetching && query.isPlaceholderData}
        canSelect={canExport}
        selected={selected}
        onToggle={toggle}
        onToggleAll={(checked) => {
          setSelected(
            checked ? new Set(items.slice(0, MAX_EXPORT_SELECTION).map((row) => row.id)) : new Set(),
          )
        }}
        panelAvailable={panelAvailable}
        panelId={panelId}
        openId={openRow?.id ?? null}
        onTogglePanel={(id) => {
          setOpenId((current) => (current === id ? null : id))
        }}
        registerOpener={(id, element) => {
          if (element) openers.current.set(id, element)
          else openers.current.delete(id)
        }}
        onAction={actions.ask}
        onExport={(id) => {
          setDialog({ kind: 'export', ids: [id] })
        }}
      />
      <p className="mt-3 text-[13px] leading-5 text-muted">
        {interpolate(pager.pageIndex === 0 && query.data.nextCursor === null ? m.footerAll : m.footerPage, {
          count: items.length,
        })}
      </p>
      <Pagination
        pageIndex={pager.pageIndex}
        hasPrevious={pager.hasPrevious}
        hasNext={query.data.nextCursor !== null}
        busy={query.isFetching}
        onPrevious={pager.previous}
        onNext={() => {
          pager.next(query.data.nextCursor)
        }}
      />
    </>
  )

  return (
    <>
      <PageHeader
        title={m.title}
        description={m.description}
        actions={
          <>
            {canImport ? (
              <Button
                onClick={() => {
                  setDialog({ kind: 'import' })
                }}
              >
                <Icon name="importIn" size={14} />
                {m.importBundle}
              </Button>
            ) : null}
            {can('campaign:write') ? (
              <Link to="/campaigns/new" className={buttonClasses('primary', 'md')}>
                <Icon name="plus" size={14} />
                {m.newCampaign}
              </Link>
            ) : null}
          </>
        }
      />
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="mb-4 flex flex-wrap items-end gap-x-4 gap-y-3 max-md:flex-col max-md:items-stretch">
            <div className="max-w-full min-w-0 flex-[1_0_auto] max-md:w-full">
              <Tabs
                label={m.tabsLabel}
                selected={status}
                onSelect={(id) => {
                  selectStatus(id as StatusFilter)
                }}
                tabs={STATUS_TABS.map((value) => ({
                  id: value,
                  label: value === 'all' ? m.tabAll : m[`status_${value}`],
                  count: tabCount(counts, value),
                  content: null,
                }))}
              />
            </div>
            <form
              role="search"
              aria-label={m.filters}
              className="relative w-[220px] shrink-0 max-md:w-full"
              onSubmit={(event) => {
                event.preventDefault()
                const next = searchText.trim().slice(0, MAX_SEARCH_UNITS)
                if (next === search) return
                setSearch(next)
                pager.reset()
              }}
            >
              <Icon
                name="search"
                size={14}
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint"
              />
              <TextInput
                type="search"
                aria-label={m.search}
                placeholder={m.search}
                value={searchText}
                maxLength={MAX_SEARCH_UNITS}
                className="pl-8 max-md:h-11"
                onChange={(event) => {
                  setSearchText(event.target.value)
                }}
              />
            </form>
          </div>
          {table}
        </div>
        {openRow ? (
          <Suspense fallback={null}>
            <CampaignPanel
              id={panelId}
              summary={openRow}
              figures={figures}
              onClose={closePanel}
              onAction={actions.ask}
              onExport={(id) => {
                setDialog({ kind: 'export', ids: [id] })
              }}
            />
          </Suspense>
        ) : null}
      </div>
      {actions.dialog}
      {dialog?.kind === 'import' ? (
        <ImportDialog
          onClose={() => {
            setDialog(null)
          }}
        />
      ) : null}
      {dialog?.kind === 'export' ? (
        <ExportDialog
          campaignIds={[...dialog.ids]}
          onClose={() => {
            setDialog(null)
          }}
        />
      ) : null}
    </>
  )
}

interface CampaignTableProps {
  rows: readonly CampaignSummary[]
  figures: FiguresView
  refreshing: boolean
  canSelect: boolean
  selected: ReadonlySet<string>
  onToggle: (id: string, checked: boolean) => void
  onToggleAll: (checked: boolean) => void
  panelAvailable: boolean
  panelId: string
  openId: string | null
  onTogglePanel: (id: string) => void
  registerOpener: (id: string, element: HTMLButtonElement | null) => void
  onAction: ReturnType<typeof useRowActions>['ask']
  onExport: (id: string) => void
}

const CELL = 'px-3 py-2 align-middle max-md:p-0'

function CampaignTable(props: CampaignTableProps) {
  const m = useMessages(campaignMessages)
  const { rows, canSelect, selected, panelAvailable, openId } = props
  const allSelected =
    rows.length > 0 && rows.slice(0, MAX_EXPORT_SELECTION).every((row) => selected.has(row.id))
  const panelOpen = panelAvailable && openId !== null
  const headCell =
    'h-8 border-b border-line px-3 py-2 text-left text-xs leading-4 font-normal whitespace-nowrap text-muted'
  return (
    <div
      aria-busy={props.refreshing || undefined}
      className={cx(
        'overflow-x-auto rounded-[10px] border border-line bg-raised',
        'max-md:overflow-visible max-md:rounded-none max-md:border-0 max-md:bg-transparent',
        props.refreshing && 'opacity-60 motion-safe:transition-opacity',
      )}
    >
      <table role="table" className="w-full table-fixed border-collapse text-sm max-md:block">
        <caption className="sr-only">{m.tableCaption}</caption>
        <thead role="rowgroup" className="max-md:sr-only">
          <tr role="row">
            {canSelect ? (
              <th scope="col" role="columnheader" className={cx(headCell, 'w-9 px-2')}>
                <input
                  type="checkbox"
                  className="size-4 accent-accent"
                  aria-label={m.selectAll}
                  checked={allSelected}
                  onChange={(event) => {
                    props.onToggleAll(event.target.checked)
                  }}
                />
              </th>
            ) : null}
            <th scope="col" role="columnheader" className={cx(headCell, 'w-[84px]')}>
              <span className="sr-only">{m.columnPosition}</span>
            </th>
            <th scope="col" role="columnheader" className={headCell}>
              {m.columnName}
            </th>
            <th scope="col" role="columnheader" className={cx(headCell, 'w-[100px]')}>
              {m.columnStatus}
            </th>
            <th
              scope="col"
              role="columnheader"
              className={cx(headCell, 'w-[150px]', panelOpen && 'max-[1439px]:hidden')}
            >
              {m.columnAllocation}
            </th>
            <th scope="col" role="columnheader" className={cx(headCell, 'w-[208px] whitespace-normal')}>
              <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
                {m.columnFigures}
                <Badge>{m.approximate}</Badge>
              </span>
            </th>
            <th scope="col" role="columnheader" className={cx(headCell, 'w-[92px] text-right')}>
              {m.columnUpdated}
            </th>
            <th scope="col" role="columnheader" className={cx(headCell, 'w-11')}>
              <span className="sr-only">{m.columnActions}</span>
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="max-md:flex max-md:flex-col max-md:gap-3">
          {rows.map((row, index) => (
            <CampaignRow key={row.id} row={row} index={index} {...props} panelOpen={panelOpen} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function CampaignRow({
  row,
  index,
  rows,
  figures,
  canSelect,
  selected,
  onToggle,
  panelAvailable,
  panelId,
  openId,
  onTogglePanel,
  registerOpener,
  onAction,
  onExport,
  panelOpen,
}: CampaignTableProps & { row: CampaignSummary; index: number; panelOpen: boolean }) {
  const m = useMessages(campaignMessages)
  const format = useFormatters()
  const navigate = useNavigate()
  const { can } = useSession()
  const isOpen = openId === row.id
  const holdout = row.holdout
  const variantsBp = 10000 - holdout
  const allocationLabel = interpolate(m.allocationLabel, {
    variants: format.percent(variantsBp / 10000, holdout % 100 === 0 ? 0 : 2),
    holdout: format.percent(holdout / 10000, holdout % 100 === 0 ? 0 : 2),
  })
  const split = interpolate(holdout === 0 ? m.allocationNoHoldout : m.allocationSplit, {
    variants: format.number(variantsBp / 100, 2),
    holdout: format.number(holdout / 100, 2),
  })
  const offered = rowActionsOffered(row.status, can)
  const items: MenuItem[] = [
    {
      id: 'open',
      label: m.rowOpen,
      onSelect: () => {
        void navigate(`/campaigns/${row.id}`)
      },
    },
    ...(can('analytics:read')
      ? [
          {
            id: 'report',
            label: m.rowReport,
            onSelect: () => {
              void navigate(`/reports/${row.id}`)
            },
          },
        ]
      : []),
    ...(offered.duplicate
      ? [
          {
            id: 'duplicate',
            label: m.action_duplicate,
            onSelect: () => {
              onAction({ action: 'duplicate', id: row.id, version: row.version })
            },
          },
        ]
      : []),
    ...(can(['campaign:read', 'segment:read'])
      ? [{ id: 'export', label: m.rowExport, onSelect: () => onExport(row.id) }]
      : []),
    ...(offered.archive
      ? [
          {
            id: 'archive',
            label: m.action_archive,
            danger: true,
            onSelect: () => {
              onAction({ action: 'archive', id: row.id, version: row.version })
            },
          },
        ]
      : []),
  ]

  function onOpenerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step === 0) return
    const target = rows[index + step]
    if (!target) return
    event.preventDefault()
    const openers = event.currentTarget
      .closest('tbody')
      ?.querySelectorAll<HTMLButtonElement>('button[data-row-opener]')
    openers?.item(index + step).focus()
  }

  const nameLink = (
    <Link
      to={`/campaigns/${row.id}`}
      className={cx(
        'font-semibold break-words text-ink hover:text-accent hover:underline',
        panelAvailable ? 'relative z-10' : 'after:absolute after:inset-0 after:content-[""]',
      )}
    >
      {row.name}
    </Link>
  )

  return (
    <tr
      role="row"
      data-open={isOpen || undefined}
      className={cx(
        'relative border-t border-line first:border-t-0 md:h-16',
        isOpen ? 'bg-accent-soft [box-shadow:inset_2px_0_0_var(--ay-accent)]' : 'hover:bg-canvas',
        'max-md:grid max-md:grid-cols-[44px_72px_minmax(0,1fr)_44px] max-md:items-center max-md:rounded-[10px] max-md:border max-md:border-line max-md:bg-raised max-md:p-1 max-md:pr-0',
      )}
    >
      {canSelect ? (
        <td
          role="cell"
          className={cx(
            CELL,
            'relative z-10 w-10 px-2 max-md:row-span-2 max-md:flex max-md:size-11 max-md:items-center max-md:justify-center',
          )}
        >
          <label className="flex items-center justify-center max-md:size-11">
            <input
              type="checkbox"
              className="size-4 accent-accent"
              aria-label={interpolate(m.selectCampaign, { name: row.name })}
              checked={selected.has(row.id)}
              disabled={!selected.has(row.id) && selected.size >= MAX_EXPORT_SELECTION}
              onChange={(event) => {
                onToggle(row.id, event.target.checked)
              }}
            />
          </label>
        </td>
      ) : null}
      <td role="cell" className={cx(CELL, 'max-md:row-span-2', !canSelect && 'max-md:col-start-2')}>
        {panelAvailable ? (
          <button
            type="button"
            data-row-opener=""
            ref={(element) => {
              registerOpener(row.id, element)
            }}
            aria-label={interpolate(m.panelOpen, { name: row.name })}
            aria-expanded={isOpen}
            aria-controls={isOpen ? panelId : undefined}
            onClick={() => {
              onTogglePanel(row.id)
            }}
            onKeyDown={onOpenerKeyDown}
            className="block w-[72px] rounded-md after:absolute after:inset-0 after:content-['']"
          >
            <PositionArt position={row.position} />
          </button>
        ) : (
          <div className="w-[72px]">
            <PositionArt position={row.position} />
          </div>
        )}
      </td>
      <th scope="row" role="rowheader" className={cx(CELL, 'text-left font-normal max-md:pl-2')}>
        <div className="flex flex-col">
          <span className="line-clamp-2">{nameLink}</span>
          <span className="text-xs leading-4 text-muted">
            {interpolate(m.rowSummary, {
              platforms: row.platforms.map((platform) => m[`platform_${platform}`]).join(', '),
              trigger: m[`trigger_${row.triggerType}`],
            })}
          </span>
        </div>
      </th>
      <td
        role="cell"
        className={cx(CELL, 'max-md:col-start-3 max-md:row-start-2 max-md:justify-self-start max-md:pl-2')}
      >
        <span className="flex flex-col items-start gap-1">
          <StatusMark status={row.status} label={m[`status_${row.status}`]} />
          {row.hasUnpublishedChanges ? <Badge tone="warning">{m.unpublishedChanges}</Badge> : null}
        </span>
      </td>
      <td role="cell" className={cx(CELL, 'max-md:hidden', panelOpen && 'max-[1439px]:hidden')}>
        <div className="flex flex-col gap-1">
          <SplitBar
            label={allocationLabel}
            parts={[
              { basisPoints: variantsBp, className: 'fill-chart-1' },
              { basisPoints: holdout, className: 'fill-chart-ref' },
            ]}
          />
          <span className="text-xs leading-4 text-muted tabular-nums">{split}</span>
        </div>
      </td>
      <td
        role="cell"
        className={cx(CELL, 'max-md:order-last max-md:col-span-4 max-md:px-3 max-md:pt-2 max-md:pb-2')}
      >
        <FiguresCell summary={row} figures={figures} />
      </td>
      <td
        role="cell"
        className={cx(
          CELL,
          'text-right text-[13px] whitespace-nowrap text-muted tabular-nums',
          'max-md:col-start-3 max-md:col-end-5 max-md:row-start-2 max-md:justify-self-end max-md:pr-3',
        )}
      >
        <RelativeTime value={row.updatedAt} />
      </td>
      <td role="cell" className={cx(CELL, 'relative z-10 px-1 max-md:col-start-4 max-md:row-start-1')}>
        <Menu label={interpolate(m.rowActions, { name: row.name })} items={items} />
      </td>
    </tr>
  )
}
