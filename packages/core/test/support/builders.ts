import { createHash } from 'node:crypto'
import type {
  CampaignState,
  Definition,
  EventCounter,
  LiveCampaign,
  PreparedEvent,
  Profile,
  ProfileValue,
  Variant,
} from '../../src/index.js'

export const VISITOR_ID = '3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60'
export const OTHER_VISITOR_ID = '9c1d7e10-2b3a-4c5d-8e6f-0a1b2c3d4e5f'
export const SESSION_ID = '5b2f0c9a-1d3e-4f5a-8b6c-7d8e9f0a1b2c'
export const OTHER_SESSION_ID = '6c3a1d0b-2e4f-4a6b-9c7d-8e9f0a1b2c3d'
export const USER_KEY = `k1.${'A'.repeat(43)}`
export const USER_PROFILE_ID = `u:${USER_KEY}`
export const VISITOR_PROFILE_ID = `v:${VISITOR_ID}`
export const TIMEZONE = 'Asia/Tokyo'
export const NOW = Date.parse('2026-12-01T03:00:00.000Z')
export const MINUTE = 60_000
export const HOUR = 3_600_000
export const DAY = 86_400_000

export function iso(epochMs: number): string {
  return new Date(epochMs).toISOString()
}

export function safeMap<V>(entries: Record<string, V> = {}): Record<string, V> {
  return Object.assign(Object.create(null) as Record<string, V>, entries)
}

function padded(index: number, width: number): string {
  return String(index).padStart(width, '0')
}

export function eventId(index: number): string {
  return `e0000000-0000-4000-8000-${padded(index, 12)}`
}

export function campaignId(index: number): string {
  return `cmp_01jd${padded(index, 22)}`
}

export function variantId(index: number): string {
  return `var_01jd${padded(index, 22)}`
}

export function segmentId(index: number): string {
  return `seg_01jd${padded(index, 22)}`
}

export function ringKeyOf(id: string): string {
  return createHash('sha256').update(id, 'utf8').digest('base64url').slice(0, 12)
}

export interface ProfileOverrides {
  id?: string
  properties?: Record<string, ProfileValue>
  serverKeys?: string[]
  firstSeenAt?: string
  lastSeenAt?: string
  previousSeenAt?: string
  sessionCount?: number
  platforms?: Profile['platforms']
  counters?: Record<string, EventCounter>
  campaigns?: Record<string, CampaignState>
  recentEventIds?: string[]
  mergedVisitors?: string[]
}

export function makeProfile(overrides: ProfileOverrides = {}): Profile {
  const id = overrides.id ?? VISITOR_PROFILE_ID
  const profile: Profile = {
    id,
    kind: id.startsWith('u:') ? 'identified' : 'anonymous',
    properties: safeMap(overrides.properties),
    serverKeys: overrides.serverKeys ?? [],
    firstSeenAt: overrides.firstSeenAt ?? iso(NOW - 10 * DAY),
    lastSeenAt: overrides.lastSeenAt ?? iso(NOW - 2 * DAY),
    sessionCount: overrides.sessionCount ?? 1,
    platforms: overrides.platforms ?? ['web'],
    counters: safeMap(overrides.counters),
    campaigns: safeMap(overrides.campaigns),
    recentEventIds: overrides.recentEventIds ?? [],
    mergedVisitors: overrides.mergedVisitors ?? [],
  }
  if (overrides.previousSeenAt !== undefined) profile.previousSeenAt = overrides.previousSeenAt
  return profile
}

export function makeCounter(days: Record<string, number>, total?: number): EventCounter {
  const keys = Object.keys(days).sort()
  const sum = Object.values(days).reduce((all, count) => all + count, 0)
  return { total: total ?? sum, days: safeMap(days), lastDay: keys.at(-1) ?? '20260101' }
}

export function makeState(overrides: Partial<CampaignState> = {}): CampaignState {
  return {
    impressions: 1,
    clicks: 0,
    dismissals: 0,
    converted: false,
    lastCadenceAt: iso(NOW - HOUR),
    sessionId: SESSION_ID,
    sessionImpressions: 1,
    dayKey: '20261201',
    dayImpressions: 1,
    revision: 1,
    arm: variantId(1),
    exposedAt: iso(NOW - HOUR),
    lastExposureAt: iso(NOW - HOUR),
    lastExposureSessionId: SESSION_ID,
    lastTokenIat: NOW - HOUR - MINUTE,
    clicked: false,
    ...overrides,
  }
}

