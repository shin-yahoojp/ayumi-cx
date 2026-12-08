import { describe, expect, it } from 'vitest'
import {
  armCountersSchema,
  campaignReportRowSchema,
  campaignReportSchema,
  eventNameSchema,
  installationStatusSchema,
  overviewResponseSchema,
  platformStatusSchema,
  rateSchema,
  storedEventSchema,
} from '../../src/model/analytics.js'
import { auditEntrySchema, auditVerificationSchema } from '../../src/model/audit.js'
import { apiKeySchema, apiKeySecretSchema, operatorSchema } from '../../src/model/operators.js'
import { segmentSchema, normalizeSegmentName } from '../../src/model/segment.js'
import {
  minimalRule,
  minimalStoredEvent,
  validRevisionInfo,
  validRule,
  validStoredEvent,
} from './fixtures.js'
import {
  API_KEY_ID,
  AUDIT_ID,
  CAMPAIGN_ID,
  HASH,
  LATER,
  OPERATOR_ID,
  OTHER_HASH,
  OTHER_OPERATOR_ID,
  OTHER_VARIANT_ID,
  SEGMENT_ID,
  TIME,
  ULID,
  VARIANT_ID,
  accepts,
  fromJson,
  rejects,
  rejectsUnknownKey,
  without,
} from './helpers.js'

const counters = {
  exposures: 100,
  impressions: 90,
  clicks: 12,
  dismissals: 30,
  conversions: 7,
  exposedProfiles: 80,
  clickedProfiles: 10,
}
const FORBIDDEN = ['__proto__', 'prototype', 'constructor']

describe('armCountersSchema and rateSchema', () => {
  it('accepts the seven counters', () => {
    rejectsUnknownKey(armCountersSchema, counters)
    for (const key of Object.keys(counters)) {
      rejects(armCountersSchema, without(counters, key))
      rejects(armCountersSchema, { ...counters, [key]: -1 })
      rejects(armCountersSchema, { ...counters, [key]: 0.5 })
    }
  })

  it('keeps a rate and its interval between 0 and 1', () => {
    rejectsUnknownKey(rateSchema, { value: 0.125, low: 0.07, high: 0.21 })
    accepts(rateSchema, { value: 0, low: 0, high: 1 })
    rejects(rateSchema, { value: 1.01, low: 0, high: 1 })
    rejects(rateSchema, { value: 0.5, low: -0.01, high: 1 })
    rejects(rateSchema, { value: 0.5, low: 0, high: Number.NaN })
    rejects(rateSchema, { value: 0.5, low: 0 })
  })
})

describe('overviewResponseSchema', () => {
  const day = {
    day: '20261201',
    events: 40,
    activeProfiles: 12,
    newProfiles: 3,
    sessions: 15,
    byEvent: { page_view: 30, 'custom:purchase': 4, 'custom:_other': 6 },
  }
  const overview = {
    from: '2026-11-25',
    to: '2026-12-01',
    timezone: 'Asia/Tokyo',
    days: [day],
    topCustomEvents: [
      { name: 'purchase', count: 4 },
      { name: '_other', count: 6 },
    ],
  }

  it('accepts a complete and an empty overview', () => {
    const parsed = accepts(overviewResponseSchema, overview)
    expect(Object.getPrototypeOf(parsed.days[0]?.byEvent)).toBeNull()
    accepts(overviewResponseSchema, { ...overview, days: [], topCustomEvents: [] })
    rejectsUnknownKey(overviewResponseSchema, overview)
    rejects(overviewResponseSchema, { ...overview, days: [{ ...day, extra: 1 }] })
  })

  it('bounds the days and the top events', () => {
    const fill = <T>(item: T, count: number): T[] => Array.from({ length: count }, () => item)
    accepts(overviewResponseSchema, { ...overview, days: fill(day, 93) })
    rejects(overviewResponseSchema, { ...overview, days: fill(day, 94) })
    accepts(overviewResponseSchema, {
      ...overview,
      topCustomEvents: fill({ name: 'purchase', count: 1 }, 20),
    })
    rejects(overviewResponseSchema, {
      ...overview,
      topCustomEvents: fill({ name: 'purchase', count: 1 }, 21),
    })
  })

  it('rejects malformed days, dates and event keys', () => {
    rejects(overviewResponseSchema, { ...overview, from: '20261125' })
    rejects(overviewResponseSchema, { ...overview, to: '2026-02-30' })
    rejects(overviewResponseSchema, { ...overview, days: [{ ...day, day: '2026-12-01' }] })
    rejects(overviewResponseSchema, { ...overview, days: [{ ...day, byEvent: { purchase: 1 } }] })
    rejects(overviewResponseSchema, { ...overview, days: [{ ...day, byEvent: { page_view: -1 } }] })
    for (const key of FORBIDDEN) {
      rejects(overviewResponseSchema, { ...overview, days: [{ ...day, byEvent: fromJson(`{"${key}":1}`) }] })
    }
  })
})

