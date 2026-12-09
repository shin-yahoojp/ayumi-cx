import { z } from 'zod'
import { rateSchema } from './analytics.js'
import { campaignRejectionSchema } from './campaign.js'
import { pageSchema } from './http.js'
import { ID_PREFIXES, operatorIdSchema, prefixedIdPattern, segmentIdSchema, visitorIdSchema } from './ids.js'
import { MAX_NAME_UNITS } from './limits.js'
import { ruleGroupSchema } from './rules.js'
import { safeRecord } from './maps.js'
import {
  countSchema,
  dayKeySchema,
  descriptionSchema,
  nameSchema,
  sha256HexSchema,
  timestampSchema,
  versionSchema,
} from './values.js'

export const PUSH_TOKEN_PATTERN = /^[A-Za-z0-9_.:-]{32,4096}$/
export const PUSH_PROJECT_ID_PATTERN = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/
export const MAX_PUSH_TITLE_UNITS = 80
export const MAX_PUSH_BODY_UNITS = 480
export const MAX_PUSH_BODY_LINE_BREAKS = 4
export const MAX_PUSH_LINK_UNITS = 512
export const MAX_PUSH_SEGMENTS = 10
export const MAX_PUSH_CAMPAIGNS = 500
export const MAX_PUSH_CAMPAIGN_BYTES = 65_536
export const MAX_PUSH_OPENS = 50
export const MAX_PUSH_DAILY_OPENS = 31
export const MAX_PUSH_TESTS_LISTED = 20
export const PUSH_DEVICE_TTL_MS = 60 * 86_400_000
export const PUSH_DEFAULT_FREQUENCY = { maxMessages: 1, windowHours: 24 } as const

export const PUSH_PLATFORMS = ['ios', 'android'] as const
export const pushPlatformSchema = z.enum(PUSH_PLATFORMS)
export type PushPlatform = z.infer<typeof pushPlatformSchema>

export const pushCampaignIdSchema = z.string().regex(prefixedIdPattern(ID_PREFIXES.pushCampaign))
export const pushTestIdSchema = z.string().regex(prefixedIdPattern(ID_PREFIXES.pushTest))
export const pushTokenSchema = z.string().regex(PUSH_TOKEN_PATTERN)

export const pushDeviceRequestSchema = z.object({
  clientKey: z.string().min(1).max(128),
  visitorId: visitorIdSchema,
  platform: pushPlatformSchema,
  token: pushTokenSchema.nullable(),
})
export type PushDeviceRequest = z.infer<typeof pushDeviceRequestSchema>

function isUnique(items: readonly unknown[]): boolean {
  return new Set(items).size === items.length
}

const pushSegmentListSchema = z
  .array(segmentIdSchema)
  .max(MAX_PUSH_SEGMENTS)
  .refine(isUnique, { error: 'a segment may be listed once' })

export const pushContentSchema = z.strictObject({
  title: z.string().max(MAX_PUSH_TITLE_UNITS * 4),
  body: z.string().max(MAX_PUSH_BODY_UNITS * 4),
  link: z
    .string()
    .max(MAX_PUSH_LINK_UNITS * 4)
    .optional(),
})
export type PushContent = z.infer<typeof pushContentSchema>

export const pushFrequencySchema = z.strictObject({
  maxMessages: z.int().min(1).max(20),
  windowHours: z.int().min(1).max(168),
})

export const pushDefinitionSchema = z.strictObject({
  platforms: z.array(pushPlatformSchema).min(1).max(2).refine(isUnique, {
    error: 'a platform may be listed once',
  }),
  audience: z.enum(['all', 'anonymous', 'identified']),
  segments: z.strictObject({
    include: pushSegmentListSchema,
    includeMode: z.enum(['any', 'all']),
    exclude: pushSegmentListSchema,
  }),
  content: pushContentSchema,
  sendAt: timestampSchema.nullable(),
  frequency: pushFrequencySchema,
})
export type PushDefinition = z.infer<typeof pushDefinitionSchema>

export const PUSH_CAMPAIGN_STATUSES = [
  'draft',
  'in_review',
  'scheduled',
  'sending',
  'sent',
  'stopped',
  'failed',
  'archived',
] as const
export const pushCampaignStatusSchema = z.enum(PUSH_CAMPAIGN_STATUSES)
export type PushCampaignStatus = z.infer<typeof pushCampaignStatusSchema>

export const pushFailureReasonSchema = z.enum([
  'not_configured',
  'not_authorized',
  'invalid_message',
  'too_late',
])
export type PushFailureReason = z.infer<typeof pushFailureReasonSchema>

export const pushApprovalSchema = z.strictObject({
  definition: pushDefinitionSchema,
  segments: safeRecord(ruleGroupSchema, {
    keyPattern: prefixedIdPattern(ID_PREFIXES.segment),
    maxKeys: MAX_PUSH_SEGMENTS * 2,
  }),
  definitionHash: sha256HexSchema,
  publishedAt: timestampSchema,
  publishedBy: operatorIdSchema,
  approvedBy: operatorIdSchema.optional(),
  solo: z.literal(true).optional(),
})
export type PushApproval = z.infer<typeof pushApprovalSchema>

export const pushSendSchema = z.strictObject({
  dueAt: timestampSchema,
  startedAt: timestampSchema.optional(),
  finishedAt: timestampSchema.optional(),
  failureReason: pushFailureReasonSchema.optional(),
})

