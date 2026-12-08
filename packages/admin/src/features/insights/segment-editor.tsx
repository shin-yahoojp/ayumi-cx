import {
  eventNamesResponseSchema,
  isPiiKey,
  segmentCreateRequestSchema,
  segmentDetailResponseSchema,
  segmentResponseSchema,
  segmentUpdateRequestSchema,
  settingsResponseSchema,
  type Segment,
  type SegmentDetailResponse,
  type SegmentUsage,
} from '@ayumi-cx/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { apiPath, isApiError, useApiClient } from '../../api/index.js'
import { useBreadcrumbTitle, usePermissions } from '../../app/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorState,
  Menu,
  Notice,
  PageHeader,
  RuleBuilder,
  Skeleton,
  TextAreaField,
  TextField,
  describeError,
  emptyGroup,
  uiMessages,
  useToast,
  validateRuleGroup,
} from '../../ui/index.js'
import { insightMessages, type InsightText } from './messages.js'
import {
  campaignsInUse,
  localProblems,
  problemsFrom,
  profileKeysOf,
  segmentBody,
  segmentKeys,
  type FormProblems,
  type SegmentForm,
} from './segment-model.js'
import { campaignStatusLabel } from './status.js'

const NO_PROBLEMS: FormProblems = { fields: {}, other: [] }

function formOf(segment: Segment | null): SegmentForm {
  return {
    name: segment?.name ?? '',
    description: segment?.description ?? '',
    rule: segment?.rule ?? emptyGroup(),
  }
}

function localized(problems: FormProblems, messages: InsightText): FormProblems {
  return {
    fields: {
      ...(problems.fields.name ? { name: messages.segmentNameInvalid } : {}),
      ...(problems.fields.description ? { description: messages.segmentDescriptionInvalid } : {}),
      ...(problems.fields.rule ? { rule: messages.segmentRuleInvalid } : {}),
    },
    other: problems.other,
  }
}

function useEditorSupport(enabled: boolean) {
  const client = useApiClient()
  const { can } = usePermissions()
  const eventNames = useQuery({
    queryKey: segmentKeys.eventNames,
    queryFn: ({ signal }) => client.get('/event-names', eventNamesResponseSchema, { signal }),
    enabled,
  })
  const settings = useQuery({
    queryKey: segmentKeys.settings,
    queryFn: ({ signal }) => client.get('/settings', settingsResponseSchema, { signal }),
    enabled: enabled && can('settings:read'),
  })
  const piiConfig = useMemo(
    () => ({ piiKeys: settings.data?.piiKeys ?? [], plainKeys: settings.data?.piiPlainKeys ?? [] }),
    [settings.data],
  )
  return {
    eventNames: eventNames.data?.items.map((entry) => entry.name) ?? [],
    isPseudonymized: (key: string) => isPiiKey(key, piiConfig),
  }
}

function UsagePanel({ usedBy, messages }: { usedBy: readonly SegmentUsage[]; messages: InsightText }) {
  const differs = usedBy.filter((usage) => usage.liveRuleDiffers)
  return (
    <Card title={messages.segmentUsageTitle}>
      {differs.length > 0 ? (
        <div className="mb-3">
          <Notice tone="warning" title={messages.segmentUsageEarlierTitle}>
            {messages.segmentUsageEarlierBody}
          </Notice>
        </div>
      ) : null}
      {usedBy.length === 0 ? (
        <p className="text-sm text-muted">{messages.segmentUsageNone}</p>
      ) : (
        <DataTable<SegmentUsage>
          caption={messages.segmentUsageTitle}
          captionHidden
          rows={usedBy}
          rowKey={(row) => row.campaignId}
          columns={[
            { id: 'name', header: messages.segmentUsageCampaign, rowHeader: true, cell: (row) => row.name },
            {
              id: 'status',
              header: messages.segmentUsageStatus,
              cell: (row) => campaignStatusLabel(row.status, messages),
            },
            {
              id: 'where',
              header: messages.segmentUsageWhere,
              cell: (row) =>
                [
                  row.working ? messages.segmentUsageWorking : null,
                  row.live ? messages.segmentUsageLive : null,
                ]
                  .filter((entry) => entry !== null)
                  .join(', '),
            },
            {
              id: 'rule',
              header: messages.segmentUsageLiveRule,
              cell: (row) =>
                row.liveRuleDiffers ? (
                  <Badge tone="warning">{messages.segmentUsageEarlierRule}</Badge>
                ) : row.live ? (
                  messages.segmentUsageCurrentRule
                ) : (
                  ''
                ),
            },
          ]}
        />
      )}
      <p className="mt-3 text-xs text-muted">{messages.segmentNoEstimate}</p>
    </Card>
  )
}