describe('campaign reports', () => {
  const row = {
    campaignId: CAMPAIGN_ID,
    name: 'Spring welcome',
    status: 'published',
    revision: 2,
    startedAt: TIME,
    variants: counters,
    holdout: counters,
    holdoutBasisPoints: 1000,
  }
  const variantArm = {
    arm: VARIANT_ID,
    name: 'Variant A',
    kind: 'variant',
    allocation: 4500,
    totals: counters,
    clickRate: { value: 0.125, low: 0.07, high: 0.21 },
    conversionRate: { value: 0.0875, low: 0.04, high: 0.17 },
    lift: 0.4,
    pValue: 0.03,
    significant: false,
  }
  const holdoutArm = {
    ...variantArm,
    arm: 'holdout',
    name: 'Holdout',
    kind: 'holdout',
    clickRate: null,
    conversionRate: null,
    lift: null,
    pValue: null,
  }
  const report = {
    campaignId: CAMPAIGN_ID,
    name: 'Spring welcome',
    revisions: [validRevisionInfo()],
    revision: 1,
    metric: 'conversion',
    baseline: 'holdout',
    arms: [variantArm, holdoutArm],
    daily: [{ day: '20261201', arms: { [VARIANT_ID]: counters, holdout: counters } }],
  }

  it('accepts a report row', () => {
    rejectsUnknownKey(campaignReportRowSchema, row)
    rejects(campaignReportRowSchema, { ...row, status: 'live' })
    rejects(campaignReportRowSchema, { ...row, revision: 0 })
    rejects(campaignReportRowSchema, without(row, 'holdout'))
    rejects(campaignReportRowSchema, without(row, 'holdoutBasisPoints'))
    rejects(campaignReportRowSchema, { ...row, holdoutBasisPoints: 10_001 })
    accepts(campaignReportRowSchema, { ...row, holdoutBasisPoints: 0 })
  })

  it('accepts a complete report and an empty one', () => {
    const parsed = accepts(campaignReportSchema, report)
    expect(Object.getPrototypeOf(parsed.daily[0]?.arms)).toBeNull()
    accepts(campaignReportSchema, { ...report, baseline: null, arms: [], daily: [], revisions: [] })
    rejectsUnknownKey(campaignReportSchema, report)
  })

  it('bounds arms, days and statistics', () => {
    const fill = <T>(item: T, count: number): T[] => Array.from({ length: count }, () => item)
    accepts(campaignReportSchema, { ...report, arms: fill(variantArm, 6) })
    rejects(campaignReportSchema, { ...report, arms: fill(variantArm, 7) })
    accepts(campaignReportSchema, { ...report, daily: fill(report.daily[0], 93) })
    rejects(campaignReportSchema, { ...report, daily: fill(report.daily[0], 94) })
    rejects(campaignReportSchema, { ...report, metric: 'impression' })
    rejects(campaignReportSchema, { ...report, baseline: 'control' })
    rejects(campaignReportSchema, { ...report, arms: [{ ...variantArm, pValue: 1.5 }] })
    rejects(campaignReportSchema, { ...report, arms: [{ ...variantArm, lift: Infinity }] })
    rejects(campaignReportSchema, { ...report, arms: [{ ...variantArm, kind: 'control' }] })
    rejects(campaignReportSchema, { ...report, arms: [{ ...variantArm, allocation: 10_001 }] })
    rejects(campaignReportSchema, { ...report, arms: [{ ...variantArm, extra: 1 }] })
    rejects(campaignReportSchema, { ...report, arms: [without(variantArm, 'significant')] })
  })

  it('keys the daily series by arm and rejects prototype keys', () => {
    const day = report.daily[0]
    rejects(campaignReportSchema, { ...report, daily: [{ ...day, arms: { control: counters } }] })
    rejects(campaignReportSchema, { ...report, daily: [{ ...day, arms: { [CAMPAIGN_ID]: counters } }] })
    for (const key of FORBIDDEN) {
      const arms = fromJson(`{"${key}":${JSON.stringify(counters)}}`)
      rejects(campaignReportSchema, { ...report, daily: [{ ...day, arms }] })
    }
    const tooMany = Object.fromEntries(
      Array.from({ length: 7 }, (_, index) => [`var_${ULID.slice(0, 25)}${index}`, counters]),
    )
    rejects(campaignReportSchema, { ...report, daily: [{ ...day, arms: tooMany }] })
    accepts(campaignReportSchema, {
      ...report,
      daily: [{ ...day, arms: { [VARIANT_ID]: counters, [OTHER_VARIANT_ID]: counters } }],
    })
  })
})