export const pushReviewSchema = z.strictObject({
  submittedBy: operatorIdSchema,
  submittedAt: timestampSchema,
  definitionHash: sha256HexSchema,
})

export const pushCampaignSchema = z.strictObject({
  id: pushCampaignIdSchema,
  name: nameSchema(MAX_NAME_UNITS),
  description: descriptionSchema.optional(),
  status: pushCampaignStatusSchema,
  definition: pushDefinitionSchema,
  definitionHash: sha256HexSchema,
  approved: pushApprovalSchema.optional(),
  editors: z.array(operatorIdSchema).max(200),
  review: pushReviewSchema.optional(),
  lastRejection: campaignRejectionSchema.optional(),
  send: pushSendSchema.optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  createdBy: operatorIdSchema,
  updatedBy: operatorIdSchema,
  version: versionSchema,
})
export type PushCampaign = z.infer<typeof pushCampaignSchema>

export const pushCampaignInputSchema = z.strictObject({
  name: nameSchema(MAX_NAME_UNITS),
  description: descriptionSchema.optional(),
  definition: pushDefinitionSchema,
  version: versionSchema.optional(),
})
export type PushCampaignInput = z.infer<typeof pushCampaignInputSchema>

export const pushCampaignSummarySchema = z.strictObject({
  id: pushCampaignIdSchema,
  name: nameSchema(MAX_NAME_UNITS),
  description: descriptionSchema.optional(),
  status: pushCampaignStatusSchema,
  platforms: z.array(pushPlatformSchema).min(1).max(2),
  dueAt: timestampSchema.optional(),
  sentCount: countSchema.optional(),
  openedCount: countSchema.optional(),
  review: pushReviewSchema.optional(),
  updatedAt: timestampSchema,
  updatedBy: operatorIdSchema,
  version: versionSchema,
})
export type PushCampaignSummary = z.infer<typeof pushCampaignSummarySchema>

export const pushCampaignSummaryPageSchema = pageSchema(pushCampaignSummarySchema)
export type PushCampaignSummaryPage = z.infer<typeof pushCampaignSummaryPageSchema>

export const PUSH_COUNTERS = [
  'examined',
  'matched',
  'capped',
  'sent',
  'failed',
  'removed',
  'unknown',
  'opened',
] as const
export const PUSH_SEND_COUNTERS = PUSH_COUNTERS.filter((name) => name !== 'opened')

export const pushCountersSchema = z.strictObject({
  examined: countSchema,
  matched: countSchema,
  capped: countSchema,
  sent: countSchema,
  failed: countSchema,
  removed: countSchema,
  unknown: countSchema,
  opened: countSchema,
})
export type PushCounters = z.infer<typeof pushCountersSchema>

export const pushReportSchema = z.strictObject({
  pushCampaignId: pushCampaignIdSchema,
  name: nameSchema(MAX_NAME_UNITS),
  status: pushCampaignStatusSchema,
  send: pushSendSchema.optional(),
  platforms: z.strictObject({ ios: pushCountersSchema.optional(), android: pushCountersSchema.optional() }),
  totals: pushCountersSchema,
  openRate: rateSchema.nullable(),
  dailyOpens: z.array(z.strictObject({ day: dayKeySchema, opened: countSchema })).max(MAX_PUSH_DAILY_OPENS),
})
export type PushReport = z.infer<typeof pushReportSchema>

export const pushStatusSchema = z.strictObject({
  devices: z.strictObject({ ios: countSchema, android: countSchema }),
  today: z.strictObject({ day: dayKeySchema, examined: countSchema, limit: countSchema }),
  heartbeatAt: timestampSchema.optional(),
})
export type PushStatus = z.infer<typeof pushStatusSchema>

export const pushTestStatusSchema = z.enum(['queued', 'sent', 'not_sent', 'unknown'])
export type PushTestStatus = z.infer<typeof pushTestStatusSchema>

export const pushTestSchema = z.strictObject({
  id: pushTestIdSchema,
  pushCampaignId: pushCampaignIdSchema,
  platform: pushPlatformSchema,
  status: pushTestStatusSchema,
  requestedAt: timestampSchema,
  requestedBy: operatorIdSchema,
  finishedAt: timestampSchema.optional(),
})
export type PushTest = z.infer<typeof pushTestSchema>

export const pushTestRequestSchema = z.strictObject({ visitorId: visitorIdSchema })
export type PushTestRequest = z.infer<typeof pushTestRequestSchema>

export const pushTestListSchema = z.strictObject({
  tests: z.array(pushTestSchema).max(MAX_PUSH_TESTS_LISTED),
})

export const pushOpensSchema = safeRecord(timestampSchema, {
  keyPattern: prefixedIdPattern(ID_PREFIXES.pushCampaign),
  maxKeys: MAX_PUSH_OPENS,
})

export const pushSettingsSchema = z.strictObject({
  configured: z.boolean(),
  projectId: z.string().regex(PUSH_PROJECT_ID_PATTERN).optional(),
  credentials: z.enum(['gcp', 'aws', 'azure']).optional(),
  tickMinutes: z.int().min(1).max(15),
  dailyLimit: z.int().min(0).max(1_000_000),
  maxDevices: z.int().min(1).max(1_000_000),
})
export type PushSettings = z.infer<typeof pushSettingsSchema>

export const pushExportDeviceSchema = z.strictObject({
  platform: pushPlatformSchema,
  registeredAt: timestampSchema,
  expiresAt: timestampSchema,
})
