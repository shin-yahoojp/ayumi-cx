import { describe, expect, it } from 'vitest'
import {
  CAMPAIGN_STATUSES,
  bundleDefinitionSchema,
  campaignSchema,
  campaignStateSchema,
  campaignWarningSchema,
  definitionInputSchema,
  definitionSchema,
  frequencySchema,
  goalSchema,
  liveInfoSchema,
  locationRuleSchema,
  propertyConditionSchema,
  revisionInfoSchema,
  scheduleSchema,
  segmentRefSchema,
  targetingSchema,
  triggerSchema,
  variantInputSchema,
  variantSchema,
  weeklyWindowSchema,
} from '../../src/model/campaign.js'
import {
  minimalCampaign,
  minimalCampaignState,
  minimalDefinition,
  minimalTargeting,
  validCampaign,
  validCampaignState,
  validContent,
  validDefinition,
  validLiveInfo,
  validRevisionInfo,
  validTargeting,
  validVariant,
} from './fixtures.js'
import {
  LATER,
  OPERATOR_ID,
  OTHER_ULID,
  OTHER_VARIANT_ID,
  SEGMENT_ID,
  TIME,
  ULID,
  VARIANT_ID,
  accepts,
  rejects,
  rejectsUnknownKey,
  without,
} from './helpers.js'

function ids(prefix: string, count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `${prefix}_${ULID.slice(0, 24)}${String(index).padStart(2, '0')}`,
  )
}

function variants(count: number, allocation: number): Record<string, unknown>[] {
  return ids('var', count).map((id) => ({ ...validVariant(id), allocation }))
}

describe('variantSchema', () => {
  it('accepts a complete variant and requires its id', () => {
    rejectsUnknownKey(variantSchema, validVariant())
    rejects(variantSchema, without(validVariant(), 'id'))
    rejects(variantSchema, { ...validVariant(), id: `cmp_${ULID}` })
  })

  it('makes the id optional on input', () => {
    accepts(variantInputSchema, without(validVariant(), 'id'))
    rejectsUnknownKey(variantInputSchema, validVariant())
    rejects(variantInputSchema, { ...validVariant(), id: 'new' })
  })

  it('bounds the name to 1-60 units and the allocation to 0-10000 basis points', () => {
    accepts(variantSchema, { ...validVariant(), name: 'n'.repeat(60) })
    rejects(variantSchema, { ...validVariant(), name: 'n'.repeat(61) })
    rejects(variantSchema, { ...validVariant(), name: '' })
    rejects(variantSchema, { ...validVariant(), name: '   ' })
    accepts(variantSchema, { ...validVariant(), allocation: 0 })
    accepts(variantSchema, { ...validVariant(), allocation: 10_000 })
    rejects(variantSchema, { ...validVariant(), allocation: 10_001 })
    rejects(variantSchema, { ...validVariant(), allocation: -1 })
    rejects(variantSchema, { ...validVariant(), allocation: 12.5 })
    rejects(variantSchema, { ...validVariant(), enabled: 'yes' })
  })

  it('applies the content rules of the shared primitives', () => {
    const modalWithoutExit = {
      ...validContent(),
      layout: { position: 'center', backdrop: true, dismissOnBackdrop: false, closeButton: false },
    }
    rejects(variantSchema, { ...validVariant(), content: modalWithoutExit })
    rejects(variantSchema, { ...validVariant(), content: { ...validContent(), html: 'x'.repeat(262_145) } })
    rejects(variantSchema, { ...validVariant(), content: { ...validContent(), css: 'x'.repeat(131_073) } })
    rejects(variantSchema, { ...validVariant(), content: { ...validContent(), label: 'l'.repeat(121) } })
    rejects(variantSchema, { ...validVariant(), content: { ...validContent(), script: 'x' } })
  })
})

