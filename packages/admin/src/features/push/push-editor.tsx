import {
  formatTimestamp,
  type Permission,
  localTimeToInstant,
  type PushCampaign,
  type PushDefinition,
  type PushPlatform,
  type PushReport,
} from '@ayumi-cx/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { isApiError, useApiClient } from '../../api/index.js'
import { usePermissions } from '../../app/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import {
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  Dialog,
  ErrorState,
  Notice,
  PageHeader,
  RadioGroup,
  Skeleton,
  TextAreaField,
  TextField,
  describeError,
  uiMessages,
  useToast,
} from '../../ui/index.js'
import { SegmentPicker } from '../campaigns/segment-picker.js'
import { useSegmentChoices } from '../campaigns/references.js'
import { timestampToZonedInput } from '../campaigns/zoned-time.js'
import { pushMessages, type PushText } from './messages.js'
import {
  actOnPush,
  createPush,
  duplicatePush,
  emptyDefinition,
  listPushTests,
  pushKeys,
  readPush,
  readPushReport,
  savePush,
  sendPushTest,
  type PushActionName,
} from './push-api.js'
import { PushStatusBadge } from './push-list.js'

interface Draft {
  name: string
  description: string
  definition: PushDefinition
  local: string
}

const ACTIONS_BY_STATUS: Record<PushCampaign['status'], readonly PushActionName[]> = {
  draft: ['submit', 'publish', 'archive'],
  in_review: ['approve', 'reject', 'withdraw', 'publish'],
  scheduled: ['cancel'],
  sending: ['stop'],
  sent: ['archive'],
  stopped: ['archive'],
  failed: ['archive'],
  archived: [],
}

const CONFIRMED: readonly PushActionName[] = ['publish', 'approve', 'stop']

const ACTION_PERMISSIONS: Record<PushActionName, Permission> = {
  submit: 'campaign:submit',
  withdraw: 'campaign:read',
  approve: 'campaign:approve',
  reject: 'campaign:approve',
  publish: 'campaign:publish',
  cancel: 'campaign:publish',
  stop: 'campaign:publish',
  archive: 'campaign:archive',
}

function draftOf(campaign: PushCampaign | null, timeZone: string): Draft {
  const definition = campaign?.definition ?? emptyDefinition()
  return {
    name: campaign?.name ?? '',
    description: campaign?.description ?? '',
    definition,
    local: definition.sendAt === null ? '' : timestampToZonedInput(definition.sendAt, timeZone),
  }
}

function sendAtOf(local: string, timeZone: string): string | null | undefined {
  if (local === '') return null
  const [date = '', time = ''] = local.split('T')
  const instant = localTimeToInstant(date, time, timeZone)
  return instant === null ? undefined : formatTimestamp(instant)
}

function Preview({ draft, messages }: { draft: Draft; messages: PushText }) {
  return (
    <Card title={messages.preview}>
      <div className="rounded-xl border border-line bg-subtle p-3 shadow-sm" aria-label={messages.preview}>
        <p className="text-xs text-muted">{messages.previewApp}</p>
        <p className="font-semibold break-words">{draft.definition.content.title || '—'}</p>
        <p className="text-sm break-words whitespace-pre-line">{draft.definition.content.body || '—'}</p>
      </div>
      <p className="mt-2 text-xs text-muted">{messages.previewNote}</p>
    </Card>
  )
}

function PlatformChoice({
  draft,
  update,
  readOnly,
  messages,
}: {
  draft: Draft
  update: (change: (next: Draft) => void) => void
  readOnly: boolean
  messages: PushText
}) {
  const toggle = (platform: PushPlatform, on: boolean) => {
    update((next) => {
      const set = new Set(next.definition.platforms)
      if (on) set.add(platform)
      else set.delete(platform)
      next.definition.platforms = (['ios', 'android'] as const).filter((entry) => set.has(entry))
    })
  }
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{messages.platforms}</legend>
      {(['ios', 'android'] as const).map((platform) => (
        <Checkbox
          key={platform}
          label={messages[`platform_${platform}`]}
          checked={draft.definition.platforms.includes(platform)}
          disabled={readOnly}
          onChange={(on) => {
            toggle(platform, on)
          }}
        />
      ))}
    </fieldset>
  )
}

