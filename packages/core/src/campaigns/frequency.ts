import { dayKey, parseTimestamp } from '../conventions/index.js'
import type { CampaignState, Frequency } from '../model/index.js'

export interface FrequencyContext {
  now: number
  timezone: string
  sessionId?: string | undefined
}

export type FrequencyLimit =
  | 'stopAfterConversion'
  | 'stopAfterClicks'
  | 'stopAfterDismissals'
  | 'maxImpressionsTotal'
  | 'maxImpressionsPerDay'
  | 'maxImpressionsPerSession'
  | 'minIntervalSeconds'

export type FrequencyResult = { allowed: true } | { allowed: false; limit: FrequencyLimit }

function reached(count: number, limit: number | undefined): boolean {
  return limit !== undefined && count >= limit
}

function dayImpressions(state: CampaignState, ctx: FrequencyContext): number {
  return state.dayKey === dayKey(ctx.now, ctx.timezone) ? state.dayImpressions : 0
}

function sessionImpressions(state: CampaignState, ctx: FrequencyContext): number {
  if (ctx.sessionId === undefined || state.sessionId !== ctx.sessionId) return 0
  return state.sessionImpressions
}

function insideInterval(state: CampaignState, seconds: number | undefined, now: number): boolean {
  if (seconds === undefined || state.lastCadenceAt === undefined) return false
  const last = parseTimestamp(state.lastCadenceAt)
  return last === null || now - last < seconds * 1000
}

function reachedLimit(
  frequency: Frequency,
  state: CampaignState,
  ctx: FrequencyContext,
): FrequencyLimit | null {
  if (frequency.stopAfterConversion && state.converted) return 'stopAfterConversion'
  if (reached(state.clicks, frequency.stopAfterClicks)) return 'stopAfterClicks'
  if (reached(state.dismissals, frequency.stopAfterDismissals)) return 'stopAfterDismissals'
  if (reached(state.impressions, frequency.maxImpressionsTotal)) return 'maxImpressionsTotal'
  if (reached(dayImpressions(state, ctx), frequency.maxImpressionsPerDay)) return 'maxImpressionsPerDay'
  if (reached(sessionImpressions(state, ctx), frequency.maxImpressionsPerSession)) {
    return 'maxImpressionsPerSession'
  }
  return insideInterval(state, frequency.minIntervalSeconds, ctx.now) ? 'minIntervalSeconds' : null
}

export function checkFrequency(
  frequency: Frequency,
  state: CampaignState | undefined,
  ctx: FrequencyContext,
): FrequencyResult {
  if (state === undefined) return { allowed: true }
  const limit = reachedLimit(frequency, state, ctx)
  return limit === null ? { allowed: true } : { allowed: false, limit }
}