describe('targetingSchema', () => {
  it('accepts complete and minimal targeting', () => {
    expect(accepts(targetingSchema, validTargeting())).toEqual(validTargeting())
    expect(accepts(targetingSchema, minimalTargeting())).toEqual(minimalTargeting())
    rejectsUnknownKey(targetingSchema, minimalTargeting())
  })

  it('needs at least one platform and lists each once', () => {
    rejects(targetingSchema, { ...minimalTargeting(), platforms: [] })
    accepts(targetingSchema, { ...minimalTargeting(), platforms: ['web', 'ios', 'android'] })
    rejects(targetingSchema, { ...minimalTargeting(), platforms: ['web', 'web'] })
    rejects(targetingSchema, { ...minimalTargeting(), platforms: ['server'] })
    rejects(targetingSchema, { ...minimalTargeting(), platforms: ['ios', 'flutter'] })
    rejects(targetingSchema, without(minimalTargeting(), 'platforms'))
  })

  it('validates audience and device types', () => {
    for (const audience of ['all', 'anonymous', 'identified'])
      accepts(targetingSchema, { ...minimalTargeting(), audience })
    rejects(targetingSchema, { ...minimalTargeting(), audience: 'everyone' })
    accepts(targetingSchema, { ...minimalTargeting(), deviceTypes: ['mobile', 'tablet', 'desktop'] })
    rejects(targetingSchema, { ...minimalTargeting(), deviceTypes: [] })
    rejects(targetingSchema, { ...minimalTargeting(), deviceTypes: ['mobile', 'mobile'] })
    rejects(targetingSchema, { ...minimalTargeting(), deviceTypes: ['watch'] })
  })

  it('holds at most 10 segment ids per list', () => {
    const segments = { include: ids('seg', 10), includeMode: 'all', exclude: ids('seg', 10) }
    accepts(targetingSchema, { ...minimalTargeting(), segments })
    rejects(targetingSchema, { ...minimalTargeting(), segments: { ...segments, include: ids('seg', 11) } })
    rejects(targetingSchema, { ...minimalTargeting(), segments: { ...segments, exclude: ids('seg', 11) } })
    rejects(targetingSchema, {
      ...minimalTargeting(),
      segments: { ...segments, include: [SEGMENT_ID, SEGMENT_ID] },
    })
    rejects(targetingSchema, { ...minimalTargeting(), segments: { ...segments, include: ['welcome'] } })
    rejects(targetingSchema, { ...minimalTargeting(), segments: { ...segments, includeMode: 'none' } })
    rejects(targetingSchema, { ...minimalTargeting(), segments: { ...segments, extra: 1 } })
    rejects(targetingSchema, { ...minimalTargeting(), segments: without(segments, 'includeMode') })
  })

  it('holds at most 20 location rules per list', () => {
    const pageRule = { field: 'path', operator: 'starts_with', value: '/a' }
    const screenRule = { field: 'screen', operator: 'equals', value: 'Home' }
    const fill = (rule: unknown, count: number): unknown[] => Array.from({ length: count }, () => rule)
    accepts(targetingSchema, {
      ...minimalTargeting(),
      pages: { include: fill(pageRule, 20), exclude: fill(pageRule, 20) },
      screens: { include: fill(screenRule, 20), exclude: fill(screenRule, 20) },
    })
    rejects(targetingSchema, { ...minimalTargeting(), pages: { include: fill(pageRule, 21), exclude: [] } })
    rejects(targetingSchema, { ...minimalTargeting(), pages: { include: [], exclude: fill(pageRule, 21) } })
    rejects(targetingSchema, {
      ...minimalTargeting(),
      screens: { include: fill(screenRule, 21), exclude: [] },
    })
    rejects(targetingSchema, {
      ...minimalTargeting(),
      screens: { include: [], exclude: fill(screenRule, 21) },
    })
    rejects(targetingSchema, { ...minimalTargeting(), pages: { include: [] } })
    rejects(targetingSchema, { ...minimalTargeting(), pages: { include: [], exclude: [], extra: [] } })
  })

  it('keeps page rules on url or path and screen rules on screen', () => {
    const pageRule = { field: 'url', operator: 'contains', value: 'sale' }
    const screenRule = { field: 'screen', operator: 'equals', value: 'Home' }
    rejects(targetingSchema, { ...minimalTargeting(), pages: { include: [screenRule], exclude: [] } })
    rejects(targetingSchema, { ...minimalTargeting(), screens: { include: [pageRule], exclude: [] } })
  })

  it('applies the rule bounds to the inline rule', () => {
    const tooMany = {
      kind: 'group',
      op: 'and',
      children: Array.from({ length: 51 }, () => ({ kind: 'identity', value: 'anonymous' })),
    }
    rejects(targetingSchema, { ...minimalTargeting(), rule: tooMany })
    rejects(targetingSchema, { ...minimalTargeting(), rule: { kind: 'identity', value: 'anonymous' } })
  })
})

