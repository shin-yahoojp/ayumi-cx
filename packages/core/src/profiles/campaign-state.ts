import { parseTimestamp } from '../conventions/index.js'
import {
  type CampaignState,
  DAY_MS,
  type Goal,
  HOLDOUT_ARM,
  type LiveCampaign,
  MAX_PROFILE_CAMPAIGNS,
  type PreparedEvent,
  SESSION_TIMEOUT_MS,
} from '../model/index.js'
import { removeKey } from './profile.js'

export const ATTRIBUTION_TOLERANCE_MS = 60_000

const WINDOW_MS: Readonly<Record<Exclude<Goal['window'], 'session'>, number>> = {
  '1d': DAY_MS,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
}

export type States = Record<string, CampaignState>
export type Decision = NonNullable<PreparedEvent['decision']>

export interface Moment {
  occurredAt: string
  occurred: number
  day: string
  sessionId: string | undefined
}

export interface Exposure {
  state: CampaignState
  first: boolean
}

export function stateOf(states: States, campaignId: string): CampaignState | undefined {
  return Object.hasOwn(states, campaignId) ? states[campaignId] : undefined
}

export function isArmOf(campaign: LiveCampaign, arm: string): boolean {
  return arm === HOLDOUT_ARM || campaign.definition.variants.some((variant) => variant.id === arm)
}

function revisionStart(decision: Decision, moment: Moment): Omit<CampaignState, LifetimeField> {
  const fields: Omit<CampaignState, LifetimeField> = {
    revision: decision.revision,
    arm: decision.arm,
    exposedAt: moment.occurredAt,
    lastExposureAt: moment.occurredAt,
    lastTokenIat: decision.issuedAt,
    clicked: false,
  }
  if (moment.sessionId !== undefined) fields.lastExposureSessionId = moment.sessionId
  return fields
}

type LifetimeField =
  | 'impressions'
  | 'clicks'
  | 'dismissals'
  | 'converted'
  | 'lastCadenceAt'
  | 'sessionId'
  | 'sessionImpressions'
  | 'dayKey'
  | 'dayImpressions'

function lifetimeOf(state: CampaignState | undefined): Pick<CampaignState, LifetimeField> {
  if (state === undefined) {
    return {
      impressions: 0,
      clicks: 0,
      dismissals: 0,
      converted: false,
      sessionImpressions: 0,
      dayImpressions: 0,
    }
  }
  const lifetime: Pick<CampaignState, LifetimeField> = {
    impressions: state.impressions,
    clicks: state.clicks,
    dismissals: state.dismissals,
    converted: state.converted,
    sessionImpressions: state.sessionImpressions,
    dayImpressions: state.dayImpressions,
  }
  if (state.lastCadenceAt !== undefined) lifetime.lastCadenceAt = state.lastCadenceAt
  if (state.sessionId !== undefined) lifetime.sessionId = state.sessionId
  if (state.dayKey !== undefined) lifetime.dayKey = state.dayKey
  return lifetime
}

function isAfter(moment: Moment, timestamp: string | undefined): boolean {
  if (timestamp === undefined) return true
  const earlier = parseTimestamp(timestamp)
  return earlier === null || moment.occurred >= earlier
}

function continueRevision(state: CampaignState, decision: Decision, moment: Moment): void {
  if (isAfter(moment, state.lastExposureAt)) {
    state.lastExposureAt = moment.occurredAt
    if (moment.sessionId === undefined) delete state.lastExposureSessionId
    else state.lastExposureSessionId = moment.sessionId
  }
  state.lastTokenIat = decision.issuedAt
}

// The issue time of a token is counted once per revision, and a revision never moves backwards.
export function recordExposure(states: States, decision: Decision, moment: Moment): Exposure | null {
  const current = stateOf(states, decision.campaignId)
  if (current !== undefined && current.revision > decision.revision) return null
  if (current?.revision === decision.revision) {
    if (decision.issuedAt <= current.lastTokenIat) return null
    continueRevision(current, decision, moment)
    return { state: current, first: false }
  }
  const state: CampaignState = { ...lifetimeOf(current), ...revisionStart(decision, moment) }
  states[decision.campaignId] = state
  return { state, first: true }
}

export function advanceCadence(state: CampaignState, moment: Moment): void {
  const forward = isAfter(moment, state.lastCadenceAt)
  state.impressions += 1
  if (moment.sessionId !== undefined && state.sessionId === moment.sessionId) state.sessionImpressions += 1
  else if (forward && moment.sessionId !== undefined) {
    state.sessionId = moment.sessionId
    state.sessionImpressions = 1
  }
  if (state.dayKey === moment.day) state.dayImpressions += 1
  else if (state.dayKey === undefined || moment.day > state.dayKey) {
    state.dayKey = moment.day
    state.dayImpressions = 1
  }
  if (forward) state.lastCadenceAt = moment.occurredAt
}

function insideWindow(goal: Goal, state: CampaignState, moment: Moment): boolean {
  const exposed = parseTimestamp(state.lastExposureAt)
  if (exposed === null || moment.occurred < exposed - ATTRIBUTION_TOLERANCE_MS) return false
  if (goal.window !== 'session') {
    return moment.occurred <= exposed + WINDOW_MS[goal.window] + ATTRIBUTION_TOLERANCE_MS
  }
  if (moment.sessionId !== undefined) return state.lastExposureSessionId === moment.sessionId
  return moment.occurred <= exposed + SESSION_TIMEOUT_MS + ATTRIBUTION_TOLERANCE_MS
}

export function converts(campaign: LiveCampaign, state: CampaignState | undefined, moment: Moment): boolean {
  const goal = campaign.definition.goal
  if (goal === undefined || state === undefined) return false
  if (state.revision !== campaign.live.experimentRevision || state.convertedAt !== undefined) return false
  return insideWindow(goal, state, moment)
}

function evictionOrder(states: States, a: string, b: string): number {
  const first = states[a]?.lastExposureAt ?? ''
  const second = states[b]?.lastExposureAt ?? ''
  if (first !== second) return first < second ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

export function boundStates(states: States): void {
  const keys = Object.keys(states)
  if (keys.length <= MAX_PROFILE_CAMPAIGNS) return
  keys.sort((a, b) => evictionOrder(states, a, b))
  for (const key of keys.slice(0, keys.length - MAX_PROFILE_CAMPAIGNS)) removeKey(states, key)
}