function Form({
  draft,
  update,
  readOnly,
  messages,
}: {
  draft: Draft
  update: (change: (next: Draft) => void) => void
  readOnly: boolean
  messages: PushText
}) {
  const format = useFormatters()
  const choices = useSegmentChoices()
  const { definition } = draft
  const skipped = draft.local !== '' && sendAtOf(draft.local, format.timeZone) === undefined
  return (
    <Card>
      <div className="flex flex-col gap-4">
        <TextField
          label={messages.name}
          hint={messages.nameHint}
          required
          maxLength={120}
          value={draft.name}
          onChange={(event) => {
            const value = event.target.value
            update((next) => {
              next.name = value
            })
          }}
        />
        <TextAreaField
          label={messages.descriptionField}
          maxLength={500}
          value={draft.description}
          onChange={(event) => {
            const value = event.target.value
            update((next) => {
              next.description = value
            })
          }}
        />
        <PlatformChoice draft={draft} update={update} readOnly={readOnly} messages={messages} />
        <RadioGroup
          legend={messages.audience}
          value={definition.audience}
          disabled={readOnly}
          options={[
            { value: 'all', label: messages.audience_all },
            { value: 'anonymous', label: messages.audience_anonymous },
            { value: 'identified', label: messages.audience_identified },
          ]}
          onChange={(audience) => {
            update((next) => {
              next.definition.audience = audience
            })
          }}
        />
        <SegmentPicker
          legend={messages.segmentsInclude}
          selected={definition.segments.include}
          choices={choices}
          readOnly={readOnly}
          error={undefined}
          onChange={(include) => {
            update((next) => {
              next.definition.segments.include = include
            })
          }}
        />
        {definition.segments.include.length > 1 ? (
          <RadioGroup
            legend={messages.includeMode}
            value={definition.segments.includeMode}
            disabled={readOnly}
            options={[
              { value: 'any', label: messages.includeMode_any },
              { value: 'all', label: messages.includeMode_all },
            ]}
            onChange={(includeMode) => {
              update((next) => {
                next.definition.segments.includeMode = includeMode
              })
            }}
          />
        ) : null}
        <SegmentPicker
          legend={messages.segmentsExclude}
          selected={definition.segments.exclude}
          choices={choices}
          readOnly={readOnly}
          error={undefined}
          onChange={(exclude) => {
            update((next) => {
              next.definition.segments.exclude = exclude
            })
          }}
        />
        <TextField
          label={messages.contentTitle}
          required
          maxLength={80}
          readOnly={readOnly}
          value={definition.content.title}
          onChange={(event) => {
            const value = event.target.value
            update((next) => {
              next.definition.content.title = value
            })
          }}
        />
        <TextAreaField
          label={messages.contentBody}
          hint={messages.contentBodyHint}
          required
          maxLength={480}
          readOnly={readOnly}
          value={definition.content.body}
          onChange={(event) => {
            const value = event.target.value
            update((next) => {
              next.definition.content.body = value
            })
          }}
        />
        <TextField
          label={messages.contentLink}
          maxLength={512}
          readOnly={readOnly}
          value={definition.content.link ?? ''}
          onChange={(event) => {
            const value = event.target.value
            update((next) => {
              if (value === '') delete next.definition.content.link
              else next.definition.content.link = value
            })
          }}
        />
        <TextField
          label={messages.sendAt}
          hint={interpolate(messages.sendAtHint, { zone: format.timeZone })}
          error={skipped ? messages.sendAtSkipped : null}
          type="datetime-local"
          readOnly={readOnly}
          value={draft.local}
          onChange={(event) => {
            const value = event.target.value
            update((next) => {
              next.local = value
            })
          }}
        />
        <p className="text-sm text-muted">
          {draft.local === '' ? messages.sendNow : messages.sendLater}
          {' · '}
          {interpolate(messages.frequency, {
            max: definition.frequency.maxMessages,
            hours: definition.frequency.windowHours,
          })}
        </p>
      </div>
    </Card>
  )
}

