import {
  profileLookupRequestSchema,
  profileLookupResponseSchema,
  storedEventPageSchema,
  type DeviceRecord,
  type EventCounter,
  type ProfileLookupResponse,
  type ProfileValue,
  type StoredEvent,
  type Subject,
} from '@ayumi-cx/core'
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { isApiError, useApiClient, useCursorPager } from '../../api/index.js'
import { interpolate, useFormatters, useMessages, type Formatters } from '../../i18n/index.js'
import {
  Badge,
  Button,
  Card,
  DataTable,
  ErrorState,
  IconButton,
  Notice,
  PageHeader,
  Pagination,
  RadioGroup,
  Skeleton,
  Tabs,
  TextField,
  describeError,
  uiMessages,
  useToast,
} from '../../ui/index.js'
import { insightMessages, type InsightText } from './messages.js'
import { ProfileActions } from './profile-actions.js'

const HISTORY_PAGE_SIZE = 50

type SubjectKind = 'visitor' | 'user'

function subjectOf(kind: SubjectKind, identifier: string): Subject {
  return kind === 'visitor' ? { visitorId: identifier.trim() } : { userId: identifier.trim() }
}

function isHashed(value: ProfileValue): value is { hashed: string } {
  return typeof value === 'object'
}

interface LookupFormState {
  kind: SubjectKind
  identifier: string
  error: string | undefined
}

function subjectFromState(state: unknown): Subject | null {
  const parsed = profileLookupRequestSchema.safeParse({ subject: state })
  return parsed.success ? parsed.data.subject : null
}

function formFor(subject: Subject | null): LookupFormState {
  if (subject === null) return { kind: 'visitor', identifier: '', error: undefined }
  return 'visitorId' in subject
    ? { kind: 'visitor', identifier: subject.visitorId, error: undefined }
    : { kind: 'user', identifier: subject.userId, error: undefined }
}

function LookupForm({
  state,
  onChange,
  busy,
  onLookup,
  compact,
  messages,
}: {
  state: LookupFormState
  onChange: (state: LookupFormState) => void
  busy: boolean
  onLookup: (subject: Subject) => void
  compact: boolean
  messages: InsightText
}) {
  const { kind, identifier, error } = state
  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    const subject = subjectOf(kind, identifier)
    if (!profileLookupRequestSchema.safeParse({ subject }).success) {
      onChange({
        ...state,
        error: kind === 'visitor' ? messages.profileVisitorInvalid : messages.profileUserInvalid,
      })
      return
    }
    onChange({ ...state, error: undefined })
    onLookup(subject)
  }
  return (
    <form
      className={compact ? 'flex flex-wrap items-end gap-3' : 'flex flex-col gap-4'}
      onSubmit={submit}
      aria-label={messages.profileLookupTitle}
    >
      <RadioGroup<SubjectKind>
        legend={messages.profileLookupBy}
        value={kind}
        inline
        onChange={(value) => onChange({ ...state, kind: value, error: undefined })}
        options={[
          { value: 'visitor', label: messages.profileByVisitor },
          { value: 'user', label: messages.profileByUser },
        ]}
      />
      <div className={compact ? 'w-72 max-w-full' : undefined}>
        <TextField
          label={kind === 'visitor' ? messages.profileVisitorId : messages.profileUserId}
          hint={compact ? undefined : messages.profileIdHint}
          value={identifier}
          maxLength={kind === 'visitor' ? 64 : 256}
          autoComplete="off"
          spellCheck={false}
          required
          error={error}
          onChange={(event) => onChange({ ...state, identifier: event.target.value })}
        />
      </div>
      <div>
        <Button type="submit" variant="primary" loading={busy}>
          {messages.profileLookup}
        </Button>
      </div>
    </form>
  )
}

function valueCell(value: ProfileValue, messages: InsightText) {
  if (isHashed(value)) return <Badge>{messages.profilePseudonymized}</Badge>
  return <span className="font-mono text-sm break-all">{String(value)}</span>
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      {children}
    </section>
  )
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_minmax(0,1fr)] items-baseline gap-x-3 py-1.5 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </div>
  )
}

