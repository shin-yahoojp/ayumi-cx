import {
  campaignInputSchema,
  campaignResponseSchema,
  campaignUpdateRequestSchema,
  campaignWriteResponseSchema,
  liveSnapshotSchema,
  type Campaign,
  type SanitizationReport,
} from '@ayumi-cx/core'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Link, useBlocker, useLocation, useNavigate, useParams } from 'react-router-dom'
import { apiPath, isApiError, queryKeys, useApiClient } from '../../api/index.js'
import { useBreadcrumbTitle, useSession } from '../../app/index.js'
import { useViewport } from '../../app/header.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  ErrorState,
  Icon,
  Notice,
  PageHeader,
  Segmented,
  Skeleton,
  Steps,
  useToast,
  type Step,
} from '../../ui/index.js'
import { AudienceSection } from './audience-section.js'
import { BasicsSection } from './basics-section.js'
import { EditorNav } from './editor-nav.js'
import { sectionAnchor, type DraftUpdater } from './editor-context.js'
import { ExplainDialog } from './explain-dialog.js'
import { GoalSection } from './goal-section.js'
import { countIssues, issueMap, namesUnsavedImage, type CampaignText } from './issues.js'
import { LifecycleBar, publishedBy } from './lifecycle-bar.js'
import { campaignMessages } from './messages.js'
import {
  areBasicsEditable,
  changedSections,
  draftFromCampaign,
  isDefinitionEditable,
  newDraft,
  sameDraft,
  toCampaignInput,
  validateDraft,
  type CampaignDraft,
  DEFINITION_SECTIONS,
  type DefinitionSection,
} from './model.js'
import { PairingDialog } from './pairing-dialog.js'
import { PublishedDialog } from './publish-dialogs.js'
import { campaignKeys, refreshAfterLifecycleChange, wantCounts } from './query-keys.js'
import { RemovalReport } from './removal-report.js'
import { ReviewLine, sectionLabel } from './review-panel.js'
import { ScheduleSection } from './schedule-section.js'
import { changedCount, describeSections, sectionsWithBlockingIssues } from './section-summary.js'
import { STATUS_TONES } from './status.js'
import { TemplateGallery } from './template-gallery.js'
import { starterContent } from './templates.js'
import { TriggerSection } from './trigger-section.js'
import { useCurrentSection } from './use-current-section.js'
import { LivePreview } from './live-preview.js'
import { VariantsSection, variantLabel } from './variants-section.js'

const SAVED_NOTE_MS = 1200

type EditorPane = 'settings' | 'preview'

interface LocationState {
  sanitization?: SanitizationReport[]
}

function sanitizationFromState(state: unknown): SanitizationReport[] | null {
  if (typeof state !== 'object' || state === null) return null
  const reports = (state as LocationState).sanitization
  return Array.isArray(reports) ? reports : null
}

const SESSION_READ_RECENTLY_MS = 5_000

function sessionReadRecently(queryClient: QueryClient): boolean {
  const state = queryClient.getQueryState(queryKeys.session)
  if (state === undefined) return false
  return state.fetchStatus === 'fetching' || Date.now() - state.dataUpdatedAt < SESSION_READ_RECENTLY_MS
}

export function CampaignEditorRoute() {
  const { id } = useParams()
  const m = useMessages(campaignMessages)
  const client = useApiClient()
  const queryClient = useQueryClient()
  const { refresh } = useSession()
  useEffect(() => {
    if (!sessionReadRecently(queryClient)) void refresh()
  }, [id, refresh, queryClient])
  const query = useQuery({
    queryKey: campaignKeys.detail(id ?? ''),
    enabled: id !== undefined,
    queryFn: ({ signal }) => client.get(apiPath`/campaigns/${id ?? ''}`, campaignResponseSchema, { signal }),
  })

  if (id === undefined) return <CampaignEditor key="new" campaign={null} />
  if (query.isPending) return <Skeleton lines={8} label={m.title} />
  if (query.isError) {
    return (
      <>
        <BackLink />
        <PageHeader title={m.loadFailed} />
        <ErrorState
          error={query.error}
          onRetry={() => {
            void query.refetch()
          }}
        />
      </>
    )
  }
  return <CampaignEditor key={id} campaign={query.data.campaign} />
}

function BackLink() {
  const m = useMessages(campaignMessages)
  return (
    <Link to="/campaigns" className="mb-3 inline-block text-sm text-accent underline">
      {m.backToList}
    </Link>
  )
}

