import type { Campaign } from '@ayumi-cx/core'
import { useState } from 'react'
import { useSession } from '../../app/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import type { CampaignText } from './issues.js'
import { campaignMessages } from './messages.js'
import type { DefinitionSection } from './model.js'

const SECTION_LABEL: Record<DefinitionSection, keyof CampaignText> = {
  basics: 'sectionBasics',
  audience: 'sectionAudience',
  trigger: 'sectionTrigger',
  schedule: 'sectionSchedule',
  variants: 'sectionVariants',
  goal: 'sectionGoal',
}

export function sectionLabel(section: DefinitionSection, m: CampaignText): string {
  return m[SECTION_LABEL[section]]
}

export interface ReviewLineProps {
  campaign: Campaign
  changed: ReadonlySet<DefinitionSection> | null
  liveState: 'none' | 'loading' | 'error' | 'ready'
}

function comparisonText(
  changed: ReadonlySet<DefinitionSection> | null,
  liveState: ReviewLineProps['liveState'],
  m: CampaignText,
): string | null {
  if (liveState === 'none') return m.neverPublished
  if (liveState !== 'ready') return null
  const sections = changed ? [...changed].map((section) => sectionLabel(section, m)) : []
  if (sections.length === 0) return m.noChangedSections
  return interpolate(m.changedSections, { sections: sections.join(', ') })
}

function OtherOperator({ id, m }: { id: string; m: CampaignText }) {
  const [shown, setShown] = useState(false)
  return (
    <button
      type="button"
      aria-expanded={shown}
      onClick={() => {
        setShown((current) => !current)
      }}
      className="rounded-sm underline decoration-dotted underline-offset-2 hover:text-ink"
    >
      {shown ? interpolate(m.anotherOperator, { id }) : m.anotherOperatorUnnamed}
      {shown ? null : <span className="sr-only"> ({m.showOperatorId})</span>}
    </button>
  )
}

function SubmittedBy({ review, m }: { review: NonNullable<Campaign['review']>; m: CampaignText }) {
  const format = useFormatters()
  const { session } = useSession()
  const date = format.dateTime(review.submittedAt)
  if (review.submittedBy === session?.operator.id) {
    return <span>{interpolate(m.submittedBy, { who: m.you, date })}</span>
  }
  const [before = '', after = ''] = interpolate(m.submittedBy, { date }).split('{who}')
  return (
    <span>
      {before}
      <OtherOperator id={review.submittedBy} m={m} />
      {after}
    </span>
  )
}

export function ReviewLine({ campaign, changed, liveState }: ReviewLineProps) {
  const m = useMessages(campaignMessages)
  const review = campaign.review
  if (!review) return null
  const comparison = comparisonText(changed, liveState, m)
  return (
    <p className="w-full text-[13px] leading-5 text-muted">
      <SubmittedBy review={review} m={m} /> {comparison ? <span>{comparison}</span> : null}
      {liveState === 'error' ? <span className="text-danger">{m.liveLoadFailed}</span> : null}
    </p>
  )
}
