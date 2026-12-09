import {
  auditEntryPageSchema,
  auditLogQuerySchema,
  auditVerificationSchema,
  auditVerifyQuerySchema,
  type AuditEntry,
  type AuditVerification,
} from '@ayumi-cx/core'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { pageQuery, useApiClient, useCursorPager } from '../../api/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import {
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorState,
  Icon,
  IconButton,
  Notice,
  PageHeader,
  Pagination,
  RelativeTime,
  Skeleton,
  TextField,
  cx,
  isDialogOpen,
} from '../../ui/index.js'
import { useSidePanelAvailable } from '../campaigns/use-side-panel.js'
import { operationsMessages } from './messages.js'
import { ActionError, StateMark, useAction, useCopy } from './shared.js'

export const AUDIT_ACTION_NAMES = [
  'auth.sign_in',
  'auth.sign_out',
  'auth.block',
  'auth.reauth',
  'auth.password.change',
  'auth.mfa.enroll',
  'auth.mfa.disable',
  'auth.mfa.totp.remove',
  'auth.passkey.register',
  'auth.passkey.delete',
  'auth.recovery_codes.regenerate',
  'auth.session.revoke',
  'system.bootstrap',
  'system.recovery',
  'operator.invite',
  'operator.invitation.withdraw',
  'operator.invitation.redeem',
  'operator.update',
  'operator.credentials.reset',
  'operator.credentials.redeem',
  'apikey.create',
  'apikey.revoke',
  'campaign.create',
  'campaign.update',
  'campaign.save',
  'campaign.submit',
  'campaign.withdraw',
  'campaign.approve',
  'campaign.reject',
  'campaign.publish',
  'campaign.pause',
  'campaign.archive',
  'campaign.duplicate',
  'campaign.explain',
  'campaign.preview',
  'campaign.export',
  'campaign.import',
  'segment.create',
  'segment.update',
  'segment.delete',
  'event_name.delete',
  'profile.lookup',
  'profile.export',
  'profile.erase',
  'access.denied',
] as const
type KnownAuditAction = (typeof AUDIT_ACTION_NAMES)[number]

function isKnownAuditAction(action: string): action is KnownAuditAction {
  return (AUDIT_ACTION_NAMES as readonly string[]).includes(action)
}

function ActionName({ action, compact = false }: { action: string; compact?: boolean }) {
  const m = useMessages(operationsMessages)
  const name = actionLabel(action, m)
  if (name === undefined)
    return <span className={cx('font-mono', compact && 'min-w-0 truncate')}>{action}</span>
  return (
    <span className={cx('flex min-w-0 items-baseline gap-x-2', !compact && 'flex-wrap')}>
      <span className={cx('font-sans', compact ? 'min-w-0 truncate' : 'break-words')}>{name}</span>
      <span
        className={cx(
          'font-mono text-xs font-normal text-muted',
          compact ? 'min-w-0 shrink-[4] truncate' : 'break-all',
        )}
      >
        {action}
      </span>
    </span>
  )
}

function actionLabel(
  action: string,
  m: ReturnType<typeof useMessages<(typeof operationsMessages)['en']>>,
): string | undefined {
  if (!isKnownAuditAction(action)) return undefined
  const name = m[`audit_${action}`]
  return name === action ? undefined : name
}

export interface AuditFilters {
  action: string
  actor: string
}

export function filterProblems(filters: AuditFilters): { action: boolean; actor: boolean } {
  const query = {
    ...(filters.action === '' ? {} : { action: filters.action }),
    ...(filters.actor === '' ? {} : { actor: filters.actor }),
  }
  const parsed = auditLogQuerySchema.safeParse(query)
  if (parsed.success) return { action: false, actor: false }
  const paths = new Set(parsed.error.issues.map((issue) => String(issue.path[0])))
  return { action: paths.has('action'), actor: paths.has('actor') }
}

export function parseSeq(value: string): number | null | 'invalid' {
  const trimmed = value.trim()
  if (trimmed === '') return null
  if (!/^[0-9]{1,15}$/.test(trimmed)) return 'invalid'
  return Number(trimmed)
}

function detailsText(entry: AuditEntry): string {
  if (!entry.details) return ''
  return Object.keys(entry.details)
    .map((key) => `${key}=${String(entry.details?.[key])}`)
    .join(', ')
}

interface Suggestions {
  actions: readonly string[]
  actors: readonly { id: string; label: string }[]
}