describe('storedEventSchema', () => {
  it('accepts a complete stored event unchanged and a minimal one', () => {
    const parsed = accepts(storedEventSchema, validStoredEvent())
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(validStoredEvent())
    expect(Object.getPrototypeOf(parsed.properties)).toBeNull()
    expect(Object.getPrototypeOf(parsed.profile)).toBeNull()
    accepts(storedEventSchema, minimalStoredEvent())
    rejectsUnknownKey(storedEventSchema, minimalStoredEvent())
  })

  it.each(['id', 'type', 'timestamp', 'occurredAt', 'receivedAt', 'profileId', 'platform', 'source'])(
    'requires %s',
    (key) => {
      rejects(storedEventSchema, without(minimalStoredEvent(), key))
    },
  )

  it('stores a name for custom events only', () => {
    rejects(storedEventSchema, without(validStoredEvent(), 'name'))
    rejects(storedEventSchema, { ...minimalStoredEvent(), name: 'purchase' })
  })

  it('ties the platform "server" to server ingestion', () => {
    rejects(storedEventSchema, { ...minimalStoredEvent(), platform: 'web' })
    rejects(storedEventSchema, { ...minimalStoredEvent(), source: 'client' })
    accepts(storedEventSchema, { ...minimalStoredEvent(), platform: 'ios', source: 'client' })
    rejects(storedEventSchema, { ...minimalStoredEvent(), platform: 'desktop', source: 'client' })
  })

  it('never carries a user id, a proof, a token or a preview code', () => {
    for (const key of ['userId', 'proof', 'token', 'previewCode']) {
      rejects(storedEventSchema, { ...minimalStoredEvent(), [key]: 'value' })
    }
  })

  it('validates the nested records', () => {
    const event = validStoredEvent()
    const page = event.page as Record<string, unknown>
    const campaign = event.campaign as Record<string, unknown>
    rejects(storedEventSchema, { ...event, page: { ...page, extra: 1 } })
    rejects(storedEventSchema, { ...event, page: without(page, 'path') })
    rejects(storedEventSchema, { ...event, page: { ...page, url: 'ftp://example.com/' } })
    rejects(storedEventSchema, { ...event, screen: { name: '' } })
    rejects(storedEventSchema, { ...event, dwellMs: 86_400_001 })
    rejects(storedEventSchema, { ...event, maxScrollPercent: 101 })
    rejects(storedEventSchema, { ...event, campaign: { ...campaign, extra: 1 } })
    rejects(storedEventSchema, { ...event, campaign: without(campaign, 'applied') })
    rejects(storedEventSchema, { ...event, campaign: { ...campaign, arm: 'control' } })
    rejects(storedEventSchema, { ...event, campaign: { ...campaign, reason: 'timeout' } })
    rejects(storedEventSchema, { ...event, campaign: { ...campaign, label: 'l'.repeat(65) } })
    rejects(storedEventSchema, { ...event, device: { locale: 'ja-JP', model: 'x' } })
    rejects(storedEventSchema, { ...event, preview: false })
    rejects(storedEventSchema, { ...event, profileId: 'someone' })
    rejects(storedEventSchema, { ...event, timestamp: '2286-11-20T17:46:40.000Z' })
    for (const key of FORBIDDEN) {
      rejects(storedEventSchema, { ...event, properties: fromJson(`{"${key}":1}`) })
      rejects(storedEventSchema, { ...event, profile: fromJson(`{"${key}":1}`) })
    }
  })
})

