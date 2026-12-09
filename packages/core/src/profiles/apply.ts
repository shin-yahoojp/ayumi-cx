import { dayKey, formatTimestamp, parseTimestamp } from '../conventions/index.js'
import {
  type CounterDelta,
  type EventIssue,
  HOLDOUT_ARM,
  type LiveCampaign,
  MAX_PROFILE_PROPERTIES,
  MAX_RECENT_EVENT_IDS,
  OTHER_CUSTOM_EVENT_KEY,
  type PreparedEvent,
  type Profile,
  type StoredEvent,
  isForbiddenKey,
  platformSchema,
} from '../model/index.js'
import { eventKeyOf } from '../rules/index.js'
import {
  type Decision,
  type Moment,
  advanceCadence,
  boundStates,
  converts,
  isArmOf,
  recordExposure,
  stateOf,
} from './campaign-state.js'
import { boundCounters, countEvent, liveEventKeys, pruneCounters, windowStart } from './counters.js'
import { type DeltaCollector, createDeltaCollector } from './deltas.js'
import { recordPushOpen } from './push-opens.js'
import { cloneProfile, cloneValue, emptyProfile, kindOfProfileId } from './profile.js'

export const WARNING_SERVER_OWNED = 'server_owned_property'
export const WARNING_PROPERTY_LIMIT = 'profile_property_limit'

export interface ApplyContext {
  profileId: string
  now: number
  timezone: string
  live: readonly LiveCampaign[]
  registeredEventNames: ReadonlySet<string>
}

export interface ApplyResult {
  profile: Profile
  stored: StoredEvent[]
  deltas: CounterDelta[]
  warnings: EventIssue[]
}

interface Reduction {
  ctx: ApplyContext
  draft: Profile | null
  seen: Set<string>
  processed: string[]
  liveById: Map<string, LiveCampaign>
  goals: Map<string, LiveCampaign[]>
  addedCounters: string[]
  deltas: DeltaCollector
  stored: StoredEvent[]
  warnings: EventIssue[]
}

const CAMPAIGN_TYPES: readonly string[] = [
  'campaign_exposure',
  'campaign_impression',
  'campaign_click',
  'campaign_dismiss',
]

function indexLive(live: readonly LiveCampaign[]): Pick<Reduction, 'liveById' | 'goals'> {
  const liveById = new Map<string, LiveCampaign>()
  const goals = new Map<string, LiveCampaign[]>()
  for (const campaign of live) {
    if (liveById.has(campaign.campaignId)) continue
    liveById.set(campaign.campaignId, campaign)
    const goal = campaign.definition.goal
    if (goal === undefined) continue
    const key = eventKeyOf(goal.event)
    goals.set(key, [...(goals.get(key) ?? []), campaign])
  }
  return { liveById, goals }
}

function momentOf(event: PreparedEvent, timezone: string): Moment {
  const occurred = parseTimestamp(event.occurredAt)
  if (occurred === null) throw new TypeError('a prepared event needs a valid occurredAt')
  return {
    occurredAt: event.occurredAt,
    occurred,
    day: dayKey(occurred, timezone),
    sessionId: event.sessionId,
  }
}

function eventKey(event: PreparedEvent): string {
  if (event.type !== 'custom') return event.type
  if (event.name === undefined) throw new TypeError('a custom event needs a name')
  return `custom:${event.name}`
}

function dailyField(event: PreparedEvent, registered: ReadonlySet<string>): string {
  if (event.type !== 'custom') return `e:${event.type}`
  return event.name !== undefined && registered.has(event.name)
    ? `e:custom:${event.name}`
    : `e:${OTHER_CUSTOM_EVENT_KEY}`
}