function EditorSection({
  section,
  changed,
  issueCount,
  m,
  optionalUnset = false,
  children,
}: {
  section: DefinitionSection
  changed: ReadonlySet<DefinitionSection> | null
  issueCount: number
  m: CampaignText
  optionalUnset?: boolean
  children: ReactNode
}) {
  const titleId = `${sectionAnchor(section)}-title`
  return (
    <section
      id={sectionAnchor(section)}
      aria-labelledby={titleId}
      className="mt-8 scroll-mt-4 border-t-2 border-ink pt-3.5 first:mt-4"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id={titleId} className="text-[17px] leading-6 font-semibold text-ink">
          {sectionLabel(section, m)}
        </h2>
        {optionalUnset ? <Badge>{m.navUnsetOptional}</Badge> : null}
        {changed?.has(section) ? <Badge tone="warning">{m.changedSinceLive}</Badge> : null}
        {issueCount > 0 ? (
          <Badge tone="danger">{interpolate(m.errorsInSection, { count: issueCount })}</Badge>
        ) : null}
      </div>
      <p className="mt-0.5 mb-3.5 text-[13px] leading-5 text-muted">{m[`sectionDesc_${section}`]}</p>
      {children}
    </section>
  )
}

function StatusSteps({
  status,
  approvalRequired,
}: {
  status: Campaign['status']
  approvalRequired: boolean
}) {
  const m = useMessages(campaignMessages)
  if (status === 'paused' || status === 'archived') {
    return <Badge tone={STATUS_TONES[status]}>{m[`status_${status}`]}</Badge>
  }
  const withReview = approvalRequired || status === 'in_review'
  const steps: Step[] = [
    { id: 'draft', label: m.status_draft },
    ...(withReview ? [{ id: 'in_review', label: m.status_in_review }] : []),
    { id: 'published', label: m.status_published },
  ]
  const current = steps.findIndex((step) => step.id === status)
  return (
    <div className="inline-flex h-7 items-center rounded-full border border-line px-3">
      <Steps steps={steps} current={current} size="sm" />
    </div>
  )
}

function useSaveShortcut(onSave: () => void) {
  const latest = useRef(onSave)
  useEffect(() => {
    latest.current = onSave
  })
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== 's' || !(event.ctrlKey || event.metaKey)) return
      if (event.altKey || event.shiftKey) return
      event.preventDefault()
      if (event.isComposing) return
      if (document.querySelector('[aria-modal="true"]')) return
      latest.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])
}

function readOnlyReason(campaign: Campaign | null, canWrite: boolean, m: CampaignText): string | null {
  if (!campaign) return null
  if (!canWrite) return m.readOnlyNoPermission
  if (campaign.status === 'in_review') return m.readOnlyInReview
  if (campaign.status === 'published') return m.readOnlyPublished
  if (campaign.status === 'archived') return m.readOnlyArchived
  return null
}

function useUnsavedGuard(dirty: boolean) {
  const skipGuardRef = useRef(false)
  const blocker = useBlocker(
    useCallback(
      ({
        currentLocation,
        nextLocation,
      }: {
        currentLocation: { pathname: string }
        nextLocation: { pathname: string }
      }) => dirty && !skipGuardRef.current && currentLocation.pathname !== nextLocation.pathname,
      [dirty],
    ),
  )
  useEffect(() => {
    if (!dirty) return undefined
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
    }
  }, [dirty])
  return { blocker, skipGuardRef }
}

