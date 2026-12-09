import type { CampaignStatus, EventType } from '@ayumi-cx/core'
import type { IconName } from '../../ui/index.js'
import type { InsightText } from './messages.js'

export function campaignStatusLabel(status: CampaignStatus, messages: InsightText): string {
  const labels: Record<CampaignStatus, string> = {
    draft: messages.statusDraft,
    in_review: messages.statusInReview,
    published: messages.statusPublished,
    paused: messages.statusPaused,
    archived: messages.statusArchived,
  }
  return labels[status]
}

const EVENT_ICONS: Record<EventType, IconName> = {
  session_start: 'play',
  page_view: 'page',
  page_leave: 'page',
  screen_view: 'phone',
  screen_leave: 'phone',
  app_foreground: 'app',
  app_background: 'app',
  user_link: 'link',
  profile_set: 'profile',
  custom: 'spark',
  campaign_exposure: 'campaign',
  campaign_impression: 'eye',
  campaign_click: 'pointer',
  campaign_dismiss: 'x',
  push_open: 'app',
}

export function eventTypeIcon(type: EventType): IconName {
  return EVENT_ICONS[type]
}

const MIDDLE_MARK = '…'
const SHORT_HEAD = 6
const SHORT_TAIL = 4

export function shortenMiddle(value: string): string {
  if (value.length <= SHORT_HEAD + SHORT_TAIL + 2) return value
  return `${value.slice(0, SHORT_HEAD)}${MIDDLE_MARK}${value.slice(-SHORT_TAIL)}`
}
