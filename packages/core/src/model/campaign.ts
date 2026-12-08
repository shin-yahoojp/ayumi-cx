import { z } from 'zod'
import { eventSelectorSchema, ruleGroupSchema } from './rules.js'
import {
  armIdSchema,
  operatorIdSchema,
  campaignIdSchema,
  segmentIdSchema,
  sessionIdSchema,
  variantIdSchema,
} from './ids.js'
import { MAX_EVENT_PROPERTY_UNITS, MAX_NAME_UNITS } from './limits.js'
import { contentSchema, platformSchema } from './primitives.js'
import {
  basisPointsSchema,
  countSchema,
  customEventNameSchema,
  dayKeySchema,
  descriptionSchema,
  deviceTypeSchema,
  ianaTimezoneSchema,
  nameSchema,
  numberValueSchema,
  propertyKeySchema,
  sha256HexSchema,
  timestampSchema,
  versionSchema,
} from './values.js'

const CLOCK_PATTERN = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/
const SEGMENT_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/

export const MAX_ALLOCATION = 10_000
export const MAX_VARIANTS = 5
export const MAX_TARGET_SEGMENTS = 10
export const MAX_LOCATION_RULES = 20
export const MAX_WEEKLY_WINDOWS = 14
export const MAX_TRIGGER_CONDITIONS = 5
export const MAX_REVISIONS = 100
export const MAX_REVISION = 999_999
export const MAX_OPERATORS = 200
export const DEFAULT_PRIORITY = 500

function isUnique(items: readonly unknown[]): boolean {
  return new Set(items).size === items.length
}

export const CAMPAIGN_STATUSES = ['draft', 'in_review', 'published', 'paused', 'archived'] as const
export const campaignStatusSchema = z.enum(CAMPAIGN_STATUSES)
export type CampaignStatus = z.infer<typeof campaignStatusSchema>

export const coexistenceSchema = z.enum(['exclusive', 'parallel'])
export type Coexistence = z.infer<typeof coexistenceSchema>

export const revisionSchema = z.int().min(1).max(MAX_REVISION)

export const LOCATION_OPERATORS = ['equals', 'starts_with', 'ends_with', 'contains', 'glob'] as const
const locationRuleShape = {
  operator: z.enum(LOCATION_OPERATORS),
  value: z.string().min(1).max(512),
}
export const locationRuleSchema = z.strictObject({
  field: z.enum(['url', 'path', 'screen']),
  ...locationRuleShape,
})
export type LocationRule = z.infer<typeof locationRuleSchema>

const pageRuleSchema = z.strictObject({ field: z.enum(['url', 'path']), ...locationRuleShape })
const screenRuleSchema = z.strictObject({ field: z.literal('screen'), ...locationRuleShape })

export const segmentRefSchema = z.string().regex(SEGMENT_REF_PATTERN)

function targetingSchemaOf(segmentReference: z.ZodType<string>) {
  const segmentList = z
    .array(segmentReference)
    .max(MAX_TARGET_SEGMENTS)
    .refine(isUnique, { error: 'a segment may be listed once' })
  return z.strictObject({
    platforms: z
      .array(platformSchema)
      .min(1)
      .max(platformSchema.options.length)
      .refine(isUnique, { error: 'a platform may be listed once' }),
    audience: z.enum(['all', 'anonymous', 'identified']),
    deviceTypes: z
      .array(deviceTypeSchema)
      .min(1)
      .max(deviceTypeSchema.options.length)
      .refine(isUnique, { error: 'a device type may be listed once' })
      .optional(),
    segments: z.strictObject({
      include: segmentList,
      includeMode: z.enum(['any', 'all']),
      exclude: segmentList,
    }),
    rule: ruleGroupSchema.optional(),
    pages: z.strictObject({
      include: z.array(pageRuleSchema).max(MAX_LOCATION_RULES),
      exclude: z.array(pageRuleSchema).max(MAX_LOCATION_RULES),
    }),
    screens: z.strictObject({
      include: z.array(screenRuleSchema).max(MAX_LOCATION_RULES),
      exclude: z.array(screenRuleSchema).max(MAX_LOCATION_RULES),
    }),
  })
}

export const targetingSchema = targetingSchemaOf(segmentIdSchema)
export type Targeting = z.infer<typeof targetingSchema>

function minutesOf(clock: string): number {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5))
}