function storedEvent(
  event: PreparedEvent,
  profileId: string,
  campaign?: StoredEvent['campaign'],
  push?: StoredEvent['push'],
): StoredEvent {
  const stored: StoredEvent = {
    id: event.id,
    type: event.type,
    timestamp: event.timestamp,
    occurredAt: event.occurredAt,
    receivedAt: event.receivedAt,
    profileId,
    platform: event.platform,
    source: event.source,
  }
  if (event.name !== undefined) stored.name = event.name
  if (event.visitorId !== undefined) stored.visitorId = event.visitorId
  if (event.sessionId !== undefined) stored.sessionId = event.sessionId
  if (event.page !== undefined) stored.page = event.page
  if (event.screen !== undefined) stored.screen = event.screen
  if (event.dwellMs !== undefined) stored.dwellMs = event.dwellMs
  if (event.maxScrollPercent !== undefined) stored.maxScrollPercent = event.maxScrollPercent
  if (event.properties !== undefined) stored.properties = event.properties
  if (event.profile !== undefined) stored.profile = event.profile
  if (event.device !== undefined) stored.device = event.device
  if (campaign !== undefined) stored.campaign = campaign
  if (push !== undefined) stored.push = push
  if (event.decision?.preview === true) stored.preview = true
  return stored
}

function storedCampaign(
  decision: Decision,
  arm: string,
  applied: boolean,
): NonNullable<StoredEvent['campaign']> {
  const campaign: NonNullable<StoredEvent['campaign']> = {
    campaignId: decision.campaignId,
    arm,
    revision: decision.revision,
    applied,
  }
  if (decision.label !== undefined) campaign.label = decision.label
  if (decision.reason !== undefined) campaign.reason = decision.reason
  if (decision.renderError !== undefined) campaign.renderError = decision.renderError
  return campaign
}

function liveTarget(reduction: Reduction, decision: Decision): LiveCampaign | null {
  if (decision.preview) return null
  const campaign = reduction.liveById.get(decision.campaignId)
  if (campaign === undefined || campaign.live.experimentRevision !== decision.revision) return null
  return isArmOf(campaign, decision.arm) ? campaign : null
}

function draftFor(reduction: Reduction, event: PreparedEvent, moment: Moment): Profile {
  if (reduction.draft !== null) return reduction.draft
  const draft = emptyProfile(reduction.ctx.profileId, moment.occurredAt)
  reduction.draft = draft
  reduction.deltas.daily(moment.day, 'activeProfiles')
  if (draft.kind === 'anonymous' || event.source === 'server')
    reduction.deltas.daily(moment.day, 'newProfiles')
  return draft
}

function applyExposure(
  reduction: Reduction,
  event: PreparedEvent,
  decision: Decision,
  moment: Moment,
): string | null {
  const exposure = recordExposure(draftFor(reduction, event, moment).campaigns, decision, moment)
  if (exposure === null) return null
  const { state } = exposure
  const target = {
    campaignId: decision.campaignId,
    revision: decision.revision,
    arm: state.arm,
    day: moment.day,
  }
  reduction.deltas.campaign(target, 'exposures')
  if (event.type === 'campaign_impression') reduction.deltas.campaign(target, 'impressions')
  if (exposure.first) reduction.deltas.campaign(target, 'exposedProfiles')
  if (event.type === 'campaign_impression' || state.arm === HOLDOUT_ARM) advanceCadence(state, moment)
  return state.arm
}

function applyReaction(
  reduction: Reduction,
  event: PreparedEvent,
  decision: Decision,
  moment: Moment,
): string | null {
  const state = reduction.draft === null ? undefined : stateOf(reduction.draft.campaigns, decision.campaignId)
  if (state?.revision !== decision.revision) return null
  const target = {
    campaignId: decision.campaignId,
    revision: decision.revision,
    arm: state.arm,
    day: moment.day,
  }
  if (event.type === 'campaign_click') {
    state.clicks += 1
    reduction.deltas.campaign(target, 'clicks')
    if (!state.clicked) reduction.deltas.campaign(target, 'clickedProfiles')
    state.clicked = true
  } else if (decision.reason === 'user') {
    state.dismissals += 1
    reduction.deltas.campaign(target, 'dismissals')
  }
  return state.arm
}

