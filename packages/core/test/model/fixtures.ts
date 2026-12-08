import {
  CAMPAIGN_ID,
  CLIENT_SESSION_ID,
  EVENT_ID,
  HASH,
  LATER,
  OPERATOR_ID,
  OTHER_OPERATOR_ID,
  OTHER_VARIANT_ID,
  SEGMENT_ID,
  TIME,
  USER_KEY,
  VARIANT_ID,
  VISITOR_ID,
} from './helpers.js'

export function validContent(): Record<string, unknown> {
  return {
    html: '<p>Welcome back</p>',
    css: 'p { color: #222 }',
    layout: { position: 'center', backdrop: true, dismissOnBackdrop: true, closeButton: true },
    label: 'Welcome message',
  }
}

export function validVariant(id: string = VARIANT_ID): Record<string, unknown> {
  return { id, name: 'Variant A', allocation: 4500, enabled: true, content: validContent() }
}

export function validRule(): Record<string, unknown> {
  return {
    kind: 'group',
    op: 'and',
    not: false,
    children: [
      { kind: 'profile', key: 'plan', operator: 'eq', value: 'pro' },
      { kind: 'profile', key: 'tier', operator: 'in', value: ['gold', 'silver', 3, true] },
      {
        kind: 'profile',
        key: 'email',
        operator: 'eq',
        value: { hashed: 'k1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
      },
      { kind: 'profile', key: 'coupon', operator: 'not_exists' },
      {
        kind: 'event_count',
        event: { type: 'custom', name: 'purchase' },
        operator: 'gte',
        value: 2,
        withinDays: 30,
      },
      { kind: 'last_event', event: { type: 'page_view' }, operator: 'within_days', value: 7 },
      { kind: 'first_seen', operator: 'not_within_days', value: 30 },
      { kind: 'last_seen', operator: 'within_days', value: 3650 },
      { kind: 'session_count', operator: 'gt', value: 1 },
      { kind: 'identity', value: 'identified' },
      { kind: 'platform', value: ['web', 'ios'] },
      { kind: 'group', op: 'or', children: [{ kind: 'identity', value: 'anonymous' }] },
    ],
  }
}

export function minimalRule(): Record<string, unknown> {
  return { kind: 'group', op: 'and', children: [] }
}

export function validTargeting(): Record<string, unknown> {
  return {
    platforms: ['web', 'ios'],
    audience: 'all',
    deviceTypes: ['mobile', 'desktop'],
    segments: { include: [SEGMENT_ID], includeMode: 'any', exclude: [] },
    rule: validRule(),
    pages: {
      include: [{ field: 'path', operator: 'glob', value: '/products/*' }],
      exclude: [{ field: 'url', operator: 'contains', value: 'checkout' }],
    },
    screens: { include: [{ field: 'screen', operator: 'equals', value: 'Home' }], exclude: [] },
  }
}

export function minimalTargeting(): Record<string, unknown> {
  return {
    platforms: ['web'],
    audience: 'all',
    segments: { include: [], includeMode: 'any', exclude: [] },
    pages: { include: [], exclude: [] },
    screens: { include: [], exclude: [] },
  }
}

export function validDefinition(): Record<string, unknown> {
  return {
    priority: 700,
    coexistence: 'parallel',
    targeting: validTargeting(),
    schedule: {
      startAt: TIME,
      endAt: LATER,
      weekly: { timezone: 'Asia/Tokyo', windows: [{ days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' }] },
    },
    trigger: {
      type: 'event',
      name: 'cart_opened',
      conditions: [{ property: 'items', operator: 'gte', value: 2 }],
    },
    frequency: {
      maxImpressionsTotal: 10,
      maxImpressionsPerDay: 2,
      maxImpressionsPerSession: 1,
      minIntervalSeconds: 3600,
      stopAfterClicks: 1,
      stopAfterDismissals: 3,
      stopAfterConversion: false,
    },
    goal: { event: { type: 'custom', name: 'purchase' }, window: '7d' },
    variants: [validVariant(VARIANT_ID), { ...validVariant(OTHER_VARIANT_ID), name: 'Variant B' }],
  }
}

export function minimalDefinition(): Record<string, unknown> {
  return {
    targeting: minimalTargeting(),
    schedule: {},
    trigger: { type: 'immediate' },
    frequency: {},
    variants: [validVariant()],
  }
}

export function validLiveInfo(): Record<string, unknown> {
  return {
    definitionHash: HASH,
    experimentRevision: 2,
    publishedAt: TIME,
    publishedBy: OPERATOR_ID,
    approvedBy: OTHER_OPERATOR_ID,
    solo: true,
  }
}

export function validRevisionInfo(): Record<string, unknown> {
  return {
    revision: 1,
    startedAt: TIME,
    endedAt: LATER,
    arms: [{ id: VARIANT_ID, name: 'Variant A', allocation: 4500, enabled: true }],
    holdout: 5500,
    goal: { event: { type: 'page_view' }, window: 'session' },
  }
}

export function validCampaign(): Record<string, unknown> {
  return {
    id: CAMPAIGN_ID,
    name: 'Spring welcome',
    description: 'Greets returning visitors',
    status: 'in_review',
    definition: validDefinition(),
    definitionHash: HASH,
    live: validLiveInfo(),
    revisions: [validRevisionInfo()],
    editors: [OPERATOR_ID],
    review: { submittedBy: OPERATOR_ID, submittedAt: TIME, definitionHash: HASH, fromStatus: 'paused' },
    lastRejection: { by: OTHER_OPERATOR_ID, at: TIME, note: 'Please shorten the headline' },
    sanitizer: { policyVersion: 1, configHash: HASH },
    warnings: [{ code: 'segment_changed', detail: SEGMENT_ID }],
    createdAt: TIME,
    updatedAt: LATER,
    createdBy: OPERATOR_ID,
    updatedBy: OTHER_OPERATOR_ID,
    version: 4,
  }
}

export function minimalCampaign(): Record<string, unknown> {
  return {
    id: CAMPAIGN_ID,
    name: 'A',
    status: 'draft',
    definition: minimalDefinition(),
    definitionHash: HASH,
    revisions: [],
    editors: [],
    sanitizer: { policyVersion: 1, configHash: HASH },
    warnings: [],
    createdAt: TIME,
    updatedAt: TIME,
    createdBy: OPERATOR_ID,
    updatedBy: OPERATOR_ID,
    version: 1,
  }
}

export function validCampaignState(): Record<string, unknown> {
  return {
    impressions: 3,
    clicks: 1,
    dismissals: 1,
    converted: true,
    lastCadenceAt: TIME,
    sessionId: CLIENT_SESSION_ID,
    sessionImpressions: 1,
    dayKey: '20261201',
    dayImpressions: 2,
    revision: 2,
    arm: VARIANT_ID,
    exposedAt: TIME,
    lastExposureAt: LATER,
    lastExposureSessionId: CLIENT_SESSION_ID,
    lastTokenIat: 1_796_117_400_000,
    clicked: true,
    convertedAt: LATER,
  }
}

export function minimalCampaignState(): Record<string, unknown> {
  return {
    impressions: 0,
    clicks: 0,
    dismissals: 0,
    converted: false,
    sessionImpressions: 0,
    dayImpressions: 0,
    revision: 1,
    arm: 'holdout',
    exposedAt: TIME,
    lastExposureAt: TIME,
    lastTokenIat: 0,
    clicked: false,
  }
}

export function validProfile(): Record<string, unknown> {
  return {
    id: `u:${USER_KEY}`,
    kind: 'identified',
    properties: {
      plan: 'pro',
      visits: 12,
      newsletter: true,
      email: { hashed: 'k1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
    },
    serverKeys: ['plan'],
    firstSeenAt: TIME,
    lastSeenAt: LATER,
    previousSeenAt: TIME,
    sessionCount: 4,
    platforms: ['web', 'ios'],
    counters: {
      page_view: { total: 20, days: { '20261201': 12, '20261202': 8 }, lastDay: '20261202' },
      'custom:purchase': { total: 1, days: { '20261201': 1 }, lastDay: '20261201' },
    },
    campaigns: { [CAMPAIGN_ID]: validCampaignState() },
    recentEventIds: ['AbCdEfGhIj_-'],
    mergedVisitors: [VISITOR_ID],
  }
}

export function minimalProfile(): Record<string, unknown> {
  return {
    id: `v:${VISITOR_ID}`,
    kind: 'anonymous',
    properties: {},
    serverKeys: [],
    firstSeenAt: TIME,
    lastSeenAt: TIME,
    sessionCount: 0,
    platforms: [],
    counters: {},
    campaigns: {},
    recentEventIds: [],
    mergedVisitors: [],
  }
}

export function validStoredEvent(): Record<string, unknown> {
  return {
    id: EVENT_ID,
    type: 'custom',
    name: 'purchase',
    timestamp: TIME,
    occurredAt: TIME,
    receivedAt: LATER,
    profileId: `v:${VISITOR_ID}`,
    visitorId: VISITOR_ID,
    sessionId: CLIENT_SESSION_ID,
    platform: 'web',
    source: 'client',
    page: {
      url: 'https://example.com/pricing',
      path: '/pricing',
      title: 'Plans',
      referrer: 'https://example.org/',
    },
    screen: { name: 'Home' },
    dwellMs: 1200,
    maxScrollPercent: 80,
    properties: { items: 2 },
    profile: { plan: 'pro', email: { hashed: 'k1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } },
    campaign: {
      campaignId: CAMPAIGN_ID,
      arm: VARIANT_ID,
      revision: 2,
      label: 'primary',
      reason: 'user',
      renderError: 'timeout',
      applied: true,
    },
    device: {
      locale: 'ja-JP',
      timezone: 'Asia/Tokyo',
      deviceType: 'mobile',
      appVersion: '3.2.1',
      osVersion: '27.2',
    },
    preview: true,
  }
}

export function minimalStoredEvent(): Record<string, unknown> {
  return {
    id: EVENT_ID,
    type: 'session_start',
    timestamp: TIME,
    occurredAt: TIME,
    receivedAt: TIME,
    profileId: `u:${USER_KEY}`,
    platform: 'server',
    source: 'server',
  }
}