export const weeklyWindowSchema = z
  .strictObject({
    days: z
      .array(z.int().min(0).max(6))
      .min(1)
      .max(7)
      .refine(isUnique, { error: 'a day may be listed once' }),
    start: z.string().regex(CLOCK_PATTERN),
    end: z.union([z.string().regex(CLOCK_PATTERN), z.literal('24:00')]),
  })
  .refine((window) => minutesOf(window.start) < minutesOf(window.end), {
    error: 'a window ends after it starts and never crosses midnight',
    path: ['end'],
  })
export type WeeklyWindow = z.infer<typeof weeklyWindowSchema>

export const scheduleSchema = z
  .strictObject({
    startAt: timestampSchema.optional(),
    endAt: timestampSchema.optional(),
    weekly: z
      .strictObject({
        timezone: ianaTimezoneSchema,
        windows: z.array(weeklyWindowSchema).min(1).max(MAX_WEEKLY_WINDOWS),
      })
      .optional(),
  })
  .refine(
    (schedule) =>
      schedule.startAt === undefined || schedule.endAt === undefined || schedule.startAt < schedule.endAt,
    { error: 'the schedule ends after it starts', path: ['endAt'] },
  )
export type Schedule = z.infer<typeof scheduleSchema>

export const PROPERTY_CONDITION_OPERATORS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'exists',
  'not_exists',
] as const
export const propertyConditionSchema = z.strictObject({
  property: propertyKeySchema,
  operator: z.enum(PROPERTY_CONDITION_OPERATORS),
  value: z.union([z.string().max(MAX_EVENT_PROPERTY_UNITS), numberValueSchema, z.boolean()]).optional(),
})
export type PropertyCondition = z.infer<typeof propertyConditionSchema>

export const triggerSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('immediate') }),
  z.strictObject({ type: z.literal('dwell'), seconds: z.int().min(1).max(3600) }),
  z.strictObject({ type: z.literal('scroll'), percent: z.int().min(1).max(100) }),
  z.strictObject({
    type: z.literal('event'),
    name: customEventNameSchema,
    conditions: z.array(propertyConditionSchema).max(MAX_TRIGGER_CONDITIONS).optional(),
  }),
])
export type Trigger = z.infer<typeof triggerSchema>
export type TriggerType = Trigger['type']
export const triggerTypeSchema = z.enum(['immediate', 'dwell', 'scroll', 'event'])

export const frequencySchema = z.strictObject({
  maxImpressionsTotal: z.int().min(1).max(1000).optional(),
  maxImpressionsPerDay: z.int().min(1).max(100).optional(),
  maxImpressionsPerSession: z.int().min(1).max(100).optional(),
  minIntervalSeconds: z.int().min(1).max(2_592_000).optional(),
  stopAfterClicks: z.int().min(1).max(100).optional(),
  stopAfterDismissals: z.int().min(1).max(100).optional(),
  stopAfterConversion: z.boolean().default(true),
})
export type Frequency = z.infer<typeof frequencySchema>

export const goalSchema = z.strictObject({
  event: eventSelectorSchema,
  window: z.enum(['session', '1d', '7d', '30d']),
})
export type Goal = z.infer<typeof goalSchema>

const variantShape = {
  name: nameSchema(60),
  allocation: basisPointsSchema,
  enabled: z.boolean(),
  content: contentSchema,
}
export const variantSchema = z.strictObject({ id: variantIdSchema, ...variantShape })
export type Variant = z.infer<typeof variantSchema>

export const variantInputSchema = z.strictObject({ id: variantIdSchema.optional(), ...variantShape })
export type VariantInput = z.infer<typeof variantInputSchema>

interface AllocatedVariant {
  id?: string | undefined
  allocation: number
}

function allocationTotal(variants: readonly AllocatedVariant[]): number {
  return variants.reduce((total, variant) => total + variant.allocation, 0)
}

function hasUniqueIds(variants: readonly AllocatedVariant[]): boolean {
  return isUnique(variants.map((variant) => variant.id).filter((id) => id !== undefined))
}

function variantListSchemaOf<V extends z.ZodType<AllocatedVariant>>(variant: V) {
  return z
    .array(variant)
    .min(1)
    .max(MAX_VARIANTS)
    .refine((variants) => allocationTotal(variants) <= MAX_ALLOCATION, {
      error: 'the allocations of all variants sum to at most 10000 basis points',
    })
    .refine(hasUniqueIds, { error: 'variant ids are unique within a campaign' })
}

function definitionSchemaOf<V extends z.ZodType<AllocatedVariant>>(
  variant: V,
  segmentReference: z.ZodType<string>,
) {
  return z.strictObject({
    priority: z.int().min(0).max(1000).default(DEFAULT_PRIORITY),
    coexistence: coexistenceSchema.default('exclusive'),
    targeting: targetingSchemaOf(segmentReference),
    schedule: scheduleSchema,
    trigger: triggerSchema,
    frequency: frequencySchema,
    goal: goalSchema.optional(),
    variants: variantListSchemaOf(variant),
  })
}

