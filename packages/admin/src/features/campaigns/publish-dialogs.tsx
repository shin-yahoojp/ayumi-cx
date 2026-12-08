import type { Campaign, ContentPolicy, MetaResponse } from '@ayumi-cx/core'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { EnvironmentBadge } from '../../app/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import { Dialog, Icon, Notice, buttonClasses, type IconName } from '../../ui/index.js'
import { removalsOf } from './live-preview.js'
import { campaignMessages } from './messages.js'
import { basisPointsToPercentText, draftFromCampaign, holdoutOf, validateDraft } from './model.js'
import { summaryOf } from './section-summary.js'
import { AllocationBar, variantLabel } from './variants-section.js'

function DetailRow({ icon, label, children }: { icon: IconName; label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[38px] items-center gap-3 py-1.5">
      <dt className="flex w-28 shrink-0 items-center gap-2 text-[13px] text-muted">
        <Icon name={icon} size={14} />
        {label}
      </dt>
      <dd className="min-w-0 flex-1 text-sm text-ink">{children}</dd>
    </div>
  )
}

function CheckLine({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2 text-[13px] text-muted">
      <span className={ok ? 'text-success' : 'text-danger'}>
        <Icon name={ok ? 'check' : 'alert'} size={14} />
      </span>
      {children}
    </li>
  )
}

export interface PublishDetailsProps {
  campaign: Campaign
  meta: MetaResponse | null
  approvalOff: boolean
  policy: ContentPolicy
}

export function PublishDetails({ campaign, meta, approvalOff, policy }: PublishDetailsProps) {
  const m = useMessages(campaignMessages)
  const format = useFormatters()
  const draft = draftFromCampaign(campaign)
  const { variants, goal } = draft.definition
  const context = {
    draft,
    baseline: draft,
    issues: new Map<string, string>(),
    differsFromLive: null,
    m,
    format,
  }
  const problems = validateDraft(draft).length
  const removed = variants.reduce((total, variant) => total + removalsOf(variant.content, policy).length, 0)
  const holdout = holdoutOf(variants)
  const shares = variants.map(
    (variant, index) => `${variantLabel(variant, index, m)} ${format.percent(variant.allocation / 10000, 2)}`,
  )
  shares.push(
    holdout === 0
      ? m.summaryNoHoldout
      : interpolate(m.summaryHoldout, { percent: basisPointsToPercentText(holdout) }),
  )

  return (
    <div className="flex flex-col gap-3">
      <dl className="divide-y divide-line border-y border-line">
        <DetailRow icon="route" label={m.publishRowWhere}>
          <EnvironmentBadge meta={meta} />
        </DetailRow>
        <DetailRow icon="people" label={m.publishRowWho}>
          {summaryOf('audience', context)}
        </DetailRow>
        <DetailRow icon="bolt" label={m.publishRowWhen}>
          {summaryOf('trigger', context)}
        </DetailRow>
        <DetailRow icon="calendar" label={m.publishRowPeriod}>
          {summaryOf('schedule', context)}
        </DetailRow>
        <DetailRow icon="split" label={m.publishRowShare}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <div className="w-32 shrink-0">
              <AllocationBar variants={variants} label={m.allocationBarLabel} />
            </div>
            <span>{shares.join(' ・ ')}</span>
          </div>
        </DetailRow>
        <DetailRow icon="target" label={m.publishRowGoal}>
          {goal ? summaryOf('goal', context) : <span className="text-muted">{m.publishGoalUnset}</span>}
        </DetailRow>
      </dl>
      <ul className="flex flex-col gap-1">
        <CheckLine ok={problems === 0}>
          {problems === 0 ? m.publishCheckValid : interpolate(m.publishCheckInvalid, { count: problems })}
        </CheckLine>
        <CheckLine ok={removed === 0}>
          {removed === 0 ? m.publishCheckClean : interpolate(m.publishCheckRemoved, { count: removed })}
        </CheckLine>
      </ul>
      {approvalOff ? <Notice tone="warning">{m.approvalOffNotice}</Notice> : null}
    </div>
  )
}

export function PublishFootnote() {
  const m = useMessages(campaignMessages)
  return <>{m.publishFootnote}</>
}

const WALK = 'M40 100h80V70h80V40h66'

// Every element ends in its finished state; the classes only add movement, so
// with reduced motion the picture appears complete at once.
export function PublishedArt() {
  return (
    <svg
      viewBox="0 0 320 120"
      aria-hidden="true"
      focusable="false"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="mb-2 h-30 w-80 max-w-full"
    >
      <path d={WALK} strokeWidth={3} className="stroke-line-strong [stroke-dasharray:1_8]" />
      <path d={WALK} pathLength={1} strokeWidth={3} className="ay-publish-path stroke-accent" />
      <circle cx={40} cy={100} r={8} strokeWidth={2} className="fill-accent stroke-accent" />
      <circle
        cx={120}
        cy={70}
        r={8}
        strokeWidth={2}
        className="ay-publish-node-1 fill-accent stroke-accent"
      />
      <circle
        cx={200}
        cy={40}
        r={8}
        strokeWidth={2}
        className="ay-publish-node-2 fill-accent stroke-accent"
      />
      <circle cx={266} cy={40} r={17} strokeWidth={2} className="ay-publish-ring stroke-accent opacity-0" />
      <circle cx={266} cy={40} r={17} className="ay-publish-goal fill-accent" />
      <path
        d="M258 40.5 263.5 46 274.5 34.5"
        pathLength={1}
        strokeWidth={3}
        className="ay-publish-check stroke-on-accent"
      />
    </svg>
  )
}

export interface PublishedDialogProps {
  campaign: Campaign
  canReport: boolean
  onClose: () => void
}

export function PublishedDialog({ campaign, canReport, onClose }: PublishedDialogProps) {
  const m = useMessages(campaignMessages)
  return (
    <Dialog
      open
      onClose={onClose}
      align="center"
      placement="center"
      closeOnOutsideClick
      art={<PublishedArt />}
      title={m.done_publish}
      description={
        <>
          <p>{interpolate(m.publishedNamed, { name: campaign.name })}</p>
          <p>{m.publishedNext}</p>
        </>
      }
      footer={
        <>
          <Link to="/campaigns" className={buttonClasses('secondary')}>
            {m.publishedToList}
          </Link>
          {canReport ? (
            <Link to={`/reports/${campaign.id}`} className={buttonClasses('primary')}>
              {m.publishedToReport}
            </Link>
          ) : null}
        </>
      }
    />
  )
}