function suggestionsOf(entries: readonly AuditEntry[]): Suggestions {
  const actors = new Map<string, string>()
  for (const entry of entries) actors.set(entry.actor.id, entry.actor.label)
  return {
    actions: [...new Set(entries.map((entry) => entry.action))].sort(),
    actors: [...actors].map(([id, label]) => ({ id, label })),
  }
}

function FilterForm({
  applied,
  suggestions,
  failuresOnly,
  onFailuresOnly,
  onApply,
}: {
  applied: AuditFilters
  suggestions: Suggestions
  failuresOnly: boolean
  onFailuresOnly: (value: boolean) => void
  onApply: (filters: AuditFilters) => void
}) {
  const m = useMessages(operationsMessages)
  const listId = useId()
  const [action, setAction] = useState(applied.action)
  const [actor, setActor] = useState(applied.actor)
  const [submitted, setSubmitted] = useState(false)
  const draft = { action: action.trim(), actor: actor.trim() }
  const problems = filterProblems(draft)

  function submit(event: SyntheticEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (problems.action || problems.actor) return
    onApply(draft)
  }

  return (
    <form
      noValidate
      role="search"
      aria-label={m.auditFilters}
      className="flex flex-wrap items-end gap-3"
      onSubmit={submit}
    >
      <TextField
        label={m.auditAction}
        hint={m.auditActionHint}
        maxLength={64}
        list={`${listId}-actions`}
        value={action}
        error={submitted && problems.action ? m.auditActionInvalid : null}
        onChange={(event) => {
          setAction(event.target.value)
        }}
      />
      <datalist id={`${listId}-actions`}>
        {suggestions.actions.map((value) => (
          <option key={value} value={value} label={actionLabel(value, m)} />
        ))}
      </datalist>
      <TextField
        label={m.auditActor}
        hint={m.auditActorHint}
        maxLength={128}
        list={`${listId}-actors`}
        value={actor}
        error={submitted && problems.actor ? m.auditActorInvalid : null}
        onChange={(event) => {
          setActor(event.target.value)
        }}
      />
      <datalist id={`${listId}-actors`}>
        {suggestions.actors.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {entry.label}
          </option>
        ))}
      </datalist>
      <div className="flex gap-2 pb-6">
        <Button type="submit" variant="primary">
          {m.apply}
        </Button>
        <Button
          onClick={() => {
            setAction('')
            setActor('')
            setSubmitted(false)
            onApply({ action: '', actor: '' })
          }}
        >
          {m.clear}
        </Button>
      </div>
      <div className="pb-6 sm:ml-auto">
        <Checkbox
          label={m.auditFailuresOnly}
          hint={m.auditFailuresOnlyHint}
          checked={failuresOnly}
          onChange={onFailuresOnly}
        />
      </div>
    </form>
  )
}

function OutcomeMark({ outcome }: { outcome: AuditEntry['outcome'] }) {
  const m = useMessages(operationsMessages)
  if (outcome === 'success') return null
  return <StateMark tone={outcome === 'failure' ? 'alert' : 'warn'}>{m[`outcome_${outcome}`]}</StateMark>
}

const HEAD_CELL = 'h-8 border-b border-line px-3 py-2 text-left text-xs font-normal whitespace-nowrap'

