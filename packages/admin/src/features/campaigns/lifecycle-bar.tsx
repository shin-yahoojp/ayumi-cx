import {
  actionInputSchema,
  campaignResponseSchema,
  campaignWriteResponseSchema,
  rejectRequestSchema,
  type Campaign,
} from '@ayumi-cx/core'
import { Fragment, useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { apiPath, isApiError, useApiClient } from '../../api/index.js'
import { useSession } from '../../app/index.js'
import { interpolate, useMessages } from '../../i18n/index.js'
import {
  Button,
  ConfirmDialog,
  Dialog,
  Menu,
  Notice,
  TextAreaField,
  buttonClasses,
  uiMessages,
  useToast,
  type MenuItem,
} from '../../ui/index.js'
import { namesUnsavedImage, type CampaignText } from './issues.js'
import { isSoloApproval, lifecycleOffers, type ActionOffer, type LifecycleAction } from './lifecycle.js'
import { campaignMessages } from './messages.js'
import { PublishDetails, PublishFootnote } from './publish-dialogs.js'

const KNOWN_ERRORS = [
  'self_approval',
  'review_outdated',
  'approval_required',
  'invalid_state',
  'validation_failed',
  'limit_exceeded',
  'reauth_required',
  'version_conflict',
] as const
type KnownError = (typeof KNOWN_ERRORS)[number]

const REFRESH_ON: ReadonlySet<string> = new Set(['invalid_state', 'version_conflict', 'review_outdated'])
const SESSION_STALE_ON: ReadonlySet<string> = new Set(['self_approval', 'approval_required'])

function isKnownError(code: string): code is KnownError {
  return (KNOWN_ERRORS as readonly string[]).includes(code)
}

export function actionErrorText(error: unknown, m: CampaignText): string | null {
  if (namesUnsavedImage(error)) return m.imagesNotStored
  if (!isApiError(error) || !isKnownError(error.code)) return null
  return m[`error_${error.code}`]
}

export interface SaveControl {
  formId: string
  visible: boolean
  enabled: boolean
  saving: boolean
  justSaved: boolean
  changeCount: number
}

export interface LifecycleBarProps {
  campaign: Campaign | null
  unsaved: boolean
  save: SaveControl
  onChanged: (campaign: Campaign, action: LifecycleAction) => void
  onStale: () => void
  onDuplicated: (campaign: Campaign) => void
  leading?: ReactNode
}

type PostAction = Exclude<LifecycleAction, 'reject' | 'duplicate'>

const MENU_ACTIONS: ReadonlySet<LifecycleAction> = new Set(['withdraw', 'reject', 'archive', 'duplicate'])
const PRIMARY_ACTIONS: ReadonlySet<LifecycleAction> = new Set(['approve', 'publish', 'submit'])
const KEYBOARD_SAVE = 'Control+S Meta+S'
const PUBLISHING_ACTIONS: ReadonlySet<LifecycleAction> = new Set(['publish', 'approve'])

export function publishedBy(action: LifecycleAction, campaign: Campaign): boolean {
  return PUBLISHING_ACTIONS.has(action) && campaign.status === 'published'
}

interface ToolbarItem {
  key: string
  primary: boolean
  node: ReactNode
}

function primariesLast(items: readonly ToolbarItem[]): ToolbarItem[] {
  return [...items.filter((item) => !item.primary), ...items.filter((item) => item.primary)]
}

export function LifecycleBar({
  campaign,
  unsaved,
  save,
  onChanged,
  onStale,
  onDuplicated,
  leading,
}: LifecycleBarProps) {
  const m = useMessages(campaignMessages)
  const client = useApiClient()
  const toast = useToast()
  const { session, meta, permissions, can, refresh } = useSession()
  const policy = session?.contentPolicy ?? { assetOrigins: [], linkSchemes: [], allowHttpLinks: false }
  const [pending, setPending] = useState<LifecycleAction | null>(null)
  const [failure, setFailure] = useState<{ action: LifecycleAction; error: unknown } | null>(null)
  const reasonPrefix = useId()
  const operatorId = session?.operator.id ?? ''
  const approvalMode = session?.approvalMode ?? 'two_person'
  const input = campaign
    ? ({
        campaign,
        approval: meta?.approval ?? 'required',
        approvalMode,
        operatorId,
        permissions,
        unsaved,
      } as const)
    : null
  const offers = input ? lifecycleOffers(input) : []
  const solo = input ? isSoloApproval(input) : false

  async function run(action: LifecycleAction, note?: string) {
    if (!campaign) return
    setFailure(null)
    try {
      if (action === 'duplicate') {
        const result = await client.request('POST', apiPath`/campaigns/${campaign.id}/duplicate`, {
          schema: campaignWriteResponseSchema,
        })
        toast.show({ message: m.done_duplicate, tone: 'success' })
        onDuplicated(result.campaign)
      } else if (action === 'reject') {
        const result = await client.post(
          apiPath`/campaigns/${campaign.id}/reject`,
          { version: campaign.version, note: note ?? '' },
          campaignResponseSchema,
          { bodySchema: rejectRequestSchema },
        )
        toast.show({ message: m.done_reject, tone: 'success' })
        onChanged(result.campaign, action)
      } else {
        const result = await client.post(
          actionPath(campaign.id, action),
          { version: campaign.version },
          campaignResponseSchema,
          { bodySchema: actionInputSchema },
        )
        if (!publishedBy(action, result.campaign)) {
          toast.show({ message: m[`done_${action}`], tone: 'success' })
        }
        onChanged(result.campaign, action)
      }
    } catch (error) {
      setFailure({ action, error })
      if (isApiError(error) && REFRESH_ON.has(error.code)) onStale()
      if (isApiError(error) && SESSION_STALE_ON.has(error.code)) void refresh()
    } finally {
      setPending(null)
    }
  }

  function ask(action: LifecycleAction) {
    setFailure(null)
    setPending(action)
  }

  const unsavedReasonId = `${reasonPrefix}-unsaved`
  const reasonIdOf = (offer: ActionOffer) =>
    offer.blockedBy === 'unsaved' ? unsavedReasonId : `${reasonPrefix}-${offer.action}`
  const primaryAction = offers.find((offer) => PRIMARY_ACTIONS.has(offer.action))?.action
  const saveIsPrimary = save.visible && save.enabled
  const menuItems: MenuItem[] = offers
    .filter((offer) => MENU_ACTIONS.has(offer.action))
    .map((offer) => ({
      id: offer.action,
      label: m[`action_${offer.action}`],
      danger: offer.action === 'archive',
      onSelect: () => {
        ask(offer.action)
      },
    }))

  const items: ToolbarItem[] = []
  if (campaign && campaign.status === 'published' && can('analytics:read')) {
    items.push({
      key: 'report',
      primary: false,
      node: (
        <Link to={`/reports/${campaign.id}`} className={buttonClasses('secondary')}>
          {m.rowReport}
        </Link>
      ),
    })
  }
  if (save.visible) {
    items.push({
      key: 'save',
      primary: saveIsPrimary,
      node: (
        <Button
          type="submit"
          form={save.formId}
          variant={saveIsPrimary ? 'primary' : 'secondary'}
          loading={save.saving}
          disabled={!save.enabled}
          aria-keyshortcuts={KEYBOARD_SAVE}
        >
          {m.save}
        </Button>
      ),
    })
  }
  for (const offer of offers) {
    if (MENU_ACTIONS.has(offer.action)) continue
    items.push({
      key: offer.action,
      primary: !saveIsPrimary && offer.action === primaryAction,
      node: (
        <Button
          variant={!saveIsPrimary && offer.action === primaryAction ? 'primary' : 'secondary'}
          disabled={offer.blockedBy !== null}
          aria-describedby={offer.blockedBy !== null ? reasonIdOf(offer) : undefined}
          onClick={() => {
            ask(offer.action)
          }}
        >
          {m[`action_${offer.action}`]}
        </Button>
      ),
    })
  }

  const otherReasons = offers.filter((offer) => offer.blockedBy !== null && offer.blockedBy !== 'unsaved')
  const showUnsavedReason = offers.some((offer) => offer.blockedBy === 'unsaved')
  const hasContent = items.length > 0 || menuItems.length > 0 || leading !== undefined
  if (!hasContent) return null

  return (
    <div className="contents">
      <div
        role="toolbar"
        aria-label={m.lifecycle}
        className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5 md:ml-auto max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-20 max-md:border-t max-md:border-line max-md:bg-surface max-md:px-4 max-md:pt-2 max-md:pb-3"
      >
        <div className="flex flex-wrap items-center gap-x-3 text-[13px] leading-5 max-md:w-full max-md:gap-x-2.5 max-md:gap-y-0">
          {unsaved ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-accent">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
              {interpolate(m.unsavedCount, { count: Math.max(save.changeCount, 1) })}
            </span>
          ) : null}
          {showUnsavedReason ? (
            <span id={unsavedReasonId} className="text-muted">
              {m.blocked_unsaved}
            </span>
          ) : null}
          {otherReasons.map((offer) => (
            <span key={offer.action} id={reasonIdOf(offer)} className="text-muted">
              {m[`action_${offer.action}`]}: {offer.blockedBy ? m[`blocked_${offer.blockedBy}`] : ''}
            </span>
          ))}
          <span role="status" className="text-muted">
            {save.justSaved && !unsaved ? m.savedInline : ''}
          </span>
        </div>
        <div className="flex items-center gap-2 max-md:w-full max-md:[&>*]:flex-1">
          {leading}
          {primariesLast(items).map((item) => (
            <Fragment key={item.key}>{item.node}</Fragment>
          ))}
          {menuItems.length > 0 ? (
            <div className="max-md:flex-none">
              <Menu label={m.moreActions} items={menuItems} />
            </div>
          ) : null}
        </div>
      </div>
      {failure ? (
        <div className="w-full">
          <Notice tone="danger" urgent title={m.actionFailedTitle}>
            {actionErrorText(failure.error, m) ?? <ErrorText error={failure.error} />}
          </Notice>
        </div>
      ) : null}
      {pending !== null && pending !== 'reject' ? (
        <ConfirmDialog
          open
          title={m[`confirmTitle_${pending}`]}
          consequence={pending === 'approve' && solo ? m.confirm_approve_solo : m[`confirm_${pending}`]}
          confirmLabel={m[`action_${pending}`]}
          tone={pending === 'archive' || pending === 'pause' ? 'danger' : 'primary'}
          details={
            campaign && PUBLISHING_ACTIONS.has(pending) ? (
              <PublishDetails
                campaign={campaign}
                meta={meta}
                approvalOff={approvalMode === 'off'}
                policy={policy}
              />
            ) : undefined
          }
          footerNote={PUBLISHING_ACTIONS.has(pending) ? <PublishFootnote /> : undefined}
          onConfirm={() => run(pending)}
          onCancel={() => {
            setPending(null)
          }}
        />
      ) : null}
      {pending === 'reject' ? (
        <RejectDialog
          m={m}
          onCancel={() => {
            setPending(null)
          }}
          onConfirm={(note) => run('reject', note)}
        />
      ) : null}
    </div>
  )
}