export function CampaignEditor({ campaign: loaded }: { campaign: Campaign | null }) {
  const m = useMessages(campaignMessages)
  const format = useFormatters()
  const client = useApiClient()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const location = useLocation()
  const toast = useToast()
  const [published, setPublished] = useState<Campaign | null>(null)
  const [choosingTemplate, setChoosingTemplate] = useState(loaded === null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const overlayOpen = published !== null || choosingTemplate
  const wasOverlayOpen = useRef(false)
  useEffect(() => {
    if (wasOverlayOpen.current && !overlayOpen && document.activeElement === document.body) {
      headingRef.current?.focus()
    }
    wasOverlayOpen.current = overlayOpen
  }, [overlayOpen])
  const { session, meta, can } = useSession()
  const [campaign, setCampaign] = useState<Campaign | null>(loaded)
  const [baseline, setBaseline] = useState<CampaignDraft>(() =>
    loaded ? draftFromCampaign(loaded) : newDraft(interpolate(m.newVariantName, { letter: 'A' })),
  )
  const [draft, setDraft] = useState<CampaignDraft>(baseline)
  const [baseVersion, setBaseVersion] = useState(loaded?.version ?? 0)
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<unknown>(null)
  const [serverIssues, setServerIssues] = useState<ReadonlyMap<string, string>>(new Map())
  const [conflict, setConflict] = useState(false)
  const [conflictNote, setConflictNote] = useState<number | null>(null)
  const [sanitization, setSanitization] = useState<SanitizationReport[] | null>(() =>
    sanitizationFromState(location.state),
  )
  const [dialog, setDialog] = useState<'pair' | 'explain' | null>(null)
  const [justSaved, setJustSaved] = useState(false)
  const [variantIndex, setVariantIndex] = useState(0)
  const viewport = useViewport()
  const wide = viewport === 'wide'
  const [pane, setPane] = useState<EditorPane>('settings')
  const previewPane = viewport === 'medium' && pane === 'preview'
  const [fullPreview, setFullPreview] = useState(false)
  const [focusRequest, setFocusRequest] = useState<{ id: number; section: DefinitionSection | null }>({
    id: 0,
    section: null,
  })
  const formId = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const { current: currentSection, jumpTo } = useCurrentSection()
  const approvalRequired = (meta?.approval ?? 'required') === 'required'

  const canWrite = can('campaign:write')
  const status = campaign?.status ?? 'draft'
  const definitionReadOnly = !canWrite || !isDefinitionEditable(status)
  const basicsReadOnly = !canWrite || !areBasicsEditable(status)
  const dirty = !sameDraft(draft, baseline)
  const { blocker, skipGuardRef } = useUnsavedGuard(dirty)
  const policy = session?.contentPolicy ?? { assetOrigins: [], linkSchemes: [], allowHttpLinks: false }

  const live = useQuery({
    queryKey: campaignKeys.live(campaign?.id ?? ''),
    enabled: campaign?.live !== undefined && campaign.status === 'in_review',
    queryFn: ({ signal }) =>
      client.get(apiPath`/campaigns/${campaign?.id ?? ''}/live`, liveSnapshotSchema, { signal }),
  })

  const issues = useMemo(() => {
    const local = attempted ? issueMap(validateDraft(draft), m) : new Map<string, string>()
    for (const [path, message] of serverIssues) if (!local.has(path)) local.set(path, message)
    return local
  }, [attempted, draft, m, serverIssues])
  const blockingCount = useMemo(() => validateDraft(draft).length, [draft])

  const changed = useMemo(() => {
    if (!campaign || campaign.status !== 'in_review') return null
    return live.data ? changedSections(campaign.definition, live.data.definition) : null
  }, [campaign, live.data])
  const liveState: 'none' | 'loading' | 'error' | 'ready' = !campaign?.live
    ? 'none'
    : live.isPending
      ? 'loading'
      : live.isError
        ? 'error'
        : 'ready'

  const rows = useMemo(
    () =>
      describeSections({
        draft,
        baseline,
        issues,
        differsFromLive: changed,
        m,
        format,
      }),
    [draft, baseline, issues, changed, m, format],
  )
  const missingSections = useMemo(() => {
    const blocking = sectionsWithBlockingIssues(draft)
    return DEFINITION_SECTIONS.filter((section) => blocking.has(section))
  }, [draft])

  useBreadcrumbTitle(campaign ? campaign.name : m.newTitle)

  useEffect(() => {
    if (!justSaved) return undefined
    const timer = setTimeout(() => {
      setJustSaved(false)
    }, SAVED_NOTE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [justSaved])

  useEffect(() => {
    if (focusRequest.id === 0) return
    const scope = focusRequest.section
      ? document.getElementById(sectionAnchor(focusRequest.section))
      : formRef.current
    scope?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [focusRequest])

  const update: DraftUpdater = useCallback((mutate) => {
    setDraft((current) => {
      const next = structuredClone(current)
      mutate(next)
      return next
    })
    setServerIssues(new Map())
  }, [])

  function adopt(next: Campaign) {
    const fresh = draftFromCampaign(next)
    setCampaign(next)
    setBaseline(fresh)
    setDraft(fresh)
    setBaseVersion(next.version)
    setAttempted(false)
    setConflict(false)
    setConflictNote(null)
    queryClient.setQueryData(campaignKeys.detail(next.id), { campaign: next })
    void queryClient.invalidateQueries({ queryKey: campaignKeys.lists() })
  }

  async function refreshFromServer(): Promise<Campaign | null> {
    if (!campaign) return null
    const result = await client.get(apiPath`/campaigns/${campaign.id}`, campaignResponseSchema)
    queryClient.setQueryData(campaignKeys.detail(campaign.id), result)
    return result.campaign
  }

  function requestFocus(section: DefinitionSection | null) {
    setPane('settings')
    setFocusRequest((current) => ({ id: current.id + 1, section }))
  }

  function jumpToSection(section: DefinitionSection) {
    flushSync(() => {
      setPane('settings')
    })
    jumpTo(section)
  }

  function fixSection(section: DefinitionSection) {
    setAttempted(true)
    jumpToSection(section)
    requestFocus(section)
  }

  async function save() {
    setAttempted(true)
    setSaveError(null)
    if (validateDraft(draft).length > 0) {
      requestFocus(null)
      return
    }
    if (saving) return
    setSaving(true)
    try {
      const input = toCampaignInput(draft)
      if (!campaign) {
        const result = await client.post('/campaigns', input, campaignWriteResponseSchema, {
          bodySchema: campaignInputSchema,
        })
        queryClient.setQueryData(campaignKeys.detail(result.campaign.id), { campaign: result.campaign })
        void queryClient.invalidateQueries({ queryKey: campaignKeys.lists() })
        wantCounts(queryClient)
        toast.show({ message: m.created, tone: 'success' })
        skipGuardRef.current = true
        void navigate(`/campaigns/${result.campaign.id}`, {
          replace: true,
          state: { sanitization: result.sanitization },
        })
        return
      }
      const result = await client.put(
        apiPath`/campaigns/${campaign.id}`,
        { ...input, version: baseVersion },
        campaignWriteResponseSchema,
        { bodySchema: campaignUpdateRequestSchema },
      )
      adopt(result.campaign)
      setSanitization(result.sanitization)
      setJustSaved(true)
      toast.show({ message: m.saved, tone: 'success' })
    } catch (error) {
      if (isApiError(error, 'version_conflict')) {
        setConflict(true)
      } else {
        setSaveError(error)
        if (isApiError(error, 'validation_failed')) {
          setServerIssues(new Map(Object.entries(error.fieldErrors())))
          requestFocus(null)
        }
      }
    } finally {
      setSaving(false)
    }
  }

  async function resolveConflict(keepMine: boolean) {
    const latest = await refreshFromServer()
    if (!latest) return
    if (!keepMine) {
      adopt(latest)
      return
    }
    const fresh = draftFromCampaign(latest)
    setCampaign(latest)
    setBaseline(fresh)
    setBaseVersion(latest.version)
    setConflict(false)
    setConflictNote(latest.version)
    if (!isDefinitionEditable(latest.status)) {
      setDraft((current) => ({ ...fresh, name: current.name, description: current.description }))
    }
  }

  const reason = readOnlyReason(campaign, canWrite, m)
  const variantName = (variantId: string) =>
    campaign?.definition.variants.find((variant) => variant.id === variantId)?.name ?? variantId
  const sectionProps = { draft, update, issues, readOnly: definitionReadOnly }
  const activeVariantIndex = Math.min(variantIndex, draft.definition.variants.length - 1)
  const activeVariant = draft.definition.variants[activeVariantIndex]
  const pairButton =
    campaign && can('campaign:preview') && campaign.status !== 'archived' ? (
      <Button
        size="sm"
        onClick={() => {
          setDialog('pair')
        }}
      >
        {m.pairButton}
      </Button>
    ) : null
  const explainButton =
    campaign && can(['campaign:read', 'profile:read']) ? (
      <Button
        size="sm"
        onClick={() => {
          setDialog('explain')
        }}
      >
        {m.explainButton}
      </Button>
    ) : null
  const previewName = activeVariant ? variantLabel(activeVariant, activeVariantIndex, m) : ''

  const canSave = !basicsReadOnly && !saving && (dirty || campaign === null)
  useSaveShortcut(() => {
    if (canSave) void save()
  })

  return (
    <>
      <div className="-mx-4 -mt-5 -mb-8 flex flex-col max-md:pb-40 md:-mx-8 md:-mt-[26px] md:h-[calc(100%+58px)] md:min-h-0">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-3 md:min-h-14 md:px-5 md:py-2">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="max-w-full min-w-0 text-xl leading-7 font-semibold text-ink outline-none md:truncate"
          >
            {campaign ? campaign.name : m.newTitle}
          </h1>
          <StatusSteps status={status} approvalRequired={approvalRequired} />
          {viewport === 'medium' && activeVariant ? (
            <Segmented<EditorPane>
              label={m.editorPanes}
              value={pane}
              options={[
                { value: 'settings', label: m.editorPaneSettings },
                { value: 'preview', label: m.editorPanePreview },
              ]}
              onChange={setPane}
            />
          ) : null}
          <p className="text-[13px] leading-5 text-muted max-[1439px]:hidden">
            {campaign
              ? interpolate(m.editorDescription, {
                  version: campaign.version,
                  date: format.relative(campaign.updatedAt),
                })
              : m.newDescription}
          </p>
          <LifecycleBar
            campaign={campaign}
            unsaved={dirty}
            save={{
              formId,
              visible: !basicsReadOnly,
              enabled: canSave || saving,
              saving,
              justSaved,
              changeCount: changedCount(draft, baseline),
            }}
            onChanged={(next, action) => {
              adopt(next)
              refreshAfterLifecycleChange(queryClient, next.id)
              wantCounts(queryClient)
              if (publishedBy(action, next)) setPublished(next)
            }}
            onStale={() => {
              wantCounts(queryClient)
              void refreshFromServer().then((latest) => {
                if (!latest) return
                adopt(latest)
                refreshAfterLifecycleChange(queryClient, latest.id)
              })
            }}
            leading={
              viewport === 'narrow' && activeVariant ? (
                <Button
                  onClick={() => {
                    setFullPreview(true)
                  }}
                >
                  <Icon name="eye" size={14} />
                  {m.openPreview}
                </Button>
              ) : undefined
            }
            onDuplicated={(copy) => {
              queryClient.setQueryData(campaignKeys.detail(copy.id), { campaign: copy })
              void queryClient.invalidateQueries({ queryKey: campaignKeys.lists() })
              wantCounts(queryClient)
              void navigate(`/campaigns/${copy.id}`)
            }}
          />
          {campaign?.status === 'in_review' ? (
            <ReviewLine campaign={campaign} changed={changed} liveState={liveState} />
          ) : null}
        </div>
        <div className="grid md:min-h-0 md:flex-1 min-[768px]:grid-cols-[220px_minmax(0,1fr)] min-[1280px]:grid-cols-[220px_minmax(0,1fr)_400px] min-[1440px]:grid-cols-[240px_minmax(0,1fr)_480px]">
          <EditorNav
            rows={rows}
            current={currentSection}
            onJump={jumpToSection}
            onFix={fixSection}
            showReadiness={!definitionReadOnly}
            missing={missingSections}
          />
          <div
            hidden={previewPane}
            className="relative px-4 pb-6 md:min-h-0 md:overflow-y-auto md:px-7 md:pb-8"
          >
            <div className="flex max-w-3xl flex-col gap-4 pt-4">
              {wide ? null : (
                <div className="flex flex-wrap justify-end gap-2">
                  {pairButton}
                  {explainButton}
                </div>
              )}
              {campaign?.lastRejection && campaign.status !== 'in_review' ? (
                <Notice tone="warning" title={m.action_reject}>
                  {interpolate(m.lastRejection, {
                    date: format.dateTime(campaign.lastRejection.at),
                    note: campaign.lastRejection.note,
                  })}
                </Notice>
              ) : null}
              {campaign && campaign.warnings.length > 0 ? (
                <Notice tone="warning" title={m.warningsTitle}>
                  <ul className="flex list-disc flex-col gap-1 pl-5">
                    {campaign.warnings.map((warning, index) => (
                      <li key={`${warning.code}-${index}`}>
                        {interpolate(m[`warning_${warning.code}`], { detail: warning.detail })}
                      </li>
                    ))}
                  </ul>
                </Notice>
              ) : null}
              {reason ? <Notice tone="neutral">{reason}</Notice> : null}
              {conflict ? (
                <Notice
                  tone="danger"
                  urgent
                  title={m.conflictTitle}
                  actions={
                    <>
                      <Button
                        variant="secondary"
                        onClick={() => {
                          void resolveConflict(false)
                        }}
                      >
                        {m.conflictReload}
                      </Button>
                      <Button
                        variant="primary"
                        onClick={() => {
                          void resolveConflict(true)
                        }}
                      >
                        {m.conflictKeep}
                      </Button>
                    </>
                  }
                >
                  {m.conflictBody}
                </Notice>
              ) : null}
              {conflictNote !== null ? (
                <Notice tone="warning">{interpolate(m.conflictKept, { version: conflictNote })}</Notice>
              ) : null}
              {sanitization ? <RemovalReport reports={sanitization} variantName={variantName} /> : null}
            </div>
            <form
              id={formId}
              ref={formRef}
              noValidate
              className="max-w-3xl"
              onSubmit={(event) => {
                event.preventDefault()
                void save()
              }}
            >
              <EditorSection
                section="basics"
                changed={changed}
                issueCount={countIssues(issues, 'basics')}
                m={m}
              >
                <BasicsSection {...sectionProps} basicsReadOnly={basicsReadOnly} />
              </EditorSection>
              <EditorSection
                section="audience"
                changed={changed}
                issueCount={countIssues(issues, 'audience')}
                m={m}
              >
                <AudienceSection {...sectionProps} />
              </EditorSection>
              <EditorSection
                section="trigger"
                changed={changed}
                issueCount={countIssues(issues, 'trigger')}
                m={m}
              >
                <TriggerSection {...sectionProps} />
              </EditorSection>
              <EditorSection
                section="schedule"
                changed={changed}
                issueCount={countIssues(issues, 'schedule')}
                m={m}
              >
                <ScheduleSection {...sectionProps} />
              </EditorSection>
              <EditorSection
                section="variants"
                changed={changed}
                issueCount={countIssues(issues, 'variants')}
                m={m}
              >
                <VariantsSection
                  {...sectionProps}
                  policy={policy}
                  selected={activeVariantIndex}
                  onSelect={setVariantIndex}
                />
              </EditorSection>
              <EditorSection
                section="goal"
                changed={changed}
                issueCount={countIssues(issues, 'goal')}
                m={m}
                optionalUnset={draft.definition.goal === undefined}
              >
                <GoalSection {...sectionProps} />
              </EditorSection>
              <p role="status" className="sr-only">
                {attempted && blockingCount > 0 ? interpolate(m.errorsSummary, { count: blockingCount }) : ''}
              </p>
              {saveError !== null ? (
                <div className="mt-6">
                  {namesUnsavedImage(saveError) ? (
                    <Notice tone="danger" urgent>
                      {m.imagesNotStored}
                    </Notice>
                  ) : (
                    <ErrorState error={saveError} />
                  )}
                </div>
              ) : null}
            </form>
          </div>
          {(wide || previewPane) && activeVariant ? (
            <aside
              aria-label={m.previewColumn}
              className="relative min-h-0 overflow-y-auto border-line bg-canvas p-4 min-[1280px]:border-l"
            >
              <LivePreview
                name={previewName}
                content={activeVariant.content}
                policy={policy}
                headerAction={pairButton}
                footerAction={explainButton}
              />
            </aside>
          ) : null}
        </div>
      </div>
      {dialog === 'pair' && campaign ? (
        <PairingDialog
          campaign={campaign}
          unsaved={dirty}
          onClose={() => {
            setDialog(null)
          }}
        />
      ) : null}
      {dialog === 'explain' && campaign ? (
        <ExplainDialog
          campaign={campaign}
          onClose={() => {
            setDialog(null)
          }}
        />
      ) : null}
      {fullPreview && activeVariant ? (
        <Dialog
          open
          size="full"
          title={m.previewColumn}
          onClose={() => {
            setFullPreview(false)
          }}
        >
          <LivePreview
            titled={false}
            initialWidth="mobile"
            name={previewName}
            content={activeVariant.content}
            policy={policy}
          />
        </Dialog>
      ) : null}
      {choosingTemplate ? (
        <TemplateGallery
          name={activeVariant ? variantLabel(activeVariant, 0, m) : ''}
          hasContent={false}
          policy={policy}
          onApply={(template) => {
            const content = starterContent(template, m)
            update((next) => {
              const first = next.definition.variants[0]
              if (first) first.content = { ...first.content, ...content }
            })
            setChoosingTemplate(false)
          }}
          onStartBlank={() => {
            setChoosingTemplate(false)
          }}
          onClose={() => {
            setChoosingTemplate(false)
          }}
        />
      ) : null}
      {published ? (
        <PublishedDialog
          campaign={published}
          canReport={can('analytics:read')}
          onClose={() => {
            setPublished(null)
          }}
        />
      ) : null}
      <ConfirmDialog
        open={blocker.state === 'blocked'}
        title={m.unsavedTitle}
        consequence={m.unsavedBody}
        confirmLabel={m.leave}
        cancelLabel={m.stay}
        onConfirm={() => {
          blocker.proceed?.()
        }}
        onCancel={() => {
          blocker.reset?.()
        }}
      />
    </>
  )
}