export const definitionSchema = definitionSchemaOf(variantSchema, segmentIdSchema)
export type Definition = z.infer<typeof definitionSchema>

export const definitionInputSchema = definitionSchemaOf(variantInputSchema, segmentIdSchema)
export type DefinitionInput = z.infer<typeof definitionInputSchema>

export const bundleDefinitionSchema = definitionSchemaOf(variantInputSchema, segmentRefSchema)
export type BundleDefinition = z.infer<typeof bundleDefinitionSchema>

export const liveInfoSchema = z.strictObject({
  definitionHash: sha256HexSchema,
  experimentRevision: revisionSchema,
  publishedAt: timestampSchema,
  publishedBy: operatorIdSchema,
  approvedBy: operatorIdSchema.optional(),
  solo: z.literal(true).optional(),
})
export type LiveInfo = z.infer<typeof liveInfoSchema>

export const revisionArmSchema = z.strictObject({
  id: variantIdSchema,
  name: nameSchema(60),
  allocation: basisPointsSchema,
  enabled: z.boolean(),
})
export type RevisionArm = z.infer<typeof revisionArmSchema>

export const revisionInfoSchema = z.strictObject({
  revision: revisionSchema,
  startedAt: timestampSchema,
  endedAt: timestampSchema.optional(),
  arms: z.array(revisionArmSchema).min(1).max(MAX_VARIANTS),
  holdout: basisPointsSchema,
  goal: goalSchema.optional(),
})
export type RevisionInfo = z.infer<typeof revisionInfoSchema>

export const CAMPAIGN_WARNING_CODES = ['segment_missing', 'segment_changed', 'content_resanitized'] as const
export const campaignWarningSchema = z.strictObject({
  code: z.enum(CAMPAIGN_WARNING_CODES),
  detail: z.string().max(500),
})
export type CampaignWarning = z.infer<typeof campaignWarningSchema>

export const noteSchema = z.string().trim().min(1).max(500)

export const campaignReviewSchema = z.strictObject({
  submittedBy: operatorIdSchema,
  submittedAt: timestampSchema,
  definitionHash: sha256HexSchema,
  fromStatus: z.enum(['draft', 'paused']),
})
export type CampaignReview = z.infer<typeof campaignReviewSchema>

export const campaignRejectionSchema = z.strictObject({
  by: operatorIdSchema,
  at: timestampSchema,
  note: noteSchema,
})
export type CampaignRejection = z.infer<typeof campaignRejectionSchema>

export const sanitizerInfoSchema = z.strictObject({
  policyVersion: z.int().min(1),
  configHash: sha256HexSchema,
})
export type SanitizerInfo = z.infer<typeof sanitizerInfoSchema>

export const campaignSchema = z.strictObject({
  id: campaignIdSchema,
  name: nameSchema(MAX_NAME_UNITS),
  description: descriptionSchema.optional(),
  status: campaignStatusSchema,
  definition: definitionSchema,
  definitionHash: sha256HexSchema,
  live: liveInfoSchema.optional(),
  revisions: z.array(revisionInfoSchema).max(MAX_REVISIONS),
  editors: z.array(operatorIdSchema).max(MAX_OPERATORS),
  review: campaignReviewSchema.optional(),
  lastRejection: campaignRejectionSchema.optional(),
  sanitizer: sanitizerInfoSchema,
  warnings: z.array(campaignWarningSchema).max(100),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  createdBy: operatorIdSchema,
  updatedBy: operatorIdSchema,
  version: versionSchema,
})
export type Campaign = z.infer<typeof campaignSchema>

export const campaignStateSchema = z.strictObject({
  impressions: countSchema,
  clicks: countSchema,
  dismissals: countSchema,
  converted: z.boolean(),
  lastCadenceAt: timestampSchema.optional(),
  sessionId: sessionIdSchema.optional(),
  sessionImpressions: countSchema,
  dayKey: dayKeySchema.optional(),
  dayImpressions: countSchema,
  revision: revisionSchema,
  arm: armIdSchema,
  exposedAt: timestampSchema,
  lastExposureAt: timestampSchema,
  lastExposureSessionId: sessionIdSchema.optional(),
  lastTokenIat: countSchema,
  clicked: z.boolean(),
  convertedAt: timestampSchema.optional(),
})
export type CampaignState = z.infer<typeof campaignStateSchema>
