import {
  CLIENT_ID_PATTERN,
  type CampaignState,
  type EventCounter,
  type LiveCampaign,
  MAX_COUNTER_DAYS,
  MAX_MERGED_VISITORS,
  MAX_PROFILE_PROPERTIES,
  MAX_RECENT_EVENT_IDS,
  type Profile,
} from '../model/index.js'
import { mergePushOpens } from './push-opens.js'
import { dayNumber } from '../rules/days.js'
import { type States, boundStates } from './campaign-state.js'
import { type Counters, boundCounters, liveEventKeys, newestDay, pruneCounters } from './counters.js'
import { cloneCounter, cloneProfile, cloneState, cloneValue, kindOfProfileId } from './profile.js'

export interface MergeContext {
  profileId: string
  visitorId: string
  now: number
  live: readonly LiveCampaign[]
}

function requireMerge(identified: Profile | null, anonymous: Profile, ctx: MergeContext): void {
  if (kindOfProfileId(ctx.profileId) !== 'identified') {
    throw new TypeError('ctx.profileId must name an identified profile')
  }
  if (identified !== null && (identified.id !== ctx.profileId || identified.kind !== 'identified')) {
    throw new TypeError('the identified profile is not the one ctx.profileId names')
  }
  if (typeof ctx.visitorId !== 'string' || !CLIENT_ID_PATTERN.test(ctx.visitorId)) {
    throw new TypeError('ctx.visitorId is not a visitor id')
  }
  if (anonymous.kind !== 'anonymous' || anonymous.id !== `v:${ctx.visitorId}`) {
    throw new TypeError('the anonymous profile is not the profile of ctx.visitorId')
  }
  if (!Number.isFinite(ctx.now)) throw new TypeError('ctx.now must be epoch milliseconds')
  if (!Array.isArray(ctx.live)) throw new TypeError('ctx.live must be the live set')
}

function adopt(anonymous: Profile, ctx: MergeContext): Profile {
  const adopted = cloneProfile(anonymous)
  adopted.id = ctx.profileId
  adopted.kind = 'identified'
  adopted.mergedVisitors = []
  return adopted
}

// A copied server-owned property stays server-owned, so a client cannot change what a backend asserted.
function fillProperties(target: Profile, anonymous: Profile): void {
  let count = Object.keys(target.properties).length
  for (const key of Object.keys(anonymous.properties)) {
    const value = anonymous.properties[key]
    if (value === undefined || Object.hasOwn(target.properties, key)) continue
    if (count >= MAX_PROFILE_PROPERTIES) return
    const serverOwned = anonymous.serverKeys.includes(key)
    if (serverOwned && target.serverKeys.length >= MAX_PROFILE_PROPERTIES) continue
    target.properties[key] = cloneValue(value)
    if (serverOwned && !target.serverKeys.includes(key)) target.serverKeys.push(key)
    count += 1
  }
}

function sumCounter(target: EventCounter, other: EventCounter): void {
  target.total += other.total
  for (const day of Object.keys(other.days)) {
    target.days[day] =
      (Object.hasOwn(target.days, day) ? (target.days[day] ?? 0) : 0) + (other.days[day] ?? 0)
  }
  if (other.lastDay > target.lastDay) target.lastDay = other.lastDay
}

function mergeCounters(target: Counters, other: Readonly<Counters>): void {
  for (const key of Object.keys(other)) {
    const counter = other[key]
    if (counter === undefined) continue
    const existing = Object.hasOwn(target, key) ? target[key] : undefined
    if (existing === undefined) target[key] = cloneCounter(counter)
    else sumCounter(existing, counter)
  }
}

// The merge has no time zone, so buckets are bounded from the newest day either profile has counted.
function boundCounterDays(counters: Counters): void {
  const newest = newestDay(counters)
  const number = newest === null ? null : dayNumber(newest)
  if (number !== null) pruneCounters(counters, number - MAX_COUNTER_DAYS + 1)
}

function later(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined) return b
  if (b === undefined) return a
  return b > a ? b : a
}

function earlier(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined) return b
  if (b === undefined) return a
  return b < a ? b : a
}

type CadenceFields = Pick<CampaignState, 'sessionId' | 'sessionImpressions' | 'dayKey' | 'dayImpressions'>

function cadenceSide(identified: CampaignState, anonymous: CampaignState): CampaignState {
  if (anonymous.lastCadenceAt === undefined) return identified
  if (identified.lastCadenceAt === undefined) return anonymous
  return anonymous.lastCadenceAt > identified.lastCadenceAt ? anonymous : identified
}

function cadenceOf(state: CampaignState): CadenceFields {
  const cadence: CadenceFields = {
    sessionImpressions: state.sessionImpressions,
    dayImpressions: state.dayImpressions,
  }
  if (state.sessionId !== undefined) cadence.sessionId = state.sessionId
  if (state.dayKey !== undefined) cadence.dayKey = state.dayKey
  return cadence
}

type RevisionFields = Pick<
  CampaignState,
  | 'revision'
  | 'arm'
  | 'exposedAt'
  | 'lastExposureAt'
  | 'lastExposureSessionId'
  | 'lastTokenIat'
  | 'clicked'
  | 'convertedAt'