function ProfileId({ id, messages }: { id: string; messages: InsightText }) {
  const toast = useToast()
  const ui = useMessages(uiMessages)
  async function copy() {
    try {
      await window.navigator.clipboard.writeText(id)
      toast.show({ message: ui.copied, tone: 'success' })
    } catch {
      toast.show({ message: ui.copyFailed, tone: 'danger' })
    }
  }
  return (
    <span className="flex items-start gap-1">
      <span className="min-w-0 font-mono text-xs break-all">{id}</span>
      <IconButton
        icon="copy"
        label={messages.profileCopyId}
        onClick={() => {
          void copy()
        }}
      />
    </span>
  )
}

function Summary({
  lookup,
  format,
  messages,
}: {
  lookup: ProfileLookupResponse
  format: Formatters
  messages: InsightText
}) {
  const { profile } = lookup
  const matched = lookup.segments.filter((segment) => segment.matches)
  return (
    <Card title={messages.profileSummary}>
      {lookup.linked ? (
        <div className="mb-3">
          <Notice>{messages.profileLinked}</Notice>
        </div>
      ) : null}
      <dl className="divide-y divide-line">
        <DetailRow label={messages.profileId}>
          <ProfileId id={profile.id} messages={messages} />
        </DetailRow>
        <DetailRow label={messages.profileKind}>
          {profile.kind === 'identified' ? messages.profileIdentified : messages.profileAnonymous}
        </DetailRow>
        <DetailRow label={messages.profileFirstSeen}>{format.dateTime(profile.firstSeenAt)}</DetailRow>
        <DetailRow label={messages.profileLastSeen}>{format.dateTime(profile.lastSeenAt)}</DetailRow>
        <DetailRow label={messages.profilePreviousSeen}>{format.dateTime(profile.previousSeenAt)}</DetailRow>
        <DetailRow label={messages.profileSessions}>{format.number(profile.sessionCount)}</DetailRow>
        <DetailRow label={messages.profilePlatforms}>
          {profile.platforms.map((platform) => messages[`feedPlatform_${platform}`]).join(', ')}
        </DetailRow>
        <DetailRow label={messages.profileSegments}>
          {matched.length === 0 ? (
            messages.profileNone
          ) : (
            <span className="flex flex-wrap gap-1">
              {matched.map((segment) => (
                <Badge key={segment.id}>{segment.name}</Badge>
              ))}
            </span>
          )}
        </DetailRow>
      </dl>
    </Card>
  )
}

function Properties({ lookup, messages }: { lookup: ProfileLookupResponse; messages: InsightText }) {
  const { properties, serverKeys } = lookup.profile
  const keys = Object.keys(properties).sort()
  return (
    <Section title={messages.profileProperties}>
      <DataTable<string>
        caption={messages.profileProperties}
        captionHidden
        rows={keys}
        rowKey={(key) => key}
        empty={messages.profileNone}
        columns={[
          {
            id: 'key',
            header: messages.profileKey,
            rowHeader: true,
            cell: (key) => <span className="font-mono">{key}</span>,
          },
          {
            id: 'value',
            header: messages.profileValue,
            cell: (key) => {
              const value = Object.hasOwn(properties, key) ? properties[key] : undefined
              return value === undefined ? '' : valueCell(value, messages)
            },
          },
          {
            id: 'owner',
            header: messages.profileOwner,
            cell: (key) =>
              serverKeys.includes(key) ? messages.profileServerOwned : messages.profileClientOwned,
          },
        ]}
      />
      <p className="mt-2 text-xs text-muted">{messages.profilePseudonymizedHint}</p>
    </Section>
  )
}