describe('locationRuleSchema', () => {
  it('bounds the value to 1-512 units', () => {
    const rule = { field: 'path', operator: 'glob', value: '/*' }
    rejectsUnknownKey(locationRuleSchema, rule)
    accepts(locationRuleSchema, { ...rule, value: 'v'.repeat(512) })
    rejects(locationRuleSchema, { ...rule, value: 'v'.repeat(513) })
    rejects(locationRuleSchema, { ...rule, value: '' })
    rejects(locationRuleSchema, { ...rule, operator: 'regex' })
    rejects(locationRuleSchema, { ...rule, field: 'host' })
    for (const operator of ['equals', 'starts_with', 'ends_with', 'contains', 'glob']) {
      accepts(locationRuleSchema, { ...rule, operator })
    }
  })
})

describe('scheduleSchema', () => {
  const window = { days: [0, 6], start: '09:00', end: '24:00' }

  it('accepts an open schedule and a complete one', () => {
    expect(accepts(scheduleSchema, {})).toEqual({})
    const complete = { startAt: TIME, endAt: LATER, weekly: { timezone: 'Europe/Paris', windows: [window] } }
    expect(accepts(scheduleSchema, complete)).toEqual(complete)
    rejectsUnknownKey(scheduleSchema, complete)
  })

  it('ends after it starts', () => {
    accepts(scheduleSchema, { startAt: TIME })
    accepts(scheduleSchema, { endAt: TIME })
    rejects(scheduleSchema, { startAt: LATER, endAt: TIME })
    rejects(scheduleSchema, { startAt: TIME, endAt: TIME })
    rejects(scheduleSchema, { startAt: '2026-12-01' })
  })

  it('holds 1-14 weekly windows in a known time zone', () => {
    const fill = (count: number): unknown[] => Array.from({ length: count }, () => window)
    accepts(scheduleSchema, { weekly: { timezone: 'UTC', windows: fill(14) } })
    rejects(scheduleSchema, { weekly: { timezone: 'UTC', windows: fill(15) } })
    rejects(scheduleSchema, { weekly: { timezone: 'UTC', windows: [] } })
    rejects(scheduleSchema, { weekly: { timezone: 'Mars/Olympus', windows: [window] } })
    rejects(scheduleSchema, { weekly: { timezone: '+09:00', windows: [window] } })
    rejects(scheduleSchema, { weekly: { timezone: '', windows: [window] } })
    rejects(scheduleSchema, { weekly: { windows: [window] } })
    rejects(scheduleSchema, { weekly: { timezone: 'UTC', windows: [window], extra: 1 } })
  })

  it('validates a weekly window', () => {
    rejectsUnknownKey(weeklyWindowSchema, window)
    accepts(weeklyWindowSchema, { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '00:01' })
    accepts(weeklyWindowSchema, { days: [3], start: '23:59', end: '24:00' })
    rejects(weeklyWindowSchema, { ...window, days: [] })
    rejects(weeklyWindowSchema, { ...window, days: [7] })
    rejects(weeklyWindowSchema, { ...window, days: [-1] })
    rejects(weeklyWindowSchema, { ...window, days: [1.5] })
    rejects(weeklyWindowSchema, { ...window, days: [1, 1] })
    rejects(weeklyWindowSchema, { ...window, start: '9:00' })
    rejects(weeklyWindowSchema, { ...window, start: '24:00' })
    rejects(weeklyWindowSchema, { ...window, start: '23:60' })
    rejects(weeklyWindowSchema, { ...window, end: '24:01' })
    rejects(weeklyWindowSchema, { ...window, end: '25:00' })
    rejects(weeklyWindowSchema, { ...window, start: '10:00', end: '10:00' })
    rejects(weeklyWindowSchema, { ...window, start: '22:00', end: '06:00' })
  })
})