>

function revisionOf(state: CampaignState): RevisionFields {
  const fields: RevisionFields = {
    revision: state.revision,
    arm: state.arm,
    exposedAt: state.exposedAt,
    lastExposureAt: state.lastExposureAt,
    lastTokenIat: state.lastTokenIat,
    clicked: state.clicked,
  }
  if (state.lastExposureSessionId !== undefined) fields.lastExposureSessionId = state.lastExposureSessionId
  if (state.convertedAt !== undefined) fields.convertedAt = state.convertedAt
  return fields
}

function sameRevision(identified: CampaignState, anonymous: CampaignState): RevisionFields {
  const newer = anonymous.lastExposureAt > identified.lastExposureAt ? anonymous : identified
  const fields: RevisionFields = {
    revision: identified.revision,
    arm: identified.arm,
    exposedAt: anonymous.exposedAt < identified.exposedAt ? anonymous.exposedAt : identified.exposedAt,
    lastExposureAt: newer.lastExposureAt,
    lastTokenIat: Math.max(identified.lastTokenIat, anonymous.lastTokenIat),
    clicked: identified.clicked || anonymous.clicked,
  }
  if (newer.lastExposureSessionId !== undefined) fields.lastExposureSessionId = newer.lastExposureSessionId
  const convertedAt = earlier(identified.convertedAt, anonymous.convertedAt)
  if (convertedAt !== undefined) fields.convertedAt = convertedAt
  return fields
}

function revisionFields(identified: CampaignState, anonymous: CampaignState): RevisionFields {
  if (identified.revision === anonymous.revision) return sameRevision(identified, anonymous)
  return revisionOf(anonymous.revision > identified.revision ? anonymous : identified)
}

function mergeState(identified: CampaignState, anonymous: CampaignState): CampaignState {
  const state: CampaignState = {
    impressions: identified.impressions + anonymous.impressions,
    clicks: identified.clicks + anonymous.clicks,
    dismissals: identified.dismissals + anonymous.dismissals,
    converted: identified.converted || anonymous.converted,
    ...cadenceOf(cadenceSide(identified, anonymous)),
    ...revisionFields(identified, anonymous),
  }
  const lastCadenceAt = later(identified.lastCadenceAt, anonymous.lastCadenceAt)
  if (lastCadenceAt !== undefined) state.lastCadenceAt = lastCadenceAt
  return state
}

function mergeStates(target: States, other: Readonly<States>): void {
  for (const campaignId of Object.keys(other)) {
    const state = other[campaignId]
    if (state === undefined) continue
    const existing = Object.hasOwn(target, campaignId) ? target[campaignId] : undefined
    target[campaignId] = existing === undefined ? cloneState(state) : mergeState(existing, state)
  }
}

// Neither ring records time, so the newest entries of both are taken in turn.
function mergeRings(identified: readonly string[], anonymous: readonly string[]): string[] {
  const kept = new Set<string>()
  const length = Math.max(identified.length, anonymous.length)
  for (let back = 1; back <= length && kept.size < MAX_RECENT_EVENT_IDS; back += 1) {
    for (const ring of [anonymous, identified]) {
      const key = ring[ring.length - back]
      if (key !== undefined && kept.size < MAX_RECENT_EVENT_IDS) kept.add(key)
    }
  }
  return [...kept].reverse()
}

function union<T>(first: readonly T[], second: readonly T[]): T[] {
  return [...new Set([...first, ...second])]
}

function mergeInto(target: Profile, anonymous: Profile): void {
  fillProperties(target, anonymous)
  target.firstSeenAt = earlier(target.firstSeenAt, anonymous.firstSeenAt) ?? target.firstSeenAt
  target.lastSeenAt = later(target.lastSeenAt, anonymous.lastSeenAt) ?? target.lastSeenAt
  target.sessionCount += anonymous.sessionCount
  target.platforms = union(target.platforms, anonymous.platforms)
  mergeCounters(target.counters, anonymous.counters)
  mergeStates(target.campaigns, anonymous.campaigns)
  mergePushOpens(target, anonymous)
  target.recentEventIds = mergeRings(target.recentEventIds, anonymous.recentEventIds)
}

function bound(profile: Profile, ctx: MergeContext): void {
  boundCounterDays(profile.counters)
  boundCounters(profile.counters, () => liveEventKeys(ctx.live), [])
  boundStates(profile.campaigns)
}

export function mergeProfiles(identified: Profile | null, anonymous: Profile, ctx: MergeContext): Profile {
  requireMerge(identified, anonymous, ctx)
  if (identified?.mergedVisitors.includes(ctx.visitorId) === true) return identified
  const merged = identified === null ? adopt(anonymous, ctx) : cloneProfile(identified)
  if (identified !== null) mergeInto(merged, anonymous)
  bound(merged, ctx)
  merged.mergedVisitors = [...merged.mergedVisitors, ctx.visitorId].slice(-MAX_MERGED_VISITORS)
  return merged
}