function Counters({
  lookup,
  format,
  messages,
}: {
  lookup: ProfileLookupResponse
  format: Formatters
  messages: InsightText
}) {
  const counters = lookup.profile.counters
  const keys = Object.keys(counters).sort()
  const counterOf = (key: string): EventCounter | undefined =>
    Object.hasOwn(counters, key) ? counters[key] : undefined
  return (
    <Section title={messages.profileCounters}>
      <DataTable<string>
        caption={messages.profileCounters}
        captionHidden
        rows={keys}
        rowKey={(key) => key}
        empty={messages.profileNone}
        columns={[
          {
            id: 'event',
            header: messages.profileEventKey,
            rowHeader: true,
            cell: (key) => <span className="font-mono">{key}</span>,
          },
          {
            id: 'total',
            header: messages.profileTotal,
            align: 'end',
            cell: (key) => format.number(counterOf(key)?.total),
          },
          { id: 'last', header: messages.profileLastDay, cell: (key) => format.day(counterOf(key)?.lastDay) },
        ]}
      />
    </Section>
  )
}

function Devices({
  lookup,
  format,
  messages,
}: {
  lookup: ProfileLookupResponse
  format: Formatters
  messages: InsightText
}) {
  if (lookup.profile.kind !== 'identified') return null
  return (
    <Section title={messages.profileDevices}>
      <DataTable<DeviceRecord>
        caption={messages.profileDevices}
        captionHidden
        rows={lookup.devices}
        rowKey={(device) => device.visitorId}
        empty={messages.profileNone}
        columns={[
          {
            id: 'visitor',
            header: messages.profileVisitorId,
            rowHeader: true,
            cell: (device) => <span className="font-mono">{device.visitorId}</span>,
          },
          {
            id: 'linked',
            header: messages.profileLinkedAt,
            cell: (device) => format.dateTime(device.linkedAt),
          },
          {
            id: 'merged',
            header: messages.profileMerged,
            cell: (device) => (device.merged ? messages.yes : messages.no),
          },
        ]}
      />
      {lookup.moreDevices ? <p className="mt-2 text-xs text-muted">{messages.profileMoreDevices}</p> : null}
    </Section>
  )
}

function Segments({ lookup, messages }: { lookup: ProfileLookupResponse; messages: InsightText }) {
  return (
    <Section title={messages.profileSegments}>
      <DataTable<ProfileLookupResponse['segments'][number]>
        caption={messages.profileSegments}
        captionHidden
        rows={lookup.segments}
        rowKey={(entry) => entry.id}
        empty={messages.profileNone}
        columns={[
          { id: 'name', header: messages.segmentName, rowHeader: true, cell: (entry) => entry.name },
          {
            id: 'matches',
            header: messages.profileMatches,
            cell: (entry) =>
              entry.matches ? (
                <Badge tone="success">{messages.profileMatchesYes}</Badge>
              ) : (
                messages.profileMatchesNo
              ),
          },
        ]}
      />
      <p className="text-xs text-muted">{messages.profileSegmentsHint}</p>
    </Section>
  )
}

function CampaignStates({
  lookup,
  format,
  messages,
}: {
  lookup: ProfileLookupResponse
  format: Formatters
  messages: InsightText
}) {
  return (
    <Section title={messages.profileCampaigns}>
      <DataTable<ProfileLookupResponse['campaigns'][number]>
        caption={messages.profileCampaigns}
        captionHidden
        rows={lookup.campaigns}
        rowKey={(entry) => entry.campaignId}
        empty={messages.profileNone}
        columns={[
          {
            id: 'name',
            header: messages.segmentUsageCampaign,
            rowHeader: true,
            cell: (entry) => (
              <span className="flex min-w-0 flex-col">
                <span>{entry.name}</span>
                <span className="font-mono text-xs break-all text-muted">{entry.campaignId}</span>
              </span>
            ),
          },
          {
            id: 'arm',
            header: messages.reportArm,
            cell: (entry) =>
              `${entry.state.arm === 'holdout' ? messages.reportHoldout : entry.state.arm} · ${interpolate(messages.reportRevision, { revision: entry.state.revision })}`,
          },
          {
            id: 'impressions',
            header: messages.counterImpressions,
            align: 'end',
            cell: (entry) => format.number(entry.state.impressions),
          },
          {
            id: 'clicked',
            header: messages.profileClicked,
            cell: (entry) => (entry.state.clicked ? messages.yes : messages.no),
          },
          {
            id: 'converted',
            header: messages.profileConverted,
            cell: (entry) => (entry.state.converted ? messages.yes : messages.no),
          },
          {
            id: 'last',
            header: messages.profileLastExposure,
            cell: (entry) => format.dateTime(entry.state.lastExposureAt),
          },
        ]}
      />
    </Section>
  )
}