describe('triggerSchema', () => {
  it('accepts every trigger type', () => {
    rejectsUnknownKey(triggerSchema, { type: 'immediate' })
    rejectsUnknownKey(triggerSchema, { type: 'dwell', seconds: 1 })
    rejectsUnknownKey(triggerSchema, { type: 'scroll', percent: 1 })
    rejectsUnknownKey(triggerSchema, { type: 'event', name: 'cart_opened' })
    rejects(triggerSchema, { type: 'hover' })
    rejects(triggerSchema, {})
  })

  it('bounds dwell seconds and scroll percent', () => {
    accepts(triggerSchema, { type: 'dwell', seconds: 3600 })
    rejects(triggerSchema, { type: 'dwell', seconds: 3601 })
    rejects(triggerSchema, { type: 'dwell', seconds: 0 })
    rejects(triggerSchema, { type: 'dwell', seconds: 1.5 })
    rejects(triggerSchema, { type: 'dwell' })
    accepts(triggerSchema, { type: 'scroll', percent: 100 })
    rejects(triggerSchema, { type: 'scroll', percent: 101 })
    rejects(triggerSchema, { type: 'scroll', percent: 0 })
  })

  it('takes a custom event name and at most 5 conditions', () => {
    const condition = { property: 'items', operator: 'gt', value: 1 }
    const fill = (count: number): unknown[] => Array.from({ length: count }, () => condition)
    accepts(triggerSchema, { type: 'event', name: 'cart_opened', conditions: fill(5) })
    accepts(triggerSchema, { type: 'event', name: 'cart_opened', conditions: [] })
    rejects(triggerSchema, { type: 'event', name: 'cart_opened', conditions: fill(6) })
    rejects(triggerSchema, { type: 'event', name: 'ayumi_internal' })
    rejects(triggerSchema, { type: 'event', name: 'not a name' })
    rejects(triggerSchema, { type: 'event' })
  })

  it('validates property conditions', () => {
    for (const operator of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists', 'not_exists']) {
      accepts(propertyConditionSchema, { property: 'items', operator, value: 'x' })
      accepts(propertyConditionSchema, { property: 'items', operator })
    }
    rejectsUnknownKey(propertyConditionSchema, { property: 'items', operator: 'eq', value: true })
    rejects(propertyConditionSchema, { property: 'items', operator: 'in', value: 'x' })
    rejects(propertyConditionSchema, { property: 'bad-key', operator: 'exists' })
    rejects(propertyConditionSchema, { property: '__proto__', operator: 'exists' })
    rejects(propertyConditionSchema, { property: 'items', operator: 'eq', value: ['x'] })
    rejects(propertyConditionSchema, { property: 'items', operator: 'eq', value: { hashed: 'x' } })
    accepts(propertyConditionSchema, { property: 'items', operator: 'eq', value: 'x'.repeat(1024) })
    rejects(propertyConditionSchema, { property: 'items', operator: 'eq', value: 'x'.repeat(1025) })
  })
})

describe('frequencySchema', () => {
  it('defaults stopAfterConversion to true', () => {
    expect(accepts(frequencySchema, {})).toEqual({ stopAfterConversion: true })
    expect(accepts(frequencySchema, { stopAfterConversion: false })).toEqual({ stopAfterConversion: false })
    rejectsUnknownKey(frequencySchema, {})
  })

  it.each([
    ['maxImpressionsTotal', 1000],
    ['maxImpressionsPerDay', 100],
    ['maxImpressionsPerSession', 100],
    ['minIntervalSeconds', 2_592_000],
    ['stopAfterClicks', 100],
    ['stopAfterDismissals', 100],
  ])('bounds %s to 1-%d', (field, max) => {
    accepts(frequencySchema, { [field]: 1 })
    accepts(frequencySchema, { [field]: max })
    rejects(frequencySchema, { [field]: 0 })
    rejects(frequencySchema, { [field]: max + 1 })
    rejects(frequencySchema, { [field]: 1.5 })
  })
})