describe('eventNameSchema and installationStatusSchema', () => {
  it('accepts a registry entry', () => {
    const entry = { name: 'purchase', source: 'observed', firstSeenAt: TIME }
    rejectsUnknownKey(eventNameSchema, entry)
    for (const source of ['referenced', 'server', 'observed']) accepts(eventNameSchema, { ...entry, source })
    rejects(eventNameSchema, { ...entry, source: 'client' })
    rejects(eventNameSchema, { ...entry, name: 'ayumi_x' })
  })

  it('accepts the installation status of any subset of platforms', () => {
    const platform = {
      lastAcceptedAt: TIME,
      clientVersion: '1.2.3',
      lastRejectedAt: LATER,
      lastRejectionReason: 'invalid_client_key',
    }
    rejectsUnknownKey(platformStatusSchema, platform)
    accepts(platformStatusSchema, {})
    const status = { platforms: { web: platform, android: {} }, firstCampaignPublished: false }
    rejectsUnknownKey(installationStatusSchema, status)
    accepts(installationStatusSchema, { platforms: {}, firstCampaignPublished: true })
    rejects(installationStatusSchema, { platforms: { server: platform }, firstCampaignPublished: true })
    rejects(installationStatusSchema, { platforms: { flutter: platform }, firstCampaignPublished: true })
    rejects(installationStatusSchema, {
      platforms: { web: { ...platform, clientVersion: 'latest' } },
      firstCampaignPublished: true,
    })
    rejects(installationStatusSchema, { platforms: {} })
  })
})

describe('segmentSchema', () => {
  const segment = {
    id: SEGMENT_ID,
    name: 'Returning buyers',
    description: 'Bought at least twice',
    rule: validRule(),
    createdAt: TIME,
    updatedAt: LATER,
    createdBy: OPERATOR_ID,
    updatedBy: OTHER_OPERATOR_ID,
    version: 3,
  }

  it('accepts a complete and a minimal segment', () => {
    expect(accepts(segmentSchema, segment)).toEqual(segment)
    accepts(segmentSchema, { ...without(segment, 'description'), rule: minimalRule() })
    rejectsUnknownKey(segmentSchema, segment)
  })

  it('bounds name, description and version', () => {
    accepts(segmentSchema, { ...segment, name: 'n'.repeat(120) })
    rejects(segmentSchema, { ...segment, name: 'n'.repeat(121) })
    rejects(segmentSchema, { ...segment, name: ' ' })
    accepts(segmentSchema, { ...segment, description: 'd'.repeat(500) })
    rejects(segmentSchema, { ...segment, description: 'd'.repeat(501) })
    rejects(segmentSchema, { ...segment, version: 0 })
    rejects(segmentSchema, { ...segment, id: CAMPAIGN_ID })
    rejects(segmentSchema, { ...segment, rule: { kind: 'identity', value: 'anonymous' } })
    for (const key of ['id', 'name', 'rule', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'version']) {
      rejects(segmentSchema, without(segment, key))
    }
  })

  it('normalizes names for the uniqueness check', () => {
    expect(normalizeSegmentName('  Returning Buyers ')).toBe('returning buyers')
  })
})

