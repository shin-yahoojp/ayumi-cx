import type { ArmCounters, StoredEvent } from './analytics.js'
import type { Definition, LiveInfo } from './campaign.js'
import type { RuleGroup } from './rules.js'

export interface LiveCampaign {
  campaignId: string
  name: string
  status: 'published' | 'paused' | 'in_review'
  live: LiveInfo
  definition: Definition
  segments: Record<string, RuleGroup | null>
  requiredVariables: string[]
}

export type PreparedEvent = Omit<StoredEvent, 'profileId' | 'campaign' | 'preview' | 'push'> & {
  ringKey: string
  subject: { visitorId: string } | { userKey: string }
  link?: { userKey: string }
  decision?: {
    campaignId: string
    arm: string
    revision: number
    issuedAt: number
    preview: boolean
    label?: string
    reason?: 'user' | 'navigation'
    renderError?: string
  }
  pushOpen?: { campaignId: string }
}

export type CounterDelta =
  | { kind: 'daily'; day: string; fields: Record<string, number> }
  | {
      kind: 'campaign'
      campaignId: string
      revision: number
      arm: string
      day: string
      fields: Partial<ArmCounters>
    }
  | { kind: 'push_open'; pushCampaignId: string; day: string; platform: 'ios' | 'android' }