describe('goalSchema', () => {
  it('accepts every window', () => {
    for (const window of ['session', '1d', '7d', '30d'])
      accepts(goalSchema, { event: { type: 'page_view' }, window })
    rejects(goalSchema, { event: { type: 'page_view' }, window: '90d' })
    rejects(goalSchema, { event: { type: 'custom' }, window: '1d' })
    rejects(goalSchema, { window: '1d' })
    rejectsUnknownKey(goalSchema, { event: { type: 'custom', name: 'purchase' }, window: '1d' })
  })
})

describe('definitionSchema', () => {
  it('accepts a complete definition unchanged', () => {
    expect(accepts(definitionSchema, validDefinition())).toEqual(validDefinition())
    rejectsUnknownKey(definitionSchema, validDefinition())
  })

  it('fills the documented defaults of a minimal definition', () => {
    const parsed = accepts(definitionSchema, minimalDefinition())
    expect(parsed.priority).toBe(500)
    expect(parsed.coexistence).toBe('exclusive')
    expect(parsed.frequency.stopAfterConversion).toBe(true)
    expect(parsed.goal).toBeUndefined()
  })

  it.each(['targeting', 'schedule', 'trigger', 'frequency', 'variants'])('requires %s', (key) => {
    rejects(definitionSchema, without(minimalDefinition(), key))
  })

  it('bounds the priority to 0-1000', () => {
    accepts(definitionSchema, { ...minimalDefinition(), priority: 0 })
    accepts(definitionSchema, { ...minimalDefinition(), priority: 1000 })
    rejects(definitionSchema, { ...minimalDefinition(), priority: 1001 })
    rejects(definitionSchema, { ...minimalDefinition(), priority: -1 })
    rejects(definitionSchema, { ...minimalDefinition(), priority: 1.5 })
    rejects(definitionSchema, { ...minimalDefinition(), coexistence: 'shared' })
  })

  it('holds 1-5 variants', () => {
    accepts(definitionSchema, { ...minimalDefinition(), variants: variants(5, 2000) })
    rejects(definitionSchema, { ...minimalDefinition(), variants: variants(6, 1000) })
    rejects(definitionSchema, { ...minimalDefinition(), variants: [] })
  })

  it('keeps the sum of the allocations at or below 10000', () => {
    accepts(definitionSchema, { ...minimalDefinition(), variants: variants(4, 2500) })
    const over = variants(4, 2500)
    over[3] = { ...over[3], allocation: 2501 }
    rejects(definitionSchema, { ...minimalDefinition(), variants: over })
    accepts(definitionSchema, { ...minimalDefinition(), variants: variants(2, 0) })
  })

  it('rejects two variants with the same id', () => {
    rejects(definitionSchema, { ...minimalDefinition(), variants: [validVariant(), validVariant()] })
    accepts(definitionSchema, {
      ...minimalDefinition(),
      variants: [validVariant(), validVariant(OTHER_VARIANT_ID)],
    })
  })

  it('accepts new variants without ids only as input', () => {
    const fresh = { ...without(validVariant(), 'id'), allocation: 1000 }
    rejects(definitionSchema, { ...minimalDefinition(), variants: [fresh] })
    accepts(definitionInputSchema, { ...minimalDefinition(), variants: [fresh, fresh, validVariant()] })
    rejects(definitionInputSchema, { ...minimalDefinition(), variants: [validVariant(), validVariant()] })
    rejectsUnknownKey(definitionInputSchema, minimalDefinition())
    const over = [
      { ...fresh, allocation: 5000 },
      { ...fresh, allocation: 5001 },
    ]
    rejects(definitionInputSchema, { ...minimalDefinition(), variants: over })
  })

  it('takes segment references instead of ids inside a bundle', () => {
    const targeting = {
      ...minimalTargeting(),
      segments: { include: ['returning-visitors'], includeMode: 'any', exclude: ['s2'] },
    }
    accepts(bundleDefinitionSchema, { ...minimalDefinition(), targeting })
    rejects(definitionInputSchema, { ...minimalDefinition(), targeting })
    accepts(segmentRefSchema, 'a')
    accepts(segmentRefSchema, `a${'b'.repeat(63)}`)
    rejects(segmentRefSchema, `a${'b'.repeat(64)}`)
    rejects(segmentRefSchema, '')
    rejects(segmentRefSchema, 'has space')
    rejects(segmentRefSchema, '-leading')
  })
})