describe('operatorSchema', () => {
  const operator = {
    id: OPERATOR_ID,
    email: 'ada@example.com',
    displayName: 'Ada',
    role: 'publisher',
    status: 'active',
    mfaEnrolled: true,
    invitedBy: OTHER_OPERATOR_ID,
    credentialsIssuedBy: OTHER_OPERATOR_ID,
    credentialsIssuedAt: TIME,
    lastLoginAt: LATER,
    createdAt: TIME,
    updatedAt: LATER,
    version: 2,
  }
  const minimal = {
    id: OPERATOR_ID,
    email: 'a@example.com',
    displayName: 'A',
    role: 'owner',
    status: 'invited',
    mfaEnrolled: false,
    createdAt: TIME,
    updatedAt: TIME,
    version: 1,
  }

  it('accepts a complete and a minimal operator', () => {
    expect(accepts(operatorSchema, operator)).toEqual(operator)
    accepts(operatorSchema, minimal)
    rejectsUnknownKey(operatorSchema, minimal)
    for (const key of Object.keys(minimal)) rejects(operatorSchema, without(minimal, key))
  })

  it('never carries credentials', () => {
    for (const key of ['password', 'passwordHash', 'totpSecret', 'recoveryCodes', 'sessionsValidAfter']) {
      rejects(operatorSchema, { ...minimal, [key]: 'x' })
    }
  })

  it('bounds its fields', () => {
    accepts(operatorSchema, { ...minimal, displayName: 'n'.repeat(80) })
    rejects(operatorSchema, { ...minimal, displayName: 'n'.repeat(81) })
    rejects(operatorSchema, { ...minimal, displayName: '' })
    rejects(operatorSchema, { ...minimal, email: 'not-an-address' })
    rejects(operatorSchema, { ...minimal, email: `${'a'.repeat(250)}@example.com` })
    rejects(operatorSchema, { ...minimal, role: 'root' })
    rejects(operatorSchema, { ...minimal, status: 'deleted' })
    rejects(operatorSchema, { ...minimal, invitedBy: 'system' })
    rejects(operatorSchema, { ...minimal, version: 0 })
  })
})

describe('apiKeySchema', () => {
  const key = {
    id: API_KEY_ID,
    name: 'Backend ingestion',
    scopes: ['events:write', 'analytics:read'],
    createdBy: OPERATOR_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2027-01-01T00:00:00.000Z',
    revokedAt: LATER,
    lastUsedDay: '20261201',
  }

  it('accepts a complete and a minimal key', () => {
    expect(accepts(apiKeySchema, key)).toEqual(key)
    accepts(apiKeySchema, without(without(key, 'revokedAt'), 'lastUsedDay'))
    rejectsUnknownKey(apiKeySchema, key)
    rejects(apiKeySchema, { ...key, secret: 'x' })
    rejects(apiKeySchema, { ...key, hash: HASH })
  })

  it('needs 1-4 distinct scopes', () => {
    accepts(apiKeySchema, {
      ...key,
      scopes: ['events:write', 'analytics:read', 'campaign:read', 'segment:read'],
    })
    rejects(apiKeySchema, { ...key, scopes: [] })
    rejects(apiKeySchema, { ...key, scopes: ['events:write', 'events:write'] })
    rejects(apiKeySchema, { ...key, scopes: ['campaign:write'] })
  })

  it('expires at most 365 days after its creation', () => {
    accepts(apiKeySchema, { ...key, expiresAt: '2026-01-01T00:00:00.001Z' })
    rejects(apiKeySchema, { ...key, expiresAt: '2027-01-01T00:00:00.001Z' })
    rejects(apiKeySchema, { ...key, expiresAt: key.createdAt })
    rejects(apiKeySchema, { ...key, expiresAt: '2025-12-31T00:00:00.000Z' })
    rejects(apiKeySchema, without(key, 'expiresAt'))
  })

  it('bounds name and day', () => {
    accepts(apiKeySchema, { ...key, name: 'n'.repeat(80) })
    rejects(apiKeySchema, { ...key, name: 'n'.repeat(81) })
    rejects(apiKeySchema, { ...key, lastUsedDay: '2026-12-01' })
    rejects(apiKeySchema, { ...key, id: OPERATOR_ID })
  })

  it('recognizes the form of a key secret', () => {
    const secret = `ayk_${ULID}_${'A'.repeat(43)}`
    accepts(apiKeySecretSchema, secret)
    rejects(apiKeySecretSchema, `ayk_${ULID}_${'A'.repeat(42)}`)
    rejects(apiKeySecretSchema, `ayk_${ULID}_${'A'.repeat(44)}`)
    rejects(apiKeySecretSchema, `key_${ULID}_${'A'.repeat(43)}`)
    rejects(apiKeySecretSchema, `ayk_${ULID.toUpperCase()}_${'A'.repeat(43)}`)
  })
})