function AuditTable({
  entries,
  openId,
  panelId,
  panelOpen,
  onToggle,
}: {
  entries: readonly AuditEntry[]
  openId: string | null
  panelId: string
  panelOpen: boolean
  onToggle: (entry: AuditEntry, button: HTMLButtonElement) => void
}) {
  const m = useMessages(operationsMessages)
  return (
    <div className="rounded-[10px] border border-line bg-raised">
      <table role="table" className="w-full table-fixed border-collapse text-[13px]">
        <caption className="sr-only">{m.auditCaption}</caption>
        <thead role="rowgroup" className="text-muted max-md:sr-only">
          <tr role="row">
            <th scope="col" role="columnheader" className={cx(HEAD_CELL, 'w-[204px]')}>
              {m.auditTime}
            </th>
            <th scope="col" role="columnheader" className={cx(HEAD_CELL, 'w-[160px]')}>
              {m.auditActor}
            </th>
            <th scope="col" role="columnheader" className={HEAD_CELL}>
              {m.auditAction}
            </th>
            <th
              scope="col"
              role="columnheader"
              className={cx(HEAD_CELL, 'w-[200px]', panelOpen && 'max-[1439px]:hidden')}
            >
              {m.auditTarget}
            </th>
            <th scope="col" role="columnheader" className={cx(HEAD_CELL, 'w-[104px]')}>
              {m.auditOutcome}
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {entries.map((entry) => {
            const isOpen = openId === entry.id
            return (
              <tr
                role="row"
                key={entry.id}
                className={cx(
                  'relative h-9 border-t border-line first:border-t-0 max-md:grid max-md:h-auto max-md:grid-cols-[1fr_auto] max-md:gap-x-3 max-md:px-3 max-md:py-2',
                  isOpen ? 'bg-accent-soft [box-shadow:inset_2px_0_0_var(--ay-accent)]' : 'hover:bg-canvas',
                )}
              >
                <th
                  scope="row"
                  role="rowheader"
                  className="px-3 py-1 text-left font-mono font-normal whitespace-nowrap text-muted tabular-nums max-md:col-start-1 max-md:row-start-2 max-md:p-0 max-md:text-xs"
                >
                  <span className="relative z-10">
                    <RelativeTime value={entry.at} align="start" />
                  </span>
                </th>
                <td
                  role="cell"
                  className="truncate px-3 py-1 max-md:col-start-1 max-md:row-start-3 max-md:p-0 max-md:text-xs max-md:text-muted"
                >
                  {entry.actor.label}
                </td>
                <td role="cell" className="px-3 py-1 max-md:col-start-1 max-md:row-start-1 max-md:p-0">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? panelId : undefined}
                    onClick={(click) => {
                      onToggle(entry, click.currentTarget)
                    }}
                    className="flex max-w-full min-w-0 truncate rounded text-left after:absolute after:inset-0 after:content-['']"
                  >
                    <ActionName action={entry.action} compact />
                  </button>
                </td>
                <td
                  role="cell"
                  className={cx('truncate px-3 py-1 max-md:hidden', panelOpen && 'max-[1439px]:hidden')}
                >
                  {entry.target ? (entry.target.label ?? entry.target.id) : '—'}
                </td>
                <td role="cell" className="px-3 py-1 max-md:col-start-2 max-md:row-start-1 max-md:p-0">
                  <OutcomeMark outcome={entry.outcome} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function CopyId({ value }: { value: string }) {
  const m = useMessages(operationsMessages)
  const { status, copy } = useCopy(value)
  return (
    <span className="flex items-start gap-1">
      <span className="min-w-0 font-mono break-all">{value}</span>
      <IconButton
        icon={status === 'copied' ? 'check' : 'copy'}
        label={`${m.auditCopy}: ${value}`}
        className="-my-1 shrink-0"
        onClick={() => {
          void copy()
        }}
      />
    </span>
  )
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[112px_1fr] gap-3 border-b border-line py-1.5 text-[13px] leading-5">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

function EntryDetails({ entry }: { entry: AuditEntry }) {
  const m = useMessages(operationsMessages)
  const format = useFormatters()
  return (
    <dl>
      <DetailRow label={m.auditSeq}>{format.number(entry.seq)}</DetailRow>
      <DetailRow label={m.auditTime}>
        <RelativeTime value={entry.at} />
      </DetailRow>
      <DetailRow label={m.auditActor}>
        <span className="flex flex-col gap-0.5">
          <span>{entry.actor.label}</span>
          <span className="text-xs text-muted">{m[`actor_${entry.actor.type}`]}</span>
          <CopyId value={entry.actor.id} />
        </span>
      </DetailRow>
      <DetailRow label={m.auditAction}>
        <ActionName action={entry.action} />
      </DetailRow>
      <DetailRow label={m.auditTarget}>
        {entry.target ? (
          <span className="flex flex-col gap-0.5">
            {entry.target.label ? <span>{entry.target.label}</span> : null}
            <span className="font-mono text-xs text-muted">{entry.target.type}</span>
            <CopyId value={entry.target.id} />
          </span>
        ) : (
          '—'
        )}
      </DetailRow>
      <DetailRow label={m.auditOutcome}>{m[`outcome_${entry.outcome}`]}</DetailRow>
      {entry.details ? (
        <DetailRow label={m.auditDetails}>
          <span className="break-all">{detailsText(entry)}</span>
        </DetailRow>
      ) : null}
      <DetailRow label={m.auditRequestId}>
        <CopyId value={entry.requestId} />
      </DetailRow>
    </dl>
  )
}

function EntryPanel({ id, entry, onClose }: { id: string; entry: AuditEntry; onClose: () => void }) {
  const m = useMessages(operationsMessages)
  return (
    <aside
      id={id}
      aria-label={m.auditPanelRegion}
      className="sticky top-0 -mr-8 hidden max-h-[calc(100dvh-7rem)] w-[340px] shrink-0 flex-col self-start overflow-y-auto border-l border-line bg-canvas min-[1280px]:flex"
    >
      <div className="flex items-start justify-between gap-2 px-4 pt-4">
        <h2 className="min-w-0 text-[17px] leading-6 font-semibold break-words text-ink">
          <ActionName action={entry.action} />
        </h2>
        <IconButton icon="x" label={m.auditPanelClose} onClick={onClose} />
      </div>
      <div className="px-4 pt-1 pb-4">
        <EntryDetails entry={entry} />
      </div>
    </aside>
  )
}

function VerificationResult({
  result,
  onContinue,
}: {
  result: AuditVerification
  onContinue: (seq: number) => void
}) {
  const m = useMessages(operationsMessages)
  const format = useFormatters()
  const values = {
    checked: format.number(result.checked),
    head: format.number(result.headSeq),
    seq: format.number(result.firstInvalidSeq ?? -1),
  }
  const next = result.nextSeq
  const actions =
    next === null ? null : (
      <Button
        size="sm"
        onClick={() => {
          onContinue(next)
        }}
      >
        {interpolate(m.verifyContinue, { seq: format.number(next) })}
      </Button>
    )
  if (!result.valid) {
    return (
      <div data-verification="invalid">
        <Notice tone="danger" urgent title={m.verifyBrokenTitle} actions={actions}>
          {result.firstInvalidSeq === undefined
            ? interpolate(m.verifyBrokenUnknown, values)
            : interpolate(m.verifyBroken, values)}
        </Notice>
      </div>
    )
  }
  return (
    <div data-verification="valid">
      <Notice tone="success" title={m.verifyIntactTitle} actions={actions}>
        {interpolate(next === null ? m.verifyIntactAll : m.verifyIntactPartial, values)}
      </Notice>
    </div>
  )
}

function VerifyDialog({
  open,
  busy,
  onClose,
  onRun,
}: {
  open: boolean
  busy: boolean
  onClose: () => void
  onRun: (range: { fromSeq?: number; limit?: number }) => void
}) {
  const m = useMessages(operationsMessages)
  const [fromSeq, setFromSeq] = useState('')
  const [limit, setLimit] = useState('')
  const from = parseSeq(fromSeq)
  const count = parseSeq(limit)
  const fromInvalid = from === 'invalid'
  const limitInvalid = count === 'invalid' || (typeof count === 'number' && (count < 1 || count > 1000))

  return (
    <Dialog open={open} onClose={onClose} title={m.verifyTitleChain} description={m.verifyChainIntro}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (fromInvalid || limitInvalid) return
          onRun({
            ...(typeof from === 'number' ? { fromSeq: from } : {}),
            ...(typeof count === 'number' ? { limit: count } : {}),
          })
        }}
      >
        <TextField
          label={m.verifyFrom}
          hint={m.verifyFromHint}
          inputMode="numeric"
          value={fromSeq}
          error={fromInvalid ? m.numberInvalid : null}
          onChange={(event) => {
            setFromSeq(event.target.value)
          }}
        />
        <TextField
          label={m.verifyLimit}
          hint={m.verifyLimitHint}
          inputMode="numeric"
          value={limit}
          error={limitInvalid ? m.verifyLimitInvalid : null}
          onChange={(event) => {
            setLimit(event.target.value)
          }}
        />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{m.cancel}</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={fromInvalid || limitInvalid}>
            {m.verifyRun}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

export function AuditLogScreen() {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const pager = useCursorPager()
  const panelAvailable = useSidePanelAvailable()
  const panelId = useId()
  const opener = useRef<HTMLButtonElement | null>(null)
  const [filters, setFilters] = useState<AuditFilters>({ action: '', actor: '' })
  const [failuresOnly, setFailuresOnly] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [lastRange, setLastRange] = useState<{ limit?: number }>({})
  const [result, setResult] = useState<AuditVerification | null>(null)
  const verify = useAction(
    useCallback(
      (query: { fromSeq?: number; limit?: number }) => {
        const checked = auditVerifyQuerySchema.safeParse({
          ...(query.fromSeq === undefined ? {} : { fromSeq: String(query.fromSeq) }),
          ...(query.limit === undefined ? {} : { limit: String(query.limit) }),
        })
        if (!checked.success) throw new RangeError('invalid verification range')
        return client.get('/audit-logs/verify', auditVerificationSchema, { query })
      },
      [client],
    ),
  )
  const query = useQuery({
    queryKey: ['operations', 'audit-logs', filters, pager.cursor],
    queryFn: ({ signal }) =>
      client.get('/audit-logs', auditEntryPageSchema, {
        signal,
        query: pageQuery(pager.cursor, 50, {
          ...(filters.action === '' ? {} : { action: filters.action }),
          ...(filters.actor === '' ? {} : { actor: filters.actor }),
        }),
      }),
    placeholderData: keepPreviousData,
  })

  async function run(range: { fromSeq?: number; limit?: number }) {
    setVerifying(false)
    setResult(null)
    setLastRange(range.limit === undefined ? {} : { limit: range.limit })
    const verification = await verify.run(range)
    if (verification) setResult(verification)
  }

  const entries = query.data?.items ?? []
  const shown = failuresOnly ? entries.filter((entry) => entry.outcome !== 'success') : entries
  const openEntry = openId === null ? null : (entries.find((entry) => entry.id === openId) ?? null)
  const panelShown = openEntry !== null && panelAvailable
  const closePanel = useCallback(() => {
    setOpenId(null)
    opener.current?.focus()
  }, [])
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

  let body
  if (query.isPending) body = <Skeleton lines={6} label={m.auditCaption} />
  else if (query.isError) {
    body = (
      <ErrorState
        error={query.error}
        onRetry={() => {
          void query.refetch()
        }}
      />
    )
  } else if (query.data.items.length === 0 && query.data.nextCursor === null && pager.pageIndex === 0) {
    body = <EmptyState title={m.auditEmpty} />
  } else {
    const nextCursor = query.data.nextCursor
    body = (
      <>
        {shown.length === 0 ? (
          <EmptyState title={m.auditNoFailures} />
        ) : (
          <AuditTable
            entries={shown}
            openId={openId}
            panelId={panelId}
            panelOpen={panelAvailable && openId !== null}
            onToggle={(entry, button) => {
              opener.current = button
              setOpenId((current) => (current === entry.id ? null : entry.id))
            }}
          />
        )}
        <Pagination
          pageIndex={pager.pageIndex}
          hasPrevious={pager.hasPrevious}
          hasNext={nextCursor !== null}
          busy={query.isFetching}
          onPrevious={pager.previous}
          onNext={() => {
            if (nextCursor !== null) pager.next(nextCursor)
          }}
        />
      </>
    )
  }

  return (
    <>
      <PageHeader
        title={m.auditTitle}
        description={m.auditIntro}
        actions={
          <Button
            onClick={() => {
              setVerifying(true)
            }}
          >
            <Icon name="check" size={14} />
            {m.verifyChain}
          </Button>
        }
      />
      <div className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div aria-live="polite" className="flex flex-col gap-3 empty:hidden">
            <ActionError error={verify.error} />
            {result ? (
              <VerificationResult
                result={result}
                onContinue={(seq) => {
                  void run({ fromSeq: seq, ...lastRange })
                }}
              />
            ) : null}
          </div>
          <FilterForm
            applied={filters}
            suggestions={suggestionsOf(entries)}
            failuresOnly={failuresOnly}
            onFailuresOnly={setFailuresOnly}
            onApply={(next) => {
              pager.reset()
              setFilters(next)
            }}
          />
          {body}
        </div>
        {openEntry && panelAvailable ? (
          <EntryPanel id={panelId} entry={openEntry} onClose={closePanel} />
        ) : null}
      </div>
      {openEntry && !panelAvailable ? (
        <Dialog open onClose={closePanel} title={<ActionName action={openEntry.action} />}>
          <EntryDetails entry={openEntry} />
        </Dialog>
      ) : null}
      <VerifyDialog
        open={verifying}
        busy={verify.busy}
        onClose={() => {
          setVerifying(false)
        }}
        onRun={(range) => {
          void run(range)
        }}
      />
    </>
  )
}