describe('liveInfoSchema and revisionInfoSchema', () => {
  it('accepts complete and minimal live information', () => {
    rejectsUnknownKey(liveInfoSchema, validLiveInfo())
    accepts(liveInfoSchema, without(without(validLiveInfo(), 'approvedBy'), 'solo'))
    rejects(liveInfoSchema, { ...validLiveInfo(), solo: false })
    rejects(liveInfoSchema, { ...validLiveInfo(), experimentRevision: 0 })
    accepts(liveInfoSchema, { ...validLiveInfo(), experimentRevision: 999_999 })
    rejects(liveInfoSchema, { ...validLiveInfo(), experimentRevision: 1_000_000 })
    rejects(liveInfoSchema, { ...validLiveInfo(), definitionHash: 'abc' })
    rejects(liveInfoSchema, { ...validLiveInfo(), publishedBy: 'somebody' })
  })

  it('accepts complete and minimal revision information', () => {
    rejectsUnknownKey(revisionInfoSchema, validRevisionInfo())
    accepts(revisionInfoSchema, without(without(validRevisionInfo(), 'endedAt'), 'goal'))
    rejects(revisionInfoSchema, { ...validRevisionInfo(), holdout: 10_001 })
    rejects(revisionInfoSchema, { ...validRevisionInfo(), arms: [] })
    rejects(revisionInfoSchema, { ...validRevisionInfo(), revision: 0 })
    const arm = { id: VARIANT_ID, name: 'A', allocation: 1, enabled: false }
    rejects(revisionInfoSchema, { ...validRevisionInfo(), arms: [{ ...arm, extra: 1 }] })
    rejects(revisionInfoSchema, { ...validRevisionInfo(), arms: [{ ...arm, id: 'holdout' }] })
    rejects(revisionInfoSchema, { ...validRevisionInfo(), arms: Array.from({ length: 6 }, () => arm) })
  })
})

