import {
  buildCampaignReport,
  campaignReportSchema,
  profileLookupResponseSchema,
  segmentSchema,
  storedEventSchema,
  type ArmCounters,
  type CampaignReport,
  type ProfileLookupResponse,
  type RevisionInfo,
  type Segment,
  type StoredEvent,
} from '@ayumi-cx/core'
import { TEST_OPERATOR_ID } from '../support/index.js'

export const CAMPAIGN_ID = 'cmp_01j9k2m3n4p5q6r7s8t9v0w1c1'
export const OTHER_CAMPAIGN_ID = 'cmp_01j9k2m3n4p5q6r7s8t9v0w1c2'
export const VARIANT_A = 'var_01j9k2m3n4p5q6r7s8t9v0w1a1'
export const VARIANT_B = 'var_01j9k2m3n4p5q6r7s8t9v0w1b1'
export const HASHED = { hashed: `k1.${'A'.repeat(43)}` }
export const VISITOR_ID = '3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60'
export const HANDLE = 'handle-opaque-0123456789abcdef'

export function segmentId(index: number): string {
  return `seg_01j9k2m3n4p5q6r7s8t9v0w1${String(index).padStart(2, '0')}`
}

export function makeSegment(index: number, overrides: Partial<Segment> = {}): Segment {
  return segmentSchema.parse({
    id: segmentId(index),
    name: `Returning ${String(index)}`,
    description: 'Came back within a week',
    rule: { kind: 'group', op: 'and', children: [{ kind: 'last_seen', operator: 'within_days', value: 7 }] },
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-02T00:00:00.000Z',
    createdBy: TEST_OPERATOR_ID,
    updatedBy: TEST_OPERATOR_ID,
    version: 3,
    ...overrides,
  })
}

export const REVISIONS: RevisionInfo[] = [
  {
    revision: 1,
    startedAt: '2026-10-01T00:00:00.000Z',
    endedAt: '2026-11-01T00:00:00.000Z',
    arms: [{ id: VARIANT_A, name: 'Banner A', allocation: 9000, enabled: true }],
    holdout: 1000,
  },
  {
    revision: 2,
    startedAt: '2026-11-01T00:00:00.000Z',
    arms: [
      { id: VARIANT_A, name: 'Banner A', allocation: 4500, enabled: true },
      { id: VARIANT_B, name: 'Banner B', allocation: 4500, enabled: true },
    ],
    holdout: 1000,
    goal: { event: { type: 'custom', name: 'purchase' }, window: '7d' },
  },
]

function counters(values: Partial<ArmCounters>): Partial<ArmCounters> {
  return values
}

export function makeReport(
  options: { revision?: number; empty?: boolean; from?: string; to?: string } = {},
): CampaignReport {
  const totals = options.empty
    ? []
    : [
        {
          arm: VARIANT_A,
          counters: counters({ exposedProfiles: 1000, clickedProfiles: 120, conversions: 80 }),
        },
        {
          arm: VARIANT_B,
          counters: counters({ exposedProfiles: 1000, clickedProfiles: 150, conversions: 110 }),
        },
        { arm: 'holdout', counters: counters({ exposedProfiles: 200, conversions: 10 }) },
      ]
  const report = buildCampaignReport({
    campaignId: CAMPAIGN_ID,
    name: 'Winter welcome',
    revisions: REVISIONS,
    ...(options.revision ? { revision: options.revision } : {}),
    totals,
    daily: options.empty
      ? []
      : [
          { day: '20261202', arm: VARIANT_A, counters: counters({ conversions: 5, exposedProfiles: 40 }) },
          { day: '20261203', arm: VARIANT_B, counters: counters({ conversions: 9, exposedProfiles: 50 }) },
        ],
    from: options.from ?? '20261202',
    to: options.to ?? '20261203',
  })
  if (!report) throw new Error('fixture revision missing')
  return campaignReportSchema.parse(JSON.parse(JSON.stringify(report)))
}

export function storedEvent(index: number, overrides: Partial<StoredEvent> = {}): StoredEvent {
  return storedEventSchema.parse({
    id: `0b9c8d7e-6f5a-4b3c-8d2e-1f0a9b8c7d${String(index).padStart(2, '0')}`,
    type: 'page_view',
    timestamp: '2026-12-03T10:00:00.000Z',
    occurredAt: '2026-12-03T10:00:00.000Z',
    receivedAt: '2026-12-03T10:00:01.000Z',
    profileId: `v:${VISITOR_ID}`,
    visitorId: VISITOR_ID,
    platform: 'web',
    source: 'client',
    page: { url: 'https://shop.example.com/products', path: '/products', title: 'Products' },
    ...overrides,
  })
}

export function makeLookup(overrides: Partial<ProfileLookupResponse> = {}): ProfileLookupResponse {
  return profileLookupResponseSchema.parse({
    handle: HANDLE,
    profile: {
      id: `v:${VISITOR_ID}`,
      kind: 'anonymous',
      properties: { plan: 'trial', email: HASHED, visits: 4 },
      serverKeys: ['plan'],
      firstSeenAt: '2026-11-01T09:00:00.000Z',
      lastSeenAt: '2026-12-03T10:00:00.000Z',
      sessionCount: 4,
      platforms: ['web'],
      counters: {
        page_view: { total: 12, days: { '20261203': 3 }, lastDay: '20261203' },
        'custom:purchase': { total: 1, days: { '20261202': 1 }, lastDay: '20261202' },
      },
      campaigns: {},
      recentEventIds: [],
      mergedVisitors: [],
    },
    linked: false,
    devices: [],
    moreDevices: false,
    segments: [
      { id: segmentId(1), name: 'Returning 1', matches: true },
      { id: segmentId(2), name: 'Big spenders', matches: false },
    ],
    campaigns: [
      {
        campaignId: CAMPAIGN_ID,
        name: 'Winter welcome',
        state: {
          impressions: 2,
          clicks: 1,
          dismissals: 0,
          converted: false,
          sessionImpressions: 1,
          dayImpressions: 1,
          revision: 2,
          arm: VARIANT_A,
          exposedAt: '2026-12-02T10:00:00.000Z',
          lastExposureAt: '2026-12-03T10:00:00.000Z',
          lastTokenIat: 1764756000,
          clicked: true,
        },
      },
    ],
    ...overrides,
  })
}