interface EditorProps {
  detail: SegmentDetailResponse | null
  onReload?: () => Promise<unknown>
}

function SegmentEditor({ detail, onReload }: EditorProps) {
  const messages = useMessages(insightMessages)
  const ui = useMessages(uiMessages)
  const format = useFormatters()
  const client = useApiClient()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const toast = useToast()
  const { can } = usePermissions()
  const writable = can('segment:write')
  const segment = detail?.segment ?? null
  useBreadcrumbTitle(segment ? segment.name : messages.segmentNewTitle)
  const [form, setForm] = useState<SegmentForm>(() => formOf(segment))
  const [version, setVersion] = useState(segment?.version ?? 0)
  const [problems, setProblems] = useState<FormProblems>(NO_PROBLEMS)
  const [conflict, setConflict] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [inUse, setInUse] = useState<string[]>([])
  const support = useEditorSupport(writable)
  const pseudonymizedKeys = [...profileKeysOf(form.rule)].filter(support.isPseudonymized)

  const save = useMutation({
    mutationFn: () => {
      const body = segmentBody(form)
      if (!segment) {
        return client.post('/segments', body, segmentResponseSchema, {
          bodySchema: segmentCreateRequestSchema,
        })
      }
      return client.put(apiPath`/segments/${segment.id}`, { ...body, version }, segmentResponseSchema, {
        bodySchema: segmentUpdateRequestSchema,
      })
    },
    onSuccess: ({ segment: saved }) => {
      void queryClient.invalidateQueries({ queryKey: ['segments', 'list'] })
      toast.show({ message: interpolate(messages.segmentSaved, { name: saved.name }), tone: 'success' })
      if (!segment) {
        void navigate(`/segments/${saved.id}`, { replace: true })
        return
      }
      setVersion(saved.version)
      queryClient.setQueryData<SegmentDetailResponse>(segmentKeys.detail(saved.id), (old) =>
        old ? { ...old, segment: saved } : old,
      )
    },
    onError: (error) => {
      if (isApiError(error, 'version_conflict')) setConflict(true)
      else if (isApiError(error, 'already_exists'))
        setProblems({ fields: { name: messages.segmentNameTaken }, other: [] })
      else if (isApiError(error, 'validation_failed')) setProblems(problemsFrom(error.details))
    },
  })

  const remove = useMutation({
    mutationFn: (id: string) =>
      client.requestNoContent('DELETE', apiPath`/segments/${id}`, { query: { version } }),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: segmentKeys.all })
      toast.show({ message: messages.segmentDeleted, tone: 'success' })
      void navigate('/segments')
    },
  })

  const submit = () => {
    setProblems(NO_PROBLEMS)
    setConflict(false)
    save.reset()
    const found = localProblems(form)
    if (found || !validateRuleGroup(form.rule).valid) {
      setProblems(localized(found ?? { fields: { rule: 'invalid' }, other: [] }, messages))
      return
    }
    save.mutate()
  }

  const deleteSegment = async () => {
    if (!segment) return
    try {
      await remove.mutateAsync(segment.id)
    } catch (error) {
      if (isApiError(error, 'segment_in_use')) {
        setConfirmDelete(false)
        setInUse(campaignsInUse(error))
        return
      }
      if (isApiError(error, 'version_conflict')) {
        setConfirmDelete(false)
        setConflict(true)
        return
      }
      throw error
    }
  }

  const reload = async () => {
    if (!onReload) return
    await onReload()
    setConflict(false)
  }

  const usageNames = new Map((detail?.usedBy ?? []).map((usage) => [usage.campaignId, usage.name]))
  const otherError =
    save.isError && !conflict && problems.other.length === 0 && Object.keys(problems.fields).length === 0

  return (
    <>
      <PageHeader
        title={segment ? segment.name : messages.segmentNewTitle}
        description={
          segment
            ? interpolate(messages.segmentChanged, { date: format.dateTime(segment.updatedAt) })
            : messages.segmentNewDescription
        }
        actions={
          writable ? (
            <>
              <Button variant="primary" loading={save.isPending} onClick={submit}>
                {segment ? messages.segmentSave : messages.segmentCreate}
              </Button>
              {segment ? (
                <Menu
                  label={messages.segmentMoreActions}
                  items={[
                    {
                      id: 'delete',
                      label: messages.segmentDelete,
                      icon: 'trash',
                      danger: true,
                      onSelect: () => setConfirmDelete(true),
                    },
                  ]}
                />
              ) : null}
            </>
          ) : null
        }
      />
      <div className="flex flex-col gap-4">
        {!writable ? <Notice title={messages.segmentReadOnly} /> : null}
        {conflict ? (
          <Notice
            tone="warning"
            urgent
            title={messages.segmentConflictTitle}
            actions={
              <Button size="sm" onClick={() => void reload()}>
                {messages.segmentConflictReload}
              </Button>
            }
          >
            {messages.segmentConflictBody}
          </Notice>
        ) : null}
        {inUse.length > 0 ? (
          <Notice tone="danger" urgent title={messages.segmentInUseTitle}>
            <p>{messages.segmentInUseBody}</p>
            <ul className="mt-2 list-disc pl-5">
              {inUse.map((id) => (
                <li key={id}>{usageNames.get(id) ?? id}</li>
              ))}
            </ul>
          </Notice>
        ) : null}
        {problems.other.length > 0 || otherError ? (
          <Notice tone="danger" urgent title={messages.segmentSaveFailed}>
            {problems.other.length > 0 ? problems.other.join(' ') : describeError(save.error, ui)}
          </Notice>
        ) : null}
        <Card title={messages.segmentBasics}>
          <div className="grid gap-4 md:grid-cols-2">
            <TextField
              label={messages.segmentName}
              required
              maxLength={120}
              value={form.name}
              disabled={!writable}
              error={problems.fields.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
            />
            <TextAreaField
              label={messages.segmentDescription}
              maxLength={500}
              rows={2}
              value={form.description}
              disabled={!writable}
              error={problems.fields.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
            />
          </div>
        </Card>
        <Card title={messages.segmentRule}>
          {problems.fields.rule ? (
            <div className="mb-3">
              <Notice tone="danger" urgent>
                {problems.fields.rule}
              </Notice>
            </div>
          ) : null}
          <RuleBuilder
            label={messages.segmentRule}
            value={form.rule}
            onChange={(rule) => setForm({ ...form, rule })}
            eventNames={support.eventNames}
            pseudonymizedKeys={pseudonymizedKeys}
            disabled={!writable}
          />
          <p className="mt-3 text-xs text-muted">{messages.segmentHistoryHint}</p>
        </Card>
        {detail ? <UsagePanel usedBy={detail.usedBy} messages={messages} /> : null}
      </div>
      {segment ? (
        <ConfirmDialog
          open={confirmDelete}
          title={interpolate(messages.segmentDeleteTitle, { name: segment.name })}
          consequence={messages.segmentDeleteConsequence}
          confirmLabel={messages.segmentDelete}
          onConfirm={deleteSegment}
          onCancel={() => setConfirmDelete(false)}
        />
      ) : null}
    </>
  )
}

export function SegmentCreateScreen() {
  return <SegmentEditor detail={null} />
}

export function SegmentEditScreen() {
  const messages = useMessages(insightMessages)
  const client = useApiClient()
  const { segmentId = '' } = useParams()
  const detail = useQuery({
    queryKey: segmentKeys.detail(segmentId),
    queryFn: ({ signal }) =>
      client.get(apiPath`/segments/${segmentId}`, segmentDetailResponseSchema, { signal }),
  })
  if (detail.isPending) return <Skeleton lines={6} />
  if (detail.isError) {
    return (
      <>
        <PageHeader title={messages.segmentsTitle} />
        <ErrorState
          error={detail.error}
          onRetry={() => {
            void detail.refetch()
          }}
        />
      </>
    )
  }
  if (detail.data.segment.id !== segmentId) return <EmptyState title={messages.segmentMissing} />
  return (
    <SegmentEditor
      key={`${detail.data.segment.id}:${String(detail.dataUpdatedAt)}`}
      detail={detail.data}
      onReload={() => detail.refetch()}
    />
  )
}