describe('auditEntrySchema', () => {
  const entry = {
    id: AUDIT_ID,
    seq: 42,
    at: TIME,
    actor: { type: 'operator', id: OPERATOR_ID, label: 'ada@example.com' },
    action: 'campaign.publish',
    target: { type: 'campaign', id: CAMPAIGN_ID, label: 'Spring welcome' },
    outcome: 'success',
    requestId: 'req_01jf8zs9k4t6v8x0a2c4e6g8hj',
    details: { credentialsRelated: true, revision: 2, note: 'approved' },
    prevHash: HASH,
    hash: OTHER_HASH,
  }
  const minimal = without(without(entry, 'target'), 'details')

  it('accepts a complete and a minimal entry', () => {
    const parsed = accepts(auditEntrySchema, entry)
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(entry)
    expect(Object.getPrototypeOf(parsed.details)).toBeNull()
    accepts(auditEntrySchema, minimal)
    rejectsUnknownKey(auditEntrySchema, minimal)
    for (const key of Object.keys(minimal)) rejects(auditEntrySchema, without(minimal, key))
  })

  it('accepts the three kinds of actor and the three outcomes', () => {
    accepts(auditEntrySchema, { ...entry, actor: { type: 'system', id: 'system', label: 'system' } })
    accepts(auditEntrySchema, { ...entry, actor: { type: 'apikey', id: API_KEY_ID, label: 'Backend' } })
    rejects(auditEntrySchema, { ...entry, actor: { type: 'visitor', id: 'x', label: 'x' } })
    rejects(auditEntrySchema, { ...entry, actor: { type: 'system', id: 'system' } })
    rejects(auditEntrySchema, {
      ...entry,
      actor: { type: 'system', id: 'system', label: 'system', extra: 1 },
    })
    for (const outcome of ['success', 'denied', 'failure']) accepts(auditEntrySchema, { ...entry, outcome })
    rejects(auditEntrySchema, { ...entry, outcome: 'pending' })
  })

  it('holds at most 20 scalar details and rejects prototype keys', () => {
    const many = (count: number): Record<string, number> =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [`k${index}`, index]))
    accepts(auditEntrySchema, { ...entry, details: many(20) })
    rejects(auditEntrySchema, { ...entry, details: many(21) })
    rejects(auditEntrySchema, { ...entry, details: { nested: { a: 1 } } })
    rejects(auditEntrySchema, { ...entry, details: { list: [1] } })
    rejects(auditEntrySchema, { ...entry, details: { empty: null } })
    for (const key of FORBIDDEN) rejects(auditEntrySchema, { ...entry, details: fromJson(`{"${key}":1}`) })
  })

  it('validates hashes, sequence numbers and references', () => {
    rejects(auditEntrySchema, { ...entry, hash: 'abc' })
    rejects(auditEntrySchema, { ...entry, prevHash: HASH.toUpperCase() })
    accepts(auditEntrySchema, { ...entry, seq: 0, prevHash: '0'.repeat(64) })
    accepts(auditEntrySchema, { ...entry, seq: 999_999_999_999 })
    rejects(auditEntrySchema, { ...entry, seq: 1_000_000_000_000 })
    rejects(auditEntrySchema, { ...entry, seq: -1 })
    rejects(auditEntrySchema, { ...entry, seq: 1.5 })
    rejects(auditEntrySchema, { ...entry, action: 'has space' })
    rejects(auditEntrySchema, { ...entry, action: '' })
    rejects(auditEntrySchema, { ...entry, requestId: 'has space' })
    rejects(auditEntrySchema, { ...entry, target: { type: 'Campaign', id: CAMPAIGN_ID } })
    rejects(auditEntrySchema, { ...entry, target: { type: 'campaign', id: '' } })
    rejects(auditEntrySchema, { ...entry, target: { type: 'campaign', id: CAMPAIGN_ID, extra: 1 } })
    rejects(auditEntrySchema, { ...entry, id: OPERATOR_ID })
  })

  it('accepts a verification result', () => {
    const verification = { valid: false, checked: 10, headSeq: 42, nextSeq: 11, firstInvalidSeq: 7 }
    rejectsUnknownKey(auditVerificationSchema, verification)
    accepts(auditVerificationSchema, { valid: true, checked: 0, headSeq: 0, nextSeq: null })
    rejects(auditVerificationSchema, { valid: true, checked: 0, headSeq: 0 })
    rejects(auditVerificationSchema, { ...verification, checked: -1 })
  })
})
