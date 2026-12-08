import {
  EVENT_TYPES,
  RENDER_ERRORS,
  customEventNameSchema,
  feedWatchResponseSchema,
  storedEventPageSchema,
  type EventType,
  type RenderError,
  type StoredEvent,
} from '@ayumi-cx/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from 'react'
import { Link } from 'react-router-dom'
import { isAbortError, useApiClient, type ApiClient } from '../../api/index.js'
import { useSession } from '../../app/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Icon,
  IconButton,
  Notice,
  PageHeader,
  RelativeTime,
  SelectField,
  Skeleton,
  TextField,
  buttonClasses,
  cx,
  describeError,
  isDialogOpen,
  uiMessages,
  useToast,
} from '../../ui/index.js'
import { campaignMessages } from '../campaigns/messages.js'
import { useSidePanelAvailable } from '../campaigns/use-side-panel.js'
import { insightMessages, type InsightText } from './messages.js'
import { eventTypeIcon, shortenMiddle } from './status.js'

export const FEED_POLL_MS = 5_000
export const FEED_WATCH_RENEW_MS = 5 * 60_000
const WINDOW_MS = 5 * 60_000
const METER_BARS = 30

type TypeFilter = EventType | 'all'
type BuiltInType = Exclude<EventType, 'custom'>

function useTypeName(): (type: BuiltInType) => string {
  const names = useMessages(campaignMessages)
  return (type) => names[`eventType_${type}`]
}

function typeOptionLabel(type: EventType, typeName: (type: BuiltInType) => string, custom: string): string {
  const name = type === 'custom' ? custom : typeName(type)
  return name === type ? type : `${name}(${type})`
}

interface FeedFilter {
  type: TypeFilter
  name: string
}

type WatchState =
  | { status: 'starting' }
  | { status: 'watching'; renewalError: unknown }
  | { status: 'failed'; error: unknown }

function useFeedWatch(client: ApiClient, paused: boolean) {
  const [state, setState] = useState<WatchState>({ status: 'starting' })
  const [attempt, setAttempt] = useState(0)
  const confirmed = useRef(false)

  useEffect(() => {
    if (paused) return undefined
    const controller = new AbortController()
    const watch = async (background: boolean) => {
      try {
        await client.post('/feed/watch', undefined, feedWatchResponseSchema, {
          signal: controller.signal,
          background,
        })
        confirmed.current = true
        setState({ status: 'watching', renewalError: null })
      } catch (error) {
        if (isAbortError(error) || controller.signal.aborted) return
        setState((current) =>
          current.status === 'watching'
            ? { status: 'watching', renewalError: error }
            : { status: 'failed', error },
        )
      }
    }
    void watch(confirmed.current)
    const timer = setInterval(() => {
      void watch(true)
    }, FEED_WATCH_RENEW_MS)
    return () => {
      clearInterval(timer)
      controller.abort()
    }
  }, [client, attempt, paused])

  const retry = useCallback(() => {
    setState({ status: 'starting' })
    setAttempt((value) => value + 1)
  }, [])
  return { state, retry }
}

function useFeedQuery(filter: FeedFilter, enabled: boolean) {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const queryKey = ['feed', filter.type, filter.name] as const
  return useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      client.get('/feed', storedEventPageSchema, {
        query: { type: filter.type === 'all' ? undefined : filter.type, name: filter.name || undefined },
        signal,
        background: (queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0) > 0,
      }),
    enabled,
    staleTime: 0,
    refetchInterval: FEED_POLL_MS,
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
}

function clockFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZone,
  })
}

function eventLocation(event: StoredEvent): string {
  return event.page?.path ?? event.screen?.name ?? ''
}