function applyDecision(
  reduction: Reduction,
  event: PreparedEvent,
  decision: Decision,
  moment: Moment,
): string | null {
  if (liveTarget(reduction, decision) === null) return null
  if (event.type === 'campaign_impression' || event.type === 'campaign_exposure') {
    return applyExposure(reduction, event, decision, moment)
  }
  return applyReaction(reduction, event, decision, moment)
}

function touch(
  reduction: Reduction,
  draft: Profile,
  created: boolean,
  event: PreparedEvent,
  moment: Moment,
): void {
  const { deltas } = reduction
  const last = parseTimestamp(draft.lastSeenAt)
  const first = parseTimestamp(draft.firstSeenAt)
  if (last === null || first === null) throw new TypeError('the profile has an unreadable timestamp')
  if (!created && moment.day > dayKey(last, reduction.ctx.timezone))
    deltas.daily(moment.day, 'activeProfiles')
  if (event.type === 'session_start') {
    if (!created && moment.occurred >= last) draft.previousSeenAt = draft.lastSeenAt
    draft.sessionCount += 1
    deltas.daily(moment.day, 'sessions')
  }
  if (moment.occurred > last) draft.lastSeenAt = moment.occurredAt
  if (moment.occurred < first) draft.firstSeenAt = moment.occurredAt
  const platform = platformSchema.safeParse(event.platform)
  if (platform.success && !draft.platforms.includes(platform.data)) draft.platforms.push(platform.data)
}

function applyProperties(draft: Profile, event: PreparedEvent): string[] {
  const input = event.profile
  if (input === undefined) return []
  const fromServer = event.source === 'server'
  const skipped = new Set<string>()
  let count = Object.keys(draft.properties).length
  for (const key of Object.keys(input)) {
    const value = input[key]
    if (value === undefined || isForbiddenKey(key)) continue
    if (!fromServer && draft.serverKeys.includes(key)) {
      skipped.add(WARNING_SERVER_OWNED)
      continue
    }
    const known = Object.hasOwn(draft.properties, key)
    if (!known && count >= MAX_PROFILE_PROPERTIES) {
      skipped.add(WARNING_PROPERTY_LIMIT)
      continue
    }
    draft.properties[key] = cloneValue(value)
    if (!known) count += 1
    if (fromServer && !draft.serverKeys.includes(key)) draft.serverKeys.push(key)
  }
  return [...skipped]
}

function attribute(reduction: Reduction, draft: Profile, key: string, moment: Moment): void {
  for (const campaign of reduction.goals.get(key) ?? []) {
    const state = stateOf(draft.campaigns, campaign.campaignId)
    if (state === undefined || !converts(campaign, state, moment)) continue
    state.convertedAt = moment.occurredAt
    state.converted = true
    reduction.deltas.campaign(
      { campaignId: campaign.campaignId, revision: state.revision, arm: state.arm, day: moment.day },
      'conversions',
    )
  }
}

function applyPushOpen(reduction: Reduction, event: PreparedEvent, moment: Moment): StoredEvent['push'] {
  const pushOpen = event.pushOpen
  if (pushOpen === undefined) return undefined
  const platform = event.platform
  if (platform !== 'ios' && platform !== 'android') throw new TypeError('a push open comes from an app')
  const applied = recordPushOpen(draftFor(reduction, event, moment), pushOpen.campaignId, moment.occurredAt)
  if (applied) {
    reduction.deltas.pushOpen({ pushCampaignId: pushOpen.campaignId, day: moment.day, platform })
  }
  return { campaignId: pushOpen.campaignId, applied }
}

