import {
  type CampaignState,
  type EventCounter,
  type Profile,
  type ProfileKind,
  type ProfileValue,
  createSafeMap,
  isForbiddenKey,
  profileIdSchema,
} from '../model/index.js'
import { clonePushOpens } from './push-opens.js'

export function kindOfProfileId(profileId: string): ProfileKind {
  if (!profileIdSchema.safeParse(profileId).success) throw new TypeError('profileId is not a profile id')
  return profileId.startsWith('u:') ? 'identified' : 'anonymous'
}

export function removeKey(map: Record<string, unknown>, key: string): void {
  Reflect.deleteProperty(map, key)
}

export function cloneValue(value: ProfileValue): ProfileValue {
  return typeof value === 'object' ? { hashed: value.hashed } : value
}

function cloneMap<V>(source: Readonly<Record<string, V>>, clone: (value: V) => V): Record<string, V> {
  const copy = createSafeMap<V>()
  for (const key of Object.keys(source)) {
    const value = source[key]
    if (value !== undefined && !isForbiddenKey(key)) copy[key] = clone(value)
  }
  return copy
}

export function cloneCounter(counter: EventCounter): EventCounter {
  return { total: counter.total, days: cloneMap(counter.days, (count) => count), lastDay: counter.lastDay }
}

export function cloneState(state: CampaignState): CampaignState {
  return { ...state }
}

export function cloneProperties(properties: Profile['properties']): Profile['properties'] {
  return cloneMap(properties, cloneValue)
}

export function cloneProfile(profile: Profile): Profile {
  const copy: Profile = {
    id: profile.id,
    kind: profile.kind,
    properties: cloneProperties(profile.properties),
    serverKeys: [...profile.serverKeys],
    firstSeenAt: profile.firstSeenAt,
    lastSeenAt: profile.lastSeenAt,
    sessionCount: profile.sessionCount,
    platforms: [...profile.platforms],
    counters: cloneMap(profile.counters, cloneCounter),
    campaigns: cloneMap(profile.campaigns, cloneState),
    recentEventIds: [...profile.recentEventIds],
    mergedVisitors: [...profile.mergedVisitors],
  }
  if (profile.previousSeenAt !== undefined) copy.previousSeenAt = profile.previousSeenAt
  if (profile.pushOpens !== undefined) copy.pushOpens = clonePushOpens(profile.pushOpens)
  return copy
}

export function emptyProfile(profileId: string, seenAt: string): Profile {
  return {
    id: profileId,
    kind: kindOfProfileId(profileId),
    properties: createSafeMap(),
    serverKeys: [],
    firstSeenAt: seenAt,
    lastSeenAt: seenAt,
    sessionCount: 0,
    platforms: [],
    counters: createSafeMap(),
    campaigns: createSafeMap(),
    recentEventIds: [],
    mergedVisitors: [],
  }
}