function actionPath(id: string, action: PostAction): string {
  switch (action) {
    case 'submit':
      return apiPath`/campaigns/${id}/submit`
    case 'withdraw':
      return apiPath`/campaigns/${id}/withdraw`
    case 'approve':
      return apiPath`/campaigns/${id}/approve`
    case 'publish':
      return apiPath`/campaigns/${id}/publish`
    case 'pause':
      return apiPath`/campaigns/${id}/pause`
    case 'archive':
      return apiPath`/campaigns/${id}/archive`
  }
}

function ErrorText({ error }: { error: unknown }) {
  const m = useMessages(campaignMessages)
  return <>{isApiError(error) && error.message ? error.message : m.actionFailedTitle}</>
}

function RejectDialog({
  m,
  onCancel,
  onConfirm,
}: {
  m: CampaignText
  onCancel: () => void
  onConfirm: (note: string) => Promise<void>
}) {
  const ui = useMessages(uiMessages)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [touched, setTouched] = useState(false)
  const trimmed = note.trim()
  const valid = trimmed.length >= 1 && trimmed.length <= 500

  async function submit() {
    setTouched(true)
    if (!valid || busy) return
    setBusy(true)
    await onConfirm(trimmed)
  }

  return (
    <Dialog
      open
      title={m.rejectTitle}
      description={m.rejectBody}
      dismissible={!busy}
      onClose={() => {
        if (!busy) onCancel()
      }}
      footer={
        <>
          <Button onClick={onCancel} disabled={busy}>
            {ui.cancel}
          </Button>
          <Button
            variant="danger"
            loading={busy}
            onClick={() => {
              void submit()
            }}
          >
            {m.action_reject}
          </Button>
        </>
      }
    >
      <TextAreaField
        label={m.rejectNote}
        hint={m.rejectNoteHint}
        required
        maxLength={500}
        value={note}
        error={touched && !valid ? m.issueRequired : undefined}
        onChange={(event) => {
          setNote(event.target.value)
        }}
      />
    </Dialog>
  )
}