function FilterForm({
  filter,
  onApply,
  messages,
}: {
  filter: FeedFilter
  onApply: (filter: FeedFilter) => void
  messages: InsightText
}) {
  const typeName = useTypeName()
  const [type, setType] = useState<TypeFilter>(filter.type)
  const [name, setName] = useState(filter.name)
  const [nameError, setNameError] = useState<string | undefined>(undefined)
  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (trimmed.length > 0 && !customEventNameSchema.safeParse(trimmed).success) {
      setNameError(messages.feedNameInvalid)
      return
    }
    setNameError(undefined)
    onApply({ type, name: trimmed })
  }
  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={submit} aria-label={messages.feedFilters}>
      <SelectField<TypeFilter>
        label={messages.feedType}
        value={type}
        onValueChange={setType}
        options={[
          { value: 'all', label: messages.feedTypeAll },
          ...EVENT_TYPES.map((entry) => ({
            value: entry,
            label: typeOptionLabel(entry, typeName, messages.feedCustom),
          })),
        ]}
      />
      <TextField
        label={messages.feedName}
        value={name}
        maxLength={64}
        autoComplete="off"
        spellCheck={false}
        error={nameError}
        onChange={(event) => setName(event.target.value)}
      />
      <Button type="submit">{messages.feedApply}</Button>
    </form>
  )
}

function StatusPill({
  paused,
  updatedAt,
  messages,
}: {
  paused: boolean
  updatedAt: number
  messages: InsightText
}) {
  const timeZone = useFormatters().ownTimeZone
  const clock = useMemo(() => clockFormatter(timeZone), [timeZone])
  const detail =
    updatedAt > 0
      ? interpolate(paused ? messages.feedStatusUpdatedPaused : messages.feedStatusUpdated, {
          time: clock.format(updatedAt),
        })
      : null
  return (
    <p
      className={cx(
        'inline-flex h-8 items-center gap-2 rounded-full px-3 text-[13px]',
        paused ? 'bg-subtle text-muted' : 'bg-success-soft text-ink',
      )}
    >
      <span
        role="status"
        className={cx('inline-flex items-center gap-1.5 font-semibold', !paused && 'text-success')}
      >
        <span aria-hidden="true" className={cx('size-2 rounded-full', paused ? 'bg-faint' : 'bg-success')} />
        {paused ? messages.feedStatePaused : messages.feedStateReceiving}
      </span>
      {detail ? <span className="text-muted tabular-nums">{detail}</span> : null}
    </p>
  )
}

