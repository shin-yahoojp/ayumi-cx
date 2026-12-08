import type { CampaignStatus } from '@ayumi-cx/core'
import type { Tone } from '../../ui/index.js'

export const STATUS_TONES: Record<CampaignStatus, Tone> = {
  draft: 'neutral',
  in_review: 'warning',
  published: 'success',
  paused: 'accent',
  archived: 'neutral',
}

export const STATUS_WORD_CLASSES: Record<CampaignStatus, string> = {
  draft: 'text-muted',
  in_review: 'text-ink',
  published: 'text-ink',
  paused: 'text-muted',
  archived: 'text-muted',
}