function TestSection({ campaign, messages }: { campaign: PushCampaign; messages: PushText }) {
  const client = useApiClient()
  const ui = useMessages(uiMessages)
  const queryClient = useQueryClient()
  const format = useFormatters()
  const [visitorId, setVisitorId] = useState('')
  const [feedback, setFeedback] = useState<string | null>(null)
  const tests = useQuery({
    queryKey: pushKeys.tests(campaign.id),
    queryFn: ({ signal }) => listPushTests(client, campaign.id, signal),
  })
  const send = useMutation({
    mutationFn: () => sendPushTest(client, campaign.id, visitorId.trim()),
    onSuccess: () => {
      setFeedback(messages.testQueued)
      void queryClient.invalidateQueries({ queryKey: pushKeys.tests(campaign.id) })
    },
    onError: (error) => {
      setFeedback(
        isApiError(error, 'invalid_state')
          ? messages.testNoDevice
          : isApiError(error, 'rate_limited')
            ? messages.testLimit
            : interpolate(messages.actionFailed, { reason: describeError(error, ui) }),
      )
    },
  })
  return (
    <Card title={messages.testTitle}>
      <p className="mb-3 text-sm text-muted">{messages.testBody}</p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          send.mutate()
        }}
      >
        <TextField
          label={messages.testVisitor}
          value={visitorId}
          maxLength={64}
          onChange={(event) => {
            setVisitorId(event.target.value)
          }}
        />
        <Button type="submit" disabled={visitorId.trim() === '' || send.isPending}>
          {messages.testSend}
        </Button>
      </form>
      {feedback === null ? null : (
        <p role="status" className="mt-2 text-sm">
          {feedback}
        </p>
      )}
      <h3 className="mt-4 text-sm font-medium">{messages.testList}</h3>
      <ul className="mt-2 flex flex-col gap-1 text-sm">
        {(tests.data ?? []).map((test) => (
          <li key={test.id} className="flex items-center gap-2">
            <Badge tone="warning">{messages.testBadge}</Badge>
            <span>{messages[`platform_${test.platform}`]}</span>
            <span>{format.dateTime(test.requestedAt)}</span>
            <span>{messages[`testStatus_${test.status}`]}</span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function ReportSection({ report, messages }: { report: PushReport; messages: PushText }) {
  const format = useFormatters()
  const counters = [
    'examined',
    'matched',
    'capped',
    'sent',
    'failed',
    'removed',
    'unknown',
    'opened',
  ] as const
  const reason = report.send?.failureReason
  return (
    <Card title={messages.reportTitle}>
      {reason === undefined ? null : <Notice tone="danger">{messages[`failure_${reason}`]}</Notice>}
      <dl className="grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
        {counters.map((name) => (
          <div key={name}>
            <dt className="text-muted">{messages[`counter_${name}`]}</dt>
            <dd className="font-semibold">{format.number(report.totals[name])}</dd>
          </div>
        ))}
      </dl>
      {report.openRate === null ? null : (
        <p className="mt-2 text-sm">
          {interpolate(messages.openRate, { rate: format.percent(report.openRate.value) })}
        </p>
      )}
      <p className="mt-1 text-xs text-muted">{messages.reportApproximate}</p>
    </Card>
  )
}

function ActionBar({
  campaign,
  messages,
  onDone,
}: {
  campaign: PushCampaign
  messages: PushText
  onDone: (campaign: PushCampaign) => void
}) {
  const client = useApiClient()
  const ui = useMessages(uiMessages)
  const toast = useToast()
  const navigate = useNavigate()
  const { can } = usePermissions()
  const [confirming, setConfirming] = useState<PushActionName | null>(null)
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState('')
  const act = useMutation({
    mutationFn: (action: PushActionName) =>
      actOnPush(client, campaign, action, action === 'reject' ? note.trim() : undefined),
    onSuccess: (next) => {
      toast.show({ message: messages.actionDone, tone: 'success' })
      onDone(next)
    },
    onError: (error) => {
      toast.show({
        message: interpolate(messages.actionFailed, { reason: describeError(error, ui) }),
        tone: 'danger',
      })
    },
  })
  const copy = useMutation({
    mutationFn: () => duplicatePush(client, campaign.id),
    onSuccess: (next) => {
      void navigate(`/push/${next.id}`)
    },
  })
  const actions = ACTIONS_BY_STATUS[campaign.status].filter((action) => can(ACTION_PERMISSIONS[action]))
  const run = (action: PushActionName) => {
    if (action === 'reject') setRejecting(true)
    else if (CONFIRMED.includes(action)) setConfirming(action)
    else act.mutate(action)
  }
  return (
    <div className="flex flex-wrap gap-2">
      {actions.map((action) => (
        <Button
          key={action}
          variant={action === 'publish' || action === 'approve' ? 'primary' : 'secondary'}
          disabled={act.isPending}
          onClick={() => {
            run(action)
          }}
        >
          {messages[`action_${action}`]}
        </Button>
      ))}
      {can('campaign:write') ? (
        <Button
          variant="secondary"
          disabled={copy.isPending}
          onClick={() => {
            copy.mutate()
          }}
        >
          {messages.action_duplicate}
        </Button>
      ) : null}
      <Dialog
        open={rejecting}
        title={messages.action_reject}
        onClose={() => {
          setRejecting(false)
        }}
        footer={
          <Button
            disabled={note.trim() === '' || act.isPending}
            onClick={() => {
              act.mutate('reject')
              setRejecting(false)
            }}
          >
            {messages.action_reject}
          </Button>
        }
      >
        <TextAreaField
          label={messages.rejectNote}
          required
          maxLength={500}
          value={note}
          onChange={(event) => {
            setNote(event.target.value)
          }}
        />
      </Dialog>
      <ConfirmDialog
        open={confirming !== null}
        title={confirming === 'stop' ? messages.confirmStopTitle : messages.confirmSendTitle}
        consequence={confirming === 'stop' ? messages.confirmStopBody : messages.confirmSendBody}
        confirmLabel={confirming === null ? '' : messages[`action_${confirming}`]}
        tone={confirming === 'stop' ? 'danger' : 'primary'}
        onConfirm={() => {
          if (confirming !== null) act.mutate(confirming)
          setConfirming(null)
        }}
        onCancel={() => {
          setConfirming(null)
        }}
      />
    </div>
  )
}

function Editor({
  campaign,
  registered,
}: {
  campaign: PushCampaign | null
  registered: { ios: number; android: number } | null
}) {
  const messages = useMessages(pushMessages)
  const format = useFormatters()
  const client = useApiClient()
  const ui = useMessages(uiMessages)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const toast = useToast()
  const { can } = usePermissions()
  const [current, setCurrent] = useState(campaign)
  const [draft, setDraft] = useState(() => draftOf(campaign, format.timeZone))
  const editable = can('campaign:write') && (current === null || current.status === 'draft')
  const update = (change: (next: Draft) => void) => {
    setDraft((previous) => {
      const next = structuredClone(previous)
      change(next)
      return next
    })
  }
  const save = useMutation({
    mutationFn: async () => {
      const sendAt = sendAtOf(draft.local, format.timeZone)
      const input = {
        name: draft.name.trim(),
        ...(draft.description.trim() === '' ? {} : { description: draft.description.trim() }),
        definition: { ...draft.definition, sendAt: sendAt ?? null },
      }
      return current === null
        ? createPush(client, input)
        : savePush(client, current.id, { ...input, version: current.version })
    },
    onSuccess: (saved) => {
      toast.show({ message: messages.saved, tone: 'success' })
      void queryClient.invalidateQueries({ queryKey: pushKeys.all })
      if (current === null) {
        void navigate(`/push/${saved.id}`, { replace: true })
        return
      }
      setCurrent(saved)
    },
    onError: (error) => {
      const message = isApiError(error, 'version_conflict')
        ? messages.conflict
        : interpolate(messages.actionFailed, { reason: describeError(error, ui) })
      toast.show({ message, tone: 'danger' })
    },
  })
  const report = useQuery({
    queryKey: pushKeys.report(current?.id ?? ''),
    queryFn: ({ signal }) => readPushReport(client, current?.id ?? '', signal),
    enabled: current !== null && current.send?.startedAt !== undefined && can('analytics:read'),
  })
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={current === null ? messages.editorTitleNew : current.name}
        description={
          <Link to="/push" className="text-accent-strong hover:underline">
            {messages.back}
          </Link>
        }
        actions={current === null ? null : <PushStatusBadge status={current.status} messages={messages} />}
      />
      {registered === null ? null : (
        <p className="text-sm text-muted">
          {interpolate(messages.registered, { ios: registered.ios, android: registered.android })}{' '}
          {messages.sendingNote}
        </p>
      )}
      {current === null ? null : (
        <ActionBar
          campaign={current}
          messages={messages}
          onDone={(next) => {
            setCurrent(next)
            void queryClient.invalidateQueries({ queryKey: pushKeys.all })
          }}
        />
      )}
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="flex flex-col gap-4">
          <Form draft={draft} update={update} readOnly={!editable} messages={messages} />
          {editable || (current !== null && current.status !== 'archived' && can('campaign:write')) ? (
            <div>
              <Button
                disabled={save.isPending}
                onClick={() => {
                  save.mutate()
                }}
              >
                {messages.save}
              </Button>
            </div>
          ) : null}
        </div>
        <div className="flex flex-col gap-4">
          <Preview draft={draft} messages={messages} />
          {current !== null &&
          can('campaign:publish') &&
          (current.status === 'draft' || current.status === 'in_review') ? (
            <TestSection campaign={current} messages={messages} />
          ) : null}
          {report.data === undefined ? null : <ReportSection report={report.data} messages={messages} />}
        </div>
      </div>
    </div>
  )
}

function Loaded({ id }: { id: string }): ReactNode {
  const client = useApiClient()
  const messages = useMessages(pushMessages)
  const query = useQuery({
    queryKey: pushKeys.campaign(id),
    queryFn: ({ signal }) => readPush(client, id, signal),
  })
  if (query.isPending || query.isError) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title={messages.title} />
        {query.isError ? <ErrorState title={messages.loadFailed} error={query.error} /> : <Skeleton />}
      </div>
    )
  }
  return (
    <Editor
      key={query.data.pushCampaign.id}
      campaign={query.data.pushCampaign}
      registered={query.data.registeredDevices}
    />
  )
}

export function PushEditor() {
  const { id = 'new' } = useParams()
  return id === 'new' ? <Editor campaign={null} registered={null} /> : <Loaded id={id} />
}