function useProfileHistory(handle: string, enabled: boolean) {
  const client = useApiClient()
  const pager = useCursorPager()
  const history = useQuery({
    queryKey: ['profiles', 'events', handle, pager.cursor],
    queryFn: ({ signal }) =>
      client.post(
        '/profiles/events',
        { handle, limit: HISTORY_PAGE_SIZE, ...(pager.cursor ? { cursor: pager.cursor } : {}) },
        storedEventPageSchema,
        { signal },
      ),
    enabled,
    placeholderData: keepPreviousData,
    gcTime: 0,
  })
  return { history, pager }
}

function History({
  state: { history, pager },
  messages,
}: {
  state: ReturnType<typeof useProfileHistory>
  messages: InsightText
}) {
  const format = useFormatters()
  return (
    <Section title={messages.profileHistory}>
      {history.isPending ? (
        <Skeleton lines={4} />
      ) : history.isError ? (
        isApiError(history.error, 'validation_failed') ? (
          <Notice tone="warning">{messages.profileHandleExpired}</Notice>
        ) : (
          <ErrorState
            error={history.error}
            onRetry={() => {
              void history.refetch()
            }}
          />
        )
      ) : (
        <>
          <DataTable<StoredEvent>
            caption={messages.profileHistory}
            captionHidden
            rows={history.data.items}
            rowKey={(event) => event.id}
            empty={messages.profileHistoryEmpty}
            columns={[
              {
                id: 'time',
                header: messages.profileEventTime,
                rowHeader: true,
                cell: (event) => format.dateTime(event.timestamp),
              },
              { id: 'type', header: messages.feedType, cell: (event) => event.type },
              { id: 'name', header: messages.feedName, cell: (event) => event.name ?? '' },
              {
                id: 'platform',
                header: messages.feedPlatform,
                cell: (event) => messages[`feedPlatform_${event.platform}`],
              },
              {
                id: 'where',
                header: messages.feedWhere,
                cell: (event) => event.page?.path ?? event.screen?.name ?? '',
              },
            ]}
          />
          <Pagination
            pageIndex={pager.pageIndex}
            hasPrevious={pager.hasPrevious}
            hasNext={history.data.nextCursor !== null}
            busy={history.isFetching}
            onPrevious={pager.previous}
            onNext={() => {
              pager.next(history.data.nextCursor)
            }}
          />
        </>
      )}
    </Section>
  )
}

function ProfileView({
  lookup,
  onRefresh,
  refreshing,
  onErased,
}: {
  lookup: ProfileLookupResponse
  onRefresh: () => void
  refreshing: boolean
  onErased: (erased: number) => void
}) {
  const messages = useMessages(insightMessages)
  const format = useFormatters()
  const [historyOpened, setHistoryOpened] = useState(false)
  const history = useProfileHistory(lookup.handle, historyOpened)
  return (
    <section
      aria-label={messages.profileResult}
      className="grid items-start gap-4 lg:grid-cols-[320px_minmax(0,1fr)]"
    >
      <div className="flex min-w-0 flex-col gap-4">
        <Summary lookup={lookup} format={format} messages={messages} />
        <ProfileActions handle={lookup.handle} onErased={onErased} />
        <div>
          <Button size="sm" loading={refreshing} onClick={onRefresh}>
            {messages.profileRefresh}
          </Button>
        </div>
      </div>
      <div className="min-w-0">
        <Tabs
          label={messages.profileTabs}
          onSelect={(id) => {
            if (id === 'events') setHistoryOpened(true)
          }}
          tabs={[
            {
              id: 'overview',
              label: messages.profileOverview,
              content: (
                <div className="flex flex-col gap-6 pt-4">
                  <Counters lookup={lookup} format={format} messages={messages} />
                  <Devices lookup={lookup} format={format} messages={messages} />
                  <Segments lookup={lookup} messages={messages} />
                </div>
              ),
            },
            {
              id: 'properties',
              label: messages.profileProperties,
              content: (
                <div className="pt-4">
                  <Properties lookup={lookup} messages={messages} />
                </div>
              ),
            },
            {
              id: 'events',
              label: messages.profileEvents,
              content: (
                <div className="pt-4">
                  <History state={history} messages={messages} />
                </div>
              ),
            },
            {
              id: 'campaigns',
              label: messages.profileCampaigns,
              content: (
                <div className="pt-4">
                  <CampaignStates lookup={lookup} format={format} messages={messages} />
                </div>
              ),
            },
          ]}
        />
      </div>
    </section>
  )
}