export type PreparedOverrides = Partial<PreparedEvent> & { at?: number }

let sequence = 0

export function nextEventId(): string {
  sequence += 1
  return eventId(sequence)
}

export function prepared(overrides: PreparedOverrides = {}): PreparedEvent {
  const { at, ...fields } = overrides
  const id = fields.id ?? nextEventId()
  const occurredAt = fields.occurredAt ?? iso(at ?? NOW)
  const event: PreparedEvent = {
    id,
    type: 'page_view',
    timestamp: occurredAt,
    occurredAt,
    receivedAt: iso(NOW),
    visitorId: VISITOR_ID,
    sessionId: SESSION_ID,
    platform: 'web',
    source: 'client',
    ringKey: ringKeyOf(id),
    subject: { visitorId: VISITOR_ID },
    ...fields,
  }
  if (event.type === 'page_view' && event.page === undefined) {
    event.page = { url: 'https://shop.example.com/', path: '/' }
  }
  return event
}

export function customEvent(name: string, overrides: PreparedOverrides = {}): PreparedEvent {
  return prepared({ type: 'custom', name, ...overrides })
}

export function serverEvent(overrides: PreparedOverrides = {}): PreparedEvent {
  const event = prepared({
    type: 'custom',
    name: 'order_completed',
    platform: 'server',
    source: 'server',
    ...overrides,
  })
  if (overrides.sessionId === undefined) delete event.sessionId
  return event
}

export type CampaignEventType =
  'campaign_impression' | 'campaign_exposure' | 'campaign_click' | 'campaign_dismiss'

export function campaignEvent(
  type: CampaignEventType,
  decision: Partial<NonNullable<PreparedEvent['decision']>> = {},
  overrides: PreparedOverrides = {},
): PreparedEvent {
  const at = overrides.at ?? NOW
  return prepared({
    type,
    at,
    decision: {
      campaignId: campaignId(1),
      arm: variantId(1),
      revision: 1,
      issuedAt: at - MINUTE,
      preview: false,
      ...(type === 'campaign_dismiss' ? { reason: 'user' as const } : {}),
      ...decision,
    },
    ...overrides,
  })
}

export function makeVariant(index: number, overrides: Partial<Variant> = {}): Variant {
  return {
    id: variantId(index),
    name: `Variant ${index}`,
    allocation: 4000,
    enabled: true,
    content: {
      html: '<p>Welcome back</p>',
      css: 'p{color:#123456}',
      layout: { position: 'bottom-right', backdrop: false, dismissOnBackdrop: false, closeButton: true },
    },
    ...overrides,
  }
}

export function makeDefinition(overrides: Partial<Definition> = {}): Definition {
  return {
    priority: 500,
    coexistence: 'exclusive',
    targeting: {
      platforms: ['web'],
      audience: 'all',
      segments: { include: [], includeMode: 'any', exclude: [] },
      pages: { include: [], exclude: [] },
      screens: { include: [], exclude: [] },
    },
    schedule: {},
    trigger: { type: 'immediate' },
    frequency: { stopAfterConversion: true },
    variants: [makeVariant(1), makeVariant(2)],
    ...overrides,
  }
}

export interface LiveOverrides {
  campaignId?: string
  status?: LiveCampaign['status']
  revision?: number
  definition?: Partial<Definition>
  segments?: LiveCampaign['segments']
  requiredVariables?: string[]
}

export function liveCampaign(overrides: LiveOverrides = {}): LiveCampaign {
  return {
    campaignId: overrides.campaignId ?? campaignId(1),
    name: 'Spring welcome',
    status: overrides.status ?? 'published',
    live: {
      definitionHash: '1'.repeat(64),
      experimentRevision: overrides.revision ?? 1,
      publishedAt: iso(NOW - 5 * DAY),
      publishedBy: 'opr_01jd000000000000000000000a',
    },
    definition: makeDefinition(overrides.definition),
    segments: overrides.segments ?? safeMap(),
    requiredVariables: overrides.requiredVariables ?? [],
  }
}