function SampleNote({ messages }: { messages: InsightText }) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  return (
    <div className="rounded-lg bg-subtle px-3 py-2 text-[13px] leading-5 text-muted">
      <div className="flex items-start justify-between gap-3">
        <p className="flex min-w-0 items-start gap-2">
          <Icon name="info" size={14} className="mt-[3px]" />
          {messages.feedSampleTitle}
        </p>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          onClick={() => {
            setOpen((value) => !value)
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded font-semibold text-accent-strong max-md:min-h-11"
        >
          {messages.feedDetails}
          <Icon name="chevDown" size={12} className={open ? 'rotate-180' : undefined} />
        </button>
      </div>
      {open ? (
        <p id={bodyId} className="mt-2">
          {messages.feedSampleBody}
        </p>
      ) : null}
    </div>
  )
}

function meterBuckets(events: readonly StoredEvent[], now: number): number[] {
  const buckets = Array.from({ length: METER_BARS }, () => 0)
  const span = WINDOW_MS / METER_BARS
  for (const event of events) {
    const age = now - Date.parse(event.receivedAt)
    if (age < 0 || age >= WINDOW_MS) continue
    const index = METER_BARS - 1 - Math.floor(age / span)
    buckets[index] = (buckets[index] ?? 0) + 1
  }
  return buckets
}

function SampleMeter({
  events,
  now,
  messages,
}: {
  events: readonly StoredEvent[]
  now: number
  messages: InsightText
}) {
  const format = useFormatters()
  const buckets = meterBuckets(events, now)
  const total = buckets.reduce((sum, count) => sum + count, 0)
  const peak = Math.max(1, ...buckets)
  return (
    <p className="flex items-end gap-3 text-[13px] text-muted">
      <span>{messages.feedWindowLabel}</span>
      <span className="font-semibold text-ink tabular-nums">
        {interpolate(messages.feedWindowCount, { count: format.number(total) })}
      </span>
      <svg aria-hidden="true" width={METER_BARS * 4} height="20" viewBox={`0 0 ${String(METER_BARS * 4)} 20`}>
        {buckets.map((count, index) => {
          const height = count === 0 ? 2 : Math.max(3, Math.round((count / peak) * 20))
          return (
            <rect
              key={index}
              x={index * 4}
              y={20 - height}
              width="3"
              height={height}
              rx="1"
              className={index === METER_BARS - 1 ? 'fill-accent' : 'fill-faint'}
            />
          )
        })}
      </svg>
    </p>
  )
}

function TypeName({ type, compact }: { type: BuiltInType; compact: boolean }) {
  const name = useTypeName()(type)
  if (name === type) return <span>{type}</span>
  return (
    <span className={cx('flex min-w-0 items-baseline gap-x-2', !compact && 'flex-wrap')}>
      <span className="shrink-0 font-sans">{name}</span>
      <span className={cx('font-mono text-xs font-normal text-muted', compact && 'min-w-0 truncate')}>
        {type}
      </span>
    </span>
  )
}

function EventName({
  event,
  messages,
  compact = false,
}: {
  event: StoredEvent
  messages: InsightText
  compact?: boolean
}) {
  return (
    <>
      <Icon name={eventTypeIcon(event.type)} size={14} className="text-accent-strong" />
      {event.type === 'custom' ? (
        <>
          <span>{messages.feedCustom}</span>
          <span className="rounded bg-subtle px-1.5">{event.name}</span>
        </>
      ) : (
        <TypeName type={event.type} compact={compact} />
      )}
    </>
  )
}

interface FeedTableProps {
  events: readonly StoredEvent[]
  fresh: ReadonlySet<string>
  openId: string | null
  panelId: string
  panelOpen: boolean
  messages: InsightText
  onToggle: (event: StoredEvent, opener: HTMLButtonElement) => void
}

const HEAD_CELL = 'h-8 border-b border-line px-3 py-1 text-left text-xs font-normal whitespace-nowrap'

function FeedTable({ events, fresh, openId, panelId, panelOpen, messages, onToggle }: FeedTableProps) {
  const typeName = useTypeName()
  const timeZone = useFormatters().ownTimeZone
  const clock = useMemo(() => clockFormatter(timeZone), [timeZone])
  return (
    <table role="table" className="w-full table-fixed border-collapse text-[13px]">
      <caption className="sr-only">{messages.feedTableCaption}</caption>
      <thead role="rowgroup" className="text-muted max-md:sr-only">
        <tr role="row">
          <th scope="col" role="columnheader" className={cx(HEAD_CELL, 'w-[88px]')}>
            {messages.feedReceived}
          </th>
          <th scope="col" role="columnheader" className={cx(HEAD_CELL, 'w-[240px]')}>
            {messages.feedType}
          </th>
          <th
            scope="col"
            role="columnheader"
            className={cx(HEAD_CELL, 'w-[128px]', panelOpen && 'max-[1439px]:hidden')}
          >
            {messages.feedPlatform}
          </th>
          <th scope="col" role="columnheader" className={HEAD_CELL}>
            {messages.feedWhere}
          </th>
          <th
            scope="col"
            role="columnheader"
            className={cx(HEAD_CELL, 'w-[130px]', panelOpen && 'max-[1439px]:hidden')}
          >
            {messages.feedFieldProfile}
          </th>
          <th scope="col" role="columnheader" className={cx(HEAD_CELL, 'w-[110px]')}>
            {messages.feedFlags}
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {events.map((event) => {
          const isOpen = openId === event.id
          const time = clock.format(Date.parse(event.receivedAt))
          return (
            <tr
              role="row"
              key={event.id}
              className={cx(
                'relative h-9 border-t border-line first:border-t-0 max-md:grid max-md:h-auto max-md:grid-cols-[auto_1fr_auto] max-md:gap-x-3 max-md:px-3 max-md:py-2',
                isOpen
                  ? 'bg-accent-soft [box-shadow:inset_2px_0_0_var(--ay-accent)]'
                  : fresh.has(event.id)
                    ? 'ay-pop bg-accent-soft'
                    : 'hover:bg-canvas',
              )}
            >
              <th
                scope="row"
                role="rowheader"
                className="px-3 py-1 text-left font-mono font-normal tabular-nums max-md:row-span-2 max-md:p-0 max-md:text-[15px]"
              >
                <time dateTime={event.receivedAt}>{time}</time>
              </th>
              <td role="cell" className="min-w-0 px-3 py-1 max-md:col-start-2 max-md:p-0">
                <button
                  type="button"
                  aria-label={interpolate(messages.feedOpenRow, {
                    event: event.name ?? (event.type === 'custom' ? event.type : typeName(event.type)),
                  })}
                  aria-expanded={isOpen}
                  aria-controls={isOpen ? panelId : undefined}
                  onClick={(click) => {
                    onToggle(event, click.currentTarget)
                  }}
                  className="inline-flex max-w-full items-center gap-2 rounded font-mono after:absolute after:inset-0 after:content-['']"
                >
                  <EventName event={event} messages={messages} compact />
                </button>
              </td>
              <td role="cell" className={cx('px-3 py-1 max-md:hidden', panelOpen && 'max-[1439px]:hidden')}>
                {messages[`feedPlatform_${event.platform}`]}
              </td>
              <td
                role="cell"
                className="truncate px-3 py-1 font-mono text-muted max-md:col-start-2 max-md:row-start-2 max-md:p-0"
              >
                {eventLocation(event)}
              </td>
              <td
                role="cell"
                className={cx(
                  'truncate px-3 py-1 font-mono text-muted max-md:hidden',
                  panelOpen && 'max-[1439px]:hidden',
                )}
              >
                {shortenMiddle(event.profileId)}
              </td>
              <td role="cell" className="px-3 py-1 max-md:col-start-3 max-md:row-start-1 max-md:p-0">
                <span className="flex flex-wrap gap-1">
                  {event.preview ? <Badge>{messages.feedPreview}</Badge> : null}
                  {event.campaign && !event.campaign.applied ? (
                    <Badge tone="warning">{messages.feedNotApplied}</Badge>
                  ) : null}
                </span>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function DetailGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-4 first:mt-0">
      <h3 className="mb-1 text-xs text-muted">{title}</h3>
      <dl>{children}</dl>
    </section>
  )
}

function DetailRow({ label, value, mono = false }: { label: string; value: ReactNode; mono?: boolean }) {
  if (value === undefined || value === null || value === '') return null
  return (
    <div className="grid grid-cols-[112px_1fr] gap-3 border-b border-line py-1.5 text-[13px] leading-5">
      <dt className="text-muted">{label}</dt>
      <dd className={cx('min-w-0 break-words', mono && 'font-mono')}>{value}</dd>
    </div>
  )
}

function renderErrorName(value: string, messages: InsightText): string | undefined {
  return (RENDER_ERRORS as readonly string[]).includes(value)
    ? messages[`feedRenderError_${value as RenderError}`]
    : undefined
}

function fixedValue(value: string, name: string | undefined, mono = true): ReactNode {
  if (name === undefined || name === value) {
    return mono ? <span className="font-mono">{value}</span> : value
  }
  return name
}

function propertyText(value: string | number | boolean): string {
  return typeof value === 'string' ? value : String(value)
}

function EventDetails({ event, messages }: { event: StoredEvent; messages: InsightText }) {
  const format = useFormatters()
  const { campaign, device, page, screen } = event
  const yesNo = (value: boolean) => (value ? messages.feedYes : messages.feedNo)
  const properties = Object.entries(event.properties ?? {})
  return (
    <>
      <p className="text-[13px] text-muted">
        {format.exactSeconds(event.receivedAt)}
        {' ・ '}
        <RelativeTime value={event.receivedAt} />
      </p>
      <div className="my-4 border-t-2 border-ink" />
      {campaign ? (
        <DetailGroup title={messages.feedGroupCampaign}>
          <DetailRow label={messages.feedFieldCampaign} value={campaign.campaignId} mono />
          <DetailRow
            label={messages.feedFieldArm}
            value={fixedValue(campaign.arm, campaign.arm === 'holdout' ? messages.feedArmHoldout : undefined)}
          />
          <DetailRow
            label={messages.feedFieldRevision}
            value={interpolate(messages.feedRevisionValue, { revision: campaign.revision })}
          />
          <DetailRow label={messages.feedFieldApplied} value={yesNo(campaign.applied)} />
          <DetailRow label={messages.feedFieldLabel} value={campaign.label} />
          <DetailRow
            label={messages.feedFieldReason}
            value={
              campaign.reason
                ? fixedValue(campaign.reason, messages[`feedReason_${campaign.reason}`], false)
                : undefined
            }
          />
          <DetailRow
            label={messages.feedFieldRenderError}
            value={
              campaign.renderError
                ? fixedValue(campaign.renderError, renderErrorName(campaign.renderError, messages), false)
                : undefined
            }
          />
        </DetailGroup>
      ) : null}
      <DetailGroup title={messages.feedGroupWhere}>
        <DetailRow label={messages.feedPlatform} value={messages[`feedPlatform_${event.platform}`]} />
        <DetailRow label={messages.feedFieldPage} value={page?.path} mono />
        <DetailRow label={messages.feedFieldScreen} value={screen?.name} mono />
        <DetailRow label={messages.feedFieldTitle} value={page?.title} />
        <DetailRow label={messages.feedFieldReferrer} value={page?.referrer} mono />
        <DetailRow
          label={messages.feedFieldDevice}
          value={[device?.deviceType, device?.locale, device?.timezone].filter(Boolean).join(' ・ ')}
        />
        <DetailRow
          label={messages.feedFieldVersions}
          value={[device?.appVersion, device?.osVersion].filter(Boolean).join(' ・ ')}
        />
        <DetailRow
          label={messages.feedFieldDwell}
          value={event.dwellMs === undefined ? undefined : `${format.number(event.dwellMs / 1000, 1)} s`}
        />
        <DetailRow
          label={messages.feedFieldScroll}
          value={event.maxScrollPercent === undefined ? undefined : `${String(event.maxScrollPercent)}%`}
        />
      </DetailGroup>
      <DetailGroup title={messages.feedGroupWho}>
        <DetailRow label={messages.feedFieldProfile} value={event.profileId} mono />
        <DetailRow label={messages.feedFieldVisitor} value={event.visitorId} mono />
        <DetailRow label={messages.feedFieldSession} value={event.sessionId} mono />
      </DetailGroup>
      <DetailGroup title={messages.feedGroupTime}>
        <DetailRow label={messages.feedFieldOccurred} value={format.exactSeconds(event.occurredAt, 3)} mono />
        <DetailRow label={messages.feedReceived} value={format.exactSeconds(event.receivedAt, 3)} mono />
      </DetailGroup>
      {properties.length > 0 ? (
        <DetailGroup title={messages.feedGroupProperties}>
          {properties.map(([key, value]) => (
            <DetailRow key={key} label={key} value={propertyText(value)} mono />
          ))}
        </DetailGroup>
      ) : null}
    </>
  )
}

function EventActions({ event, messages }: { event: StoredEvent; messages: InsightText }) {
  const toast = useToast()
  const { can } = useSession()
  async function copy() {
    try {
      await window.navigator.clipboard.writeText(JSON.stringify(event, null, 2))
      toast.show({ message: messages.feedCopied, tone: 'success' })
    } catch {
      toast.show({ message: messages.feedCopyFailed, tone: 'danger' })
    }
  }
  return (
    <>
      <Button
        onClick={() => {
          void copy()
        }}
      >
        <Icon name="copy" size={14} />
        {messages.feedCopyJson}
      </Button>
      {can('profile:read') && event.visitorId !== undefined ? (
        <Link
          to="/profiles"
          state={{ visitorId: event.visitorId }}
          className={buttonClasses('secondary', 'md', false)}
        >
          {messages.feedOpenProfile}
        </Link>
      ) : null}
    </>
  )
}

function EventPanel({
  id,
  event,
  messages,
  onClose,
}: {
  id: string
  event: StoredEvent
  messages: InsightText
  onClose: () => void
}) {
  return (
    <aside
      id={id}
      aria-label={messages.feedPanelRegion}
      className="sticky top-0 -mr-8 hidden max-h-[calc(100dvh-7rem)] w-[340px] shrink-0 flex-col self-start overflow-y-auto border-l border-line bg-canvas min-[1280px]:flex"
    >
      <div className="flex items-start justify-between gap-2 px-4 pt-4">
        <h2 className="flex min-w-0 items-center gap-2 font-mono text-[17px] leading-6 font-semibold break-words">
          <EventName event={event} messages={messages} />
        </h2>
        <IconButton icon="x" label={messages.feedPanelClose} onClick={onClose} />
      </div>
      <div className="flex-1 px-4 pt-1 pb-4">
        <EventDetails event={event} messages={messages} />
      </div>
      <div className="sticky bottom-0 flex flex-wrap gap-2 border-t border-line bg-canvas px-4 py-3">
        <EventActions event={event} messages={messages} />
      </div>
    </aside>
  )
}

function EventSheet({
  event,
  messages,
  onClose,
}: {
  event: StoredEvent
  messages: InsightText
  onClose: () => void
}) {
  return (
    <Dialog
      open
      onClose={onClose}
      title={
        <span className="flex items-center gap-2 font-mono">
          <EventName event={event} messages={messages} />
        </span>
      }
      footer={<EventActions event={event} messages={messages} />}
    >
      <EventDetails event={event} messages={messages} />
    </Dialog>
  )
}

interface Arrivals {
  stamp: number
  known: ReadonlySet<string> | null
  fresh: ReadonlySet<string>
}

const NO_IDS: ReadonlySet<string> = new Set()

function useArrivals(items: readonly StoredEvent[], stamp: number): ReadonlySet<string> {
  const [arrivals, setArrivals] = useState<Arrivals>({ stamp: 0, known: null, fresh: NO_IDS })
  if (arrivals.stamp !== stamp) {
    const { known } = arrivals
    setArrivals({
      stamp,
      known: new Set(items.map((event) => event.id)),
      fresh:
        known === null
          ? NO_IDS
          : new Set(items.filter((event) => !known.has(event.id)).map((event) => event.id)),
    })
  }
  return arrivals.fresh
}

function FeedRows({
  form,
  filtered,
  items,
  updatedAt,
  messages,
}: {
  form: ReactNode
  filtered: boolean
  items: readonly StoredEvent[]
  updatedAt: number
  messages: InsightText
}) {
  const format = useFormatters()
  const panelAvailable = useSidePanelAvailable()
  const panelId = useId()
  const opener = useRef<HTMLButtonElement | null>(null)
  const [hover, setHover] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [frozen, setFrozen] = useState<readonly StoredEvent[] | null>(null)
  const fresh = useArrivals(items, updatedAt)

  const holding = hover || openId !== null
  if (holding && frozen === null) setFrozen(items)
  if (!holding && frozen !== null) setFrozen(null)
  const shown = frozen ?? items
  const openEvent = openId === null ? null : (shown.find((event) => event.id === openId) ?? null)
  if (openId !== null && openEvent === null) setOpenId(null)

  const shownIds = new Set(shown.map((event) => event.id))
  const waiting = frozen === null ? 0 : items.filter((event) => !shownIds.has(event.id)).length
  const freshShown = shown.filter((event) => fresh.has(event.id)).length

  const closePanel = useCallback(() => {
    setOpenId(null)
    opener.current?.focus()
  }, [])
  const panelShown = openEvent !== null && panelAvailable
  useEffect(() => {
    if (!panelShown) return undefined
    const onKey = (key: KeyboardEvent) => {
      if (key.key === 'Escape' && !key.defaultPrevented && !isDialogOpen()) closePanel()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
    }
  }, [panelShown, closePanel])
  function toggle(event: StoredEvent, button: HTMLButtonElement) {
    opener.current = button
    setOpenId((current) => (current === event.id ? null : event.id))
  }

  return (
    <div className="flex items-start gap-4">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
          {form}
          <SampleMeter events={shown} now={updatedAt} messages={messages} />
        </div>
        {shown.length === 0 ? (
          <EmptyState
            title={filtered ? messages.feedEmptyFilteredTitle : messages.feedEmptyTitle}
            description={filtered ? messages.feedEmptyFilteredBody : messages.feedEmptyBody}
          />
        ) : (
          <div
            onPointerEnter={(pointer) => {
              if (pointer.pointerType === 'mouse') setHover(true)
            }}
            onPointerLeave={() => {
              setHover(false)
            }}
          >
            <div className="flex min-h-8 items-center justify-between gap-3">
              <p role="status" className="text-xs font-semibold text-accent-strong">
                {freshShown > 0
                  ? interpolate(messages.feedNewArrived, { count: format.number(freshShown) })
                  : ''}
              </p>
              {waiting > 0 ? (
                <Button
                  size="sm"
                  onClick={() => {
                    setFrozen(items)
                  }}
                >
                  {interpolate(messages.feedShowNew, { count: format.number(waiting) })}
                </Button>
              ) : null}
            </div>
            <div className="overflow-x-auto rounded-[10px] border border-line bg-raised">
              <FeedTable
                events={shown}
                fresh={fresh}
                openId={openId}
                panelId={panelId}
                panelOpen={panelAvailable && openId !== null}
                messages={messages}
                onToggle={toggle}
              />
            </div>
          </div>
        )}
      </div>
      {openEvent && panelAvailable ? (
        <EventPanel id={panelId} event={openEvent} messages={messages} onClose={closePanel} />
      ) : null}
      {openEvent && !panelAvailable ? (
        <EventSheet event={openEvent} messages={messages} onClose={closePanel} />
      ) : null}
    </div>
  )
}

export function EventFeedScreen() {
  const messages = useMessages(insightMessages)
  const ui = useMessages(uiMessages)
  const client = useApiClient()
  const [paused, setPaused] = useState(false)
  const watch = useFeedWatch(client, paused)
  const [filter, setFilter] = useState<FeedFilter>({ type: 'all', name: '' })
  const watching = watch.state.status === 'watching'
  const feed = useFeedQuery(filter, watching && !paused)
  const [lastUpdated, setLastUpdated] = useState(0)
  if (feed.dataUpdatedAt > lastUpdated) setLastUpdated(feed.dataUpdatedAt)
  const form = <FilterForm filter={filter} onApply={setFilter} messages={messages} />
  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {messages.feedTitle}
            <Badge tone="accent">{messages.feedSample}</Badge>
          </span>
        }
        description={messages.feedDescription}
        actions={
          watching ? (
            <>
              <StatusPill paused={paused} updatedAt={lastUpdated} messages={messages} />
              <Button
                onClick={() => {
                  setPaused((value) => !value)
                }}
              >
                <Icon name={paused ? 'play' : 'pause'} size={14} />
                {paused ? messages.feedResume : messages.feedPause}
              </Button>
            </>
          ) : null
        }
      />
      <div className="flex flex-col gap-4">
        <SampleNote messages={messages} />
        {watch.state.status === 'failed' ? (
          <Notice
            tone="danger"
            urgent
            title={messages.feedWatchFailed}
            actions={
              <Button size="sm" onClick={watch.retry}>
                {ui.retry}
              </Button>
            }
          >
            {describeError(watch.state.error, ui)}
          </Notice>
        ) : null}
        {watch.state.status === 'watching' && watch.state.renewalError !== null ? (
          <Notice tone="warning" title={messages.feedRenewFailed}>
            {describeError(watch.state.renewalError, ui)}
          </Notice>
        ) : null}
        {watch.state.status === 'starting' ? (
          <Skeleton lines={3} label={messages.feedStarting} />
        ) : watching ? (
          feed.isPending && paused ? (
            <div className="flex flex-col gap-4">
              {form}
              <EmptyState title={messages.feedStatePaused} description={messages.feedPausedFilter} />
            </div>
          ) : feed.isPending ? (
            <div className="flex flex-col gap-4">
              {form}
              <Skeleton lines={5} />
            </div>
          ) : feed.isError && feed.data === undefined ? (
            <div className="flex flex-col gap-4">
              {form}
              <ErrorState
                error={feed.error}
                onRetry={() => {
                  void feed.refetch()
                }}
              />
            </div>
          ) : (
            <FeedRows
              key={`${filter.type}:${filter.name}`}
              form={form}
              filtered={filter.type !== 'all' || filter.name !== ''}
              items={feed.data.items}
              updatedAt={feed.dataUpdatedAt}
              messages={messages}
            />
          )
        ) : null}
      </div>
    </>
  )
}
