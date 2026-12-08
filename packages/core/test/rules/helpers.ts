import type {
  CampaignState,
  EventCounter,
  Profile,
  ProfileValue,
  RuleGroup,
  Targeting,
} from '../../src/model/index.js'

export const VISITOR_ID = '0b0e7a5c-3f0d-4d67-9a52-6a1f6d1c2b11'
export const PROFILE_ID = `v:${VISITOR_ID}`
export const TOKYO = 'Asia/Tokyo'

export function at(text: string): number {
  const epochMs = Date.parse(text)
  if (!Number.isFinite(epochMs)) throw new Error('invalid test timestamp')
  return epochMs
}

export function safeMap<V>(entries: Record<string, V>): Record<string, V> {
  return Object.assign(Object.create(null) as Record<string, V>, entries)
}

export interface ProfileOverrides {
  kind?: Profile['kind']
  properties?: Record<string, ProfileValue>
  firstSeenAt?: string
  lastSeenAt?: string
  previousSeenAt?: string
  sessionCount?: number
  platforms?: Profile['platforms']
  counters?: Record<string, EventCounter>
  campaigns?: Record<string, CampaignState>
}

export function makeProfile(overrides: ProfileOverrides = {}): Profile {
  const kind = overrides.kind ?? 'anonymous'
  const profile: Profile = {
    id: kind === 'anonymous' ? PROFILE_ID : `u:k1.${'A'.repeat(43)}`,
    kind,
    properties: safeMap(overrides.properties ?? {}),
    serverKeys: [],
    firstSeenAt: overrides.firstSeenAt ?? '2026-01-01T00:00:00.000Z',
    lastSeenAt: overrides.lastSeenAt ?? '2026-03-10T00:00:00.000Z',
    sessionCount: overrides.sessionCount ?? 1,
    platforms: overrides.platforms ?? ['web'],
    counters: safeMap(overrides.counters ?? {}),
    campaigns: safeMap(overrides.campaigns ?? {}),
    recentEventIds: [],
    mergedVisitors: [],
  }
  if (overrides.previousSeenAt !== undefined) profile.previousSeenAt = overrides.previousSeenAt
  return profile
}

export function counter(days: Record<string, number>, total?: number): EventCounter {
  const keys = Object.keys(days).sort()
  const sum = Object.values(days).reduce((all, count) => all + count, 0)
  return { total: total ?? sum, days: safeMap(days), lastDay: keys.at(-1) ?? '20260101' }
}

export function group(op: 'and' | 'or', children: RuleGroup['children'], not?: boolean): RuleGroup {
  return not === undefined ? { kind: 'group', op, children } : { kind: 'group', op, not, children }
}

export function makeTargeting(overrides: Partial<Targeting> = {}): Targeting {
  return {
    platforms: ['web', 'ios', 'android'],
    audience: 'all',
    segments: { include: [], includeMode: 'any', exclude: [] },
    pages: { include: [], exclude: [] },
    screens: { include: [], exclude: [] },
    ...overrides,
  }
}
