import { assignArm, checkFrequency } from '../campaigns/index.js'
import {
  type CampaignState,
  type DecideRequest,
  type DeviceType,
  type ExplainResponse,
  HOLDOUT_ARM,
  type LiveCampaign,
  MAX_DECISION_MESSAGES,
  type Platform,
  type Profile,
  type Variant,
  isForbiddenKey,
} from '../model/index.js'
import { inSchedule, matchTargeting } from '../rules/index.js'

export type SkipReason = NonNullable<ExplainResponse['reason']>

export const DETAIL_DECISION_LIMIT = 'decision_limit'
export const DETAIL_EVALUATION_ERROR = 'evaluation_error'

export interface DecideInput {
  profile: Profile
  live: readonly LiveCampaign[]
  platform: Platform
  deviceType?: DeviceType | undefined
  location: DecideRequest['location']
  sessionId?: string | undefined
  now: number
  timezone: string
  assignKey: CryptoKey
}

export interface SelectedCampaign {
  campaignId: string
  revision: number
  arm: string
  variant: Variant | null
}

export interface SkippedCampaign {
  campaignId: string
  reason: SkipReason
  detail?: string
}

export interface DecideResult {
  selected: SelectedCampaign[]
  skipped: SkippedCampaign[]
}

type Evaluation = { selected: SelectedCampaign } | { skipped: SkippedCampaign }

class Skip extends Error {
  readonly reason: SkipReason
  readonly detail: string | undefined

  constructor(reason: SkipReason, detail?: string) {
    super(reason)
    this.reason = reason
    this.detail = detail
  }
}

function skipped(campaignId: string, reason: SkipReason, detail?: string): SkippedCampaign {
  return detail === undefined ? { campaignId, reason } : { campaignId, reason, detail }
}

function byPriority(a: LiveCampaign, b: LiveCampaign): number {
  const difference = b.definition.priority - a.definition.priority
  if (difference !== 0) return difference
  return a.campaignId < b.campaignId ? -1 : a.campaignId > b.campaignId ? 1 : 0
}

function missingVariable(campaign: LiveCampaign, profile: Profile): string | null {
  for (const key of [...campaign.requiredVariables].sort()) {
    if (isForbiddenKey(key) || !Object.hasOwn(profile.properties, key)) return key
    const value = profile.properties[key]
    if (value === undefined || typeof value === 'object') return key
  }
  return null
}

function stateOf(profile: Profile, campaignId: string): CampaignState | undefined {
  return Object.hasOwn(profile.campaigns, campaignId) ? profile.campaigns[campaignId] : undefined
}

function variantOf(campaign: LiveCampaign, arm: string): Variant | null {
  if (arm === HOLDOUT_ARM) return null
  const variant = campaign.definition.variants.find((candidate) => candidate.id === arm)
  if (variant?.enabled !== true) throw new Skip('no_arm')
  return variant
}

// The steps run inside a stage so that a failure is reported under the step that failed.
async function stage<T>(reason: SkipReason, step: () => T | Promise<T>): Promise<T> {
  try {
    return await step()
  } catch (error) {
    if (error instanceof Skip) throw error
    throw new Skip(reason, DETAIL_EVALUATION_ERROR)
  }
}

async function armFor(
  campaign: LiveCampaign,
  state: CampaignState | undefined,
  input: DecideInput,
): Promise<string> {
  const revision = campaign.live.experimentRevision
  if (state?.revision === revision) return state.arm
  const { variants } = campaign.definition
  const arm = await assignArm(input.assignKey, campaign.campaignId, revision, input.profile.id, variants)
  if (arm === null) throw new Skip('no_arm')
  return arm
}

async function select(campaign: LiveCampaign, input: DecideInput): Promise<SelectedCampaign> {
  const { definition, campaignId } = campaign
  const { profile, now, timezone } = input
  if (!(await stage('schedule', () => inSchedule(definition.schedule, now)))) throw new Skip('schedule')
  const request = { platform: input.platform, deviceType: input.deviceType, location: input.location }
  const targeting = await stage('rule', () =>
    matchTargeting(definition.targeting, campaign.segments, profile, request, { now, timezone }),
  )
  if (!targeting.matches) throw new Skip(targeting.reason, targeting.detail)
  const missing = await stage('missing_variable', () => missingVariable(campaign, profile))
  if (missing !== null) throw new Skip('missing_variable', missing)
  const state = stateOf(profile, campaignId)
  const arm = await stage('no_arm', () => armFor(campaign, state, input))
  const variant = await stage('no_arm', () => variantOf(campaign, arm))
  const frequency = await stage('frequency', () =>
    checkFrequency(definition.frequency, state, { now, timezone, sessionId: input.sessionId }),
  )
  if (!frequency.allowed) throw new Skip('frequency', frequency.limit)
  return { campaignId, revision: campaign.live.experimentRevision, arm, variant }
}

async function evaluate(campaign: LiveCampaign, input: DecideInput): Promise<Evaluation> {
  try {
    return { selected: await select(campaign, input) }
  } catch (error) {
    if (error instanceof Skip) return { skipped: skipped(campaign.campaignId, error.reason, error.detail) }
    return { skipped: skipped(campaign.campaignId, 'rule', DETAIL_EVALUATION_ERROR) }
  }
}

export async function decide(input: DecideInput): Promise<DecideResult> {
  const result: DecideResult = { selected: [], skipped: [] }
  const seen = new Set<string>()
  for (const campaign of [...input.live].sort(byPriority)) {
    if (seen.has(campaign.campaignId)) continue
    seen.add(campaign.campaignId)
    if (campaign.status !== 'published') {
      result.skipped.push(skipped(campaign.campaignId, 'not_published'))
      continue
    }
    if (result.selected.length >= MAX_DECISION_MESSAGES) {
      result.skipped.push(skipped(campaign.campaignId, 'frequency', DETAIL_DECISION_LIMIT))
      continue
    }
    const evaluation = await evaluate(campaign, input)
    if ('selected' in evaluation) result.selected.push(evaluation.selected)
    else result.skipped.push(evaluation.skipped)
  }
  return result
}