describe('campaignSchema', () => {
  it('accepts a complete campaign unchanged and a minimal one', () => {
    expect(accepts(campaignSchema, validCampaign())).toEqual(validCampaign())
    accepts(campaignSchema, minimalCampaign())
    rejectsUnknownKey(campaignSchema, minimalCampaign())
  })

  it.each([
    'id',
    'name',
    'status',
    'definition',
    'definitionHash',
    'revisions',
    'editors',
    'sanitizer',
    'warnings',
    'createdAt',
    'updatedAt',
    'createdBy',
    'updatedBy',
    'version',
  ])('requires %s', (key) => {
    rejects(campaignSchema, without(minimalCampaign(), key))
  })

  it('bounds name, description and status', () => {
    accepts(campaignSchema, { ...minimalCampaign(), name: 'n'.repeat(120) })
    rejects(campaignSchema, { ...minimalCampaign(), name: 'n'.repeat(121) })
    rejects(campaignSchema, { ...minimalCampaign(), name: '' })
    accepts(campaignSchema, { ...minimalCampaign(), description: 'd'.repeat(500) })
    rejects(campaignSchema, { ...minimalCampaign(), description: 'd'.repeat(501) })
    for (const status of CAMPAIGN_STATUSES) accepts(campaignSchema, { ...minimalCampaign(), status })
    rejects(campaignSchema, { ...minimalCampaign(), status: 'deleted' })
  })

  it('holds at most 100 revisions', () => {
    const fill = (count: number): unknown[] => Array.from({ length: count }, () => validRevisionInfo())
    accepts(campaignSchema, { ...minimalCampaign(), revisions: fill(100) })
    rejects(campaignSchema, { ...minimalCampaign(), revisions: fill(101) })
  })

  it('validates review, rejection, sanitizer and warnings', () => {
    const review = {
      submittedBy: OPERATOR_ID,
      submittedAt: TIME,
      definitionHash: 'a'.repeat(64),
      fromStatus: 'draft',
    }
    accepts(campaignSchema, { ...minimalCampaign(), review })
    rejects(campaignSchema, { ...minimalCampaign(), review: { ...review, fromStatus: 'published' } })
    rejects(campaignSchema, { ...minimalCampaign(), review: { ...review, extra: 1 } })
    const rejection = { by: OPERATOR_ID, at: TIME, note: 'n'.repeat(500) }
    accepts(campaignSchema, { ...minimalCampaign(), lastRejection: rejection })
    rejects(campaignSchema, { ...minimalCampaign(), lastRejection: { ...rejection, note: 'n'.repeat(501) } })
    rejects(campaignSchema, { ...minimalCampaign(), lastRejection: { ...rejection, note: '' } })
    rejects(campaignSchema, {
      ...minimalCampaign(),
      sanitizer: { policyVersion: 0, configHash: 'a'.repeat(64) },
    })
    rejects(campaignSchema, { ...minimalCampaign(), sanitizer: { policyVersion: 1, configHash: 'short' } })
    rejects(campaignSchema, { ...minimalCampaign(), sanitizer: { policyVersion: 1 } })
    rejects(campaignSchema, { ...minimalCampaign(), version: 0 })
    rejects(campaignSchema, { ...minimalCampaign(), editors: ['somebody'] })
    rejectsUnknownKey(campaignWarningSchema, { code: 'segment_missing', detail: SEGMENT_ID })
    rejects(campaignWarningSchema, { code: 'other', detail: '' })
    rejects(campaignWarningSchema, { code: 'segment_missing', detail: 'd'.repeat(501) })
  })
})

describe('campaignStateSchema', () => {
  it('accepts a complete and a minimal state', () => {
    expect(accepts(campaignStateSchema, validCampaignState())).toEqual(validCampaignState())
    accepts(campaignStateSchema, minimalCampaignState())
    rejectsUnknownKey(campaignStateSchema, minimalCampaignState())
  })

  it.each([
    'impressions',
    'clicks',
    'dismissals',
    'converted',
    'sessionImpressions',
    'dayImpressions',
    'revision',
    'arm',
    'exposedAt',
    'lastExposureAt',
    'lastTokenIat',
    'clicked',
  ])('requires %s', (key) => {
    rejects(campaignStateSchema, without(minimalCampaignState(), key))
  })

  it('rejects negative counts, unknown arms and malformed keys', () => {
    rejects(campaignStateSchema, { ...minimalCampaignState(), impressions: -1 })
    rejects(campaignStateSchema, { ...minimalCampaignState(), clicks: 0.5 })
    rejects(campaignStateSchema, { ...minimalCampaignState(), arm: 'control' })
    accepts(campaignStateSchema, { ...minimalCampaignState(), arm: `var_${OTHER_ULID}` })
    rejects(campaignStateSchema, { ...minimalCampaignState(), revision: 0 })
    rejects(campaignStateSchema, { ...minimalCampaignState(), dayKey: '2026-12-01' })
    rejects(campaignStateSchema, { ...minimalCampaignState(), sessionId: 'short' })
    rejects(campaignStateSchema, { ...minimalCampaignState(), lastTokenIat: -1 })
    rejects(campaignStateSchema, { ...minimalCampaignState(), exposedAt: 0 })
  })
})