export function ProfilesScreen() {
  const messages = useMessages(insightMessages)
  const ui = useMessages(uiMessages)
  const format = useFormatters()
  const client = useApiClient()
  const location = useLocation()
  const navigate = useNavigate()
  const [linked] = useState(() => subjectFromState(location.state))
  const [subject, setSubject] = useState<Subject | null>(linked)
  const [erased, setErased] = useState<number | null>(null)
  const [opened, setOpened] = useState(false)
  const [form, setForm] = useState<LookupFormState>(() => formFor(linked))
  const lookup = useMutation({
    mutationFn: (target: Subject) =>
      client.post('/profiles/lookup', { subject: target }, profileLookupResponseSchema, {
        bodySchema: profileLookupRequestSchema,
      }),
    gcTime: 0,
    onSuccess: () => setOpened(true),
  })
  const { mutate } = lookup
  const linkedStarted = useRef(false)
  useEffect(() => {
    if (linked === null || linkedStarted.current) return
    linkedStarted.current = true
    mutate(linked)
    // The identifier is not kept in the history entry once used.
    void navigate(location.pathname, { replace: true, state: null })
  }, [linked, mutate, navigate, location.pathname])
  const run = (target: Subject) => {
    setSubject(target)
    setErased(null)
    lookup.mutate(target)
  }
  const notFound = isApiError(lookup.error, 'not_found')
  const showing = opened && erased === null
  const lookupForm = (
    <LookupForm
      state={form}
      onChange={setForm}
      busy={lookup.isPending}
      onLookup={run}
      compact={showing}
      messages={messages}
    />
  )
  return (
    <>
      <PageHeader
        title={messages.profilesTitle}
        description={showing ? undefined : messages.profilesDescription}
        actions={showing ? lookupForm : undefined}
      />
      <div className="flex flex-col gap-4">
        {showing ? null : (
          <div className="mx-auto w-full max-w-md pt-4">
            <Card title={messages.profileLookupTitle}>{lookupForm}</Card>
          </div>
        )}
        {erased !== null ? (
          <Notice tone="success" title={messages.profileErased}>
            {interpolate(messages.profileErasedBody, { erased: format.number(erased) })}
          </Notice>
        ) : null}
        {notFound ? <Notice title={messages.profileNotFound}>{messages.profileNotFoundBody}</Notice> : null}
        {lookup.isError && !notFound ? (
          <Notice tone="danger" urgent title={messages.profileLookupFailed}>
            {describeError(lookup.error, ui)}
          </Notice>
        ) : null}
        {lookup.data && showing ? (
          <ProfileView
            key={lookup.data.handle}
            lookup={lookup.data}
            refreshing={lookup.isPending}
            onRefresh={() => {
              if (subject) run(subject)
            }}
            onErased={(count) => {
              setErased(count)
              setOpened(false)
              setSubject(null)
              lookup.reset()
            }}
          />
        ) : null}
      </div>
    </>
  )
}