function applyEvent(reduction: Reduction, event: PreparedEvent): void {
  const moment = momentOf(event, reduction.ctx.timezone)
  const decision = event.decision
  if (CAMPAIGN_TYPES.includes(event.type) !== (decision !== undefined)) {
    throw new TypeError('a campaign event, and only a campaign event, carries a decision')
  }
  if ((event.type === 'push_open') !== (event.pushOpen !== undefined)) {
    throw new TypeError('a push_open event, and only a push_open event, carries pushOpen')
  }
  if (event.pushOpen !== undefined && reduction.draft !== null) {
    const opens = reduction.draft.pushOpens
    if (opens !== undefined && Object.hasOwn(opens, event.pushOpen.campaignId)) {
      const push = { campaignId: event.pushOpen.campaignId, applied: false }
      reduction.stored.push(storedEvent(event, reduction.ctx.profileId, undefined, push))
      return
    }
  }
  const created = reduction.draft === null
  let campaign: StoredEvent['campaign']
  if (decision !== undefined) {
    const arm = applyDecision(reduction, event, decision, moment)
    campaign = storedCampaign(decision, arm ?? decision.arm, arm !== null)
    if (arm === null) {
      reduction.stored.push(storedEvent(event, reduction.ctx.profileId, campaign))
      return
    }
  }
  const push = applyPushOpen(reduction, event, moment)
  const draft = draftFor(reduction, event, moment)
  touch(reduction, draft, created, event, moment)
  for (const reason of applyProperties(draft, event)) reduction.warnings.push({ id: event.id, reason })
  const key = eventKey(event)
  if (!Object.hasOwn(draft.counters, key)) reduction.addedCounters.push(key)
  countEvent(draft.counters, key, moment.day)
  reduction.deltas.daily(moment.day, dailyField(event, reduction.ctx.registeredEventNames))
  attribute(reduction, draft, key, moment)
  reduction.stored.push(storedEvent(event, reduction.ctx.profileId, campaign, push))
}

function requireContext(profile: Profile | null, ctx: ApplyContext): void {
  kindOfProfileId(ctx.profileId)
  if (profile !== null && profile.id !== ctx.profileId) {
    throw new TypeError('ctx.profileId must name the profile the events are applied to')
  }
  if (!Number.isFinite(ctx.now)) throw new TypeError('ctx.now must be epoch milliseconds')
}

// An event that was valid but not applied enters the ring too: what an event id did is decided once.
function finish(draft: Profile, reduction: Reduction): void {
  const { ctx } = reduction
  pruneCounters(draft.counters, windowStart(dayKey(ctx.now, ctx.timezone)))
  boundCounters(draft.counters, () => liveEventKeys(ctx.live), reduction.addedCounters)
  boundStates(draft.campaigns)
  draft.recentEventIds = [...draft.recentEventIds, ...reduction.processed].slice(-MAX_RECENT_EVENT_IDS)
}

export function applyEvents(
  profile: Profile | null,
  events: readonly PreparedEvent[],
  ctx: ApplyContext,
): ApplyResult {
  requireContext(profile, ctx)
  const reduction: Reduction = {
    ctx,
    draft: profile === null ? null : cloneProfile(profile),
    seen: new Set(profile?.recentEventIds ?? []),
    processed: [],
    ...indexLive(ctx.live),
    addedCounters: [],
    deltas: createDeltaCollector(),
    stored: [],
    warnings: [],
  }
  for (const event of events) {
    if (reduction.seen.has(event.ringKey)) continue
    reduction.seen.add(event.ringKey)
    reduction.processed.push(event.ringKey)
    applyEvent(reduction, event)
  }
  const { stored, warnings } = reduction
  if (reduction.draft === null) {
    return { profile: emptyProfile(ctx.profileId, formatTimestamp(ctx.now)), stored, deltas: [], warnings }
  }
  if (profile !== null && reduction.processed.length === 0) return { profile, stored, deltas: [], warnings }
  finish(reduction.draft, reduction)
  return { profile: reduction.draft, stored, deltas: reduction.deltas.list(), warnings }
}
