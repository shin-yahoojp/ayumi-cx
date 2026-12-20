import { z } from 'zod'
import {
  MAX_REVISIONS,
  MAX_VARIANTS,
  campaignStatusSchema,
  revisionInfoSchema,
  revisionSchema,
} from './campaign.js'
import {
  BUILT_IN_EVENT_KEY_SOURCE,
  CUSTOM_EVENT_KEY_SOURCE,
  EVENT_TYPES,
  MAX_DWELL_MS,
  clickLabelSchema,
  clientVersionSchema,
  dismissReasonSchema,
  eventTypeSchema,
  storedDeviceSchema,
} from './events.js'
import {
  HOLDOUT_ARM,
  ID_PREFIXES,
  armIdSchema,
  campaignIdSchema,
  clientIdSchema,
  prefixedIdPattern,
  profileIdSchema,
  sessionIdSchema,
  visitorIdSchema,
} from './ids.js'
import { CUSTOM_EVENT_NAME_PATTERN, MAX_NAME_UNITS, ULID_SOURCE } from './limits.js'
import { safeRecord } from './maps.js'
import { platformSchema } from './primitives.js'
import {
  MAX_STORED_URL_UNITS,
  basisPointsSchema,
  countSchema,
  customEventNameSchema,
  dateSchema,
  dayKeySchema,
  eventTimestampSchema,
  nameSchema,
  profilePropertiesSchema,
  storedPropertiesSchema,
  storedScreenNameSchema,
  storedTitleSchema,
  storedUrlSchema,
  timestampSchema,
  timezoneSchema,
} from './values.js'

const REPORT_EVENT_KEY_PATTERN = new RegExp(
  `^(?:${BUILT_IN_EVENT_KEY_SOURCE}|custom:_other|${CUSTOM_EVENT_KEY_SOURCE})$`,
)
const ARM_KEY_PATTERN = new RegExp(`^(?:${HOLDOUT_ARM}|${ID_PREFIXES.variant}_${ULID_SOURCE})$`)
const TOP_EVENT_NAME_PATTERN = new RegExp(`^(?:_other|${CUSTOM_EVENT_NAME_PATTERN.source.slice(1, -1)})$`)

export const MAX_REPORT_DAYS = 93
export const MAX_TOP_CUSTOM_EVENTS = 20
export const MAX_EVENT_NAMES = 500
export const OTHER_CUSTOM_EVENT_KEY = 'custom:_other'

export const armCountersSchema = z.strictObject({
  exposures: countSchema,
  impressions: countSchema,
  clicks: countSchema,
  dismissals: countSchema,
  conversions: countSchema,
  exposedProfiles: countSchema,
  clickedProfiles: countSchema,
})
export type ArmCounters = z.infer<typeof armCountersSchema>

const proportionSchema = z.number().min(0).max(1)

export const rateSchema = z.strictObject({
  value: proportionSchema,
  low: proportionSchema,
  high: proportionSchema,
})
export type Rate = z.infer<typeof rateSchema>

export const overviewDaySchema = z.strictObject({
  day: dayKeySchema,
  events: countSchema,
  activeProfiles: countSchema,
  newProfiles: countSchema,
  sessions: countSchema,
  byEvent: safeRecord(countSchema, {
    keyPattern: REPORT_EVENT_KEY_PATTERN,
    maxKeys: EVENT_TYPES.length + MAX_EVENT_NAMES,
  }),
})
export type OverviewDay = z.infer<typeof overviewDaySchema>

export const overviewResponseSchema = z.strictObject({
  from: dateSchema,
  to: dateSchema,
  timezone: timezoneSchema,
  days: z.array(overviewDaySchema).max(MAX_REPORT_DAYS),
  topCustomEvents: z
    .array(z.strictObject({ name: z.string().regex(TOP_EVENT_NAME_PATTERN), count: countSchema }))
    .max(MAX_TOP_CUSTOM_EVENTS),
})
export type OverviewResponse = z.infer<typeof overviewResponseSchema>

export const campaignReportRowSchema = z.strictObject({
  campaignId: campaignIdSchema,
  name: nameSchema(MAX_NAME_UNITS),
  status: campaignStatusSchema,
  revision: revisionSchema,
  startedAt: timestampSchema,
  variants: armCountersSchema,
  holdout: armCountersSchema,
  holdoutBasisPoints: basisPointsSchema,
})
export type CampaignReportRow = z.infer<typeof campaignReportRowSchema>

export const reportMetricSchema = z.enum(['conversion', 'click'])
export type ReportMetric = z.infer<typeof reportMetricSchema>

export const campaignReportArmSchema = z.strictObject({
  arm: armIdSchema,
  name: nameSchema(60),
  kind: z.enum(['variant', 'holdout']),
  allocation: basisPointsSchema,
  totals: armCountersSchema,
  clickRate: rateSchema.nullable(),
  conversionRate: rateSchema.nullable(),
  lift: z.number().nullable(),
  pValue: proportionSchema.nullable(),
  significant: z.boolean(),
})
export type CampaignReportArm = z.infer<typeof campaignReportArmSchema>

export const campaignReportDaySchema = z.strictObject({
  day: dayKeySchema,
  arms: safeRecord(armCountersSchema, { keyPattern: ARM_KEY_PATTERN, maxKeys: MAX_VARIANTS + 1 }),
})
export type CampaignReportDay = z.infer<typeof campaignReportDaySchema>

export const campaignReportSchema = z.strictObject({
  campaignId: campaignIdSchema,
  name: nameSchema(MAX_NAME_UNITS),
  revisions: z.array(revisionInfoSchema).max(MAX_REVISIONS),
  revision: revisionSchema,
  metric: reportMetricSchema,
  baseline: armIdSchema.nullable(),
  arms: z.array(campaignReportArmSchema).max(MAX_VARIANTS + 1),
  daily: z.array(campaignReportDaySchema).max(MAX_REPORT_DAYS),
})
export type CampaignReport = z.infer<typeof campaignReportSchema>

export const storedPageSchema = z.strictObject({
  url: storedUrlSchema,
  path: z.string().min(1).max(MAX_STORED_URL_UNITS),
  title: storedTitleSchema.optional(),
  referrer: storedUrlSchema.optional(),
})
export type StoredPage = z.infer<typeof storedPageSchema>

export const storedCampaignEventSchema = z.strictObject({
  campaignId: campaignIdSchema,
  arm: armIdSchema,
  revision: revisionSchema,
  label: clickLabelSchema.optional(),
  reason: dismissReasonSchema.optional(),
  renderError: z.string().min(1).max(32).optional(),
  applied: z.boolean(),
})
export type StoredCampaignEvent = z.infer<typeof storedCampaignEventSchema>

export const storedPushEventSchema = z.strictObject({
  campaignId: z.string().regex(prefixedIdPattern(ID_PREFIXES.pushCampaign)),
  applied: z.boolean(),
})
export type StoredPushEvent = z.infer<typeof storedPushEventSchema>

export const storedPlatformSchema = z.union([platformSchema, z.literal('server')])
export type StoredPlatform = z.infer<typeof storedPlatformSchema>

export const eventSourceSchema = z.enum(['client', 'server'])
export type EventSource = z.infer<typeof eventSourceSchema>

export const storedEventSchema = z
  .strictObject({
    id: clientIdSchema,
    type: eventTypeSchema,
    name: customEventNameSchema.optional(),
    timestamp: eventTimestampSchema,
    occurredAt: timestampSchema,
    receivedAt: timestampSchema,
    profileId: profileIdSchema,
    visitorId: visitorIdSchema.optional(),
    sessionId: sessionIdSchema.optional(),
    platform: storedPlatformSchema,
    source: eventSourceSchema,
    page: storedPageSchema.optional(),
    screen: z.strictObject({ name: storedScreenNameSchema }).optional(),
    dwellMs: z.int().min(0).max(MAX_DWELL_MS).optional(),
    maxScrollPercent: z.int().min(0).max(100).optional(),
    properties: storedPropertiesSchema.optional(),
    profile: profilePropertiesSchema.optional(),
    campaign: storedCampaignEventSchema.optional(),
    device: storedDeviceSchema.optional(),
    preview: z.literal(true).optional(),
    push: storedPushEventSchema.optional(),
  })
  .refine((event) => (event.type === 'custom') === (event.name !== undefined), {
    error: 'a name is stored for custom events only',
    path: ['name'],
  })
  .refine((event) => (event.source === 'server') === (event.platform === 'server'), {
    error: 'the platform "server" belongs to server ingestion',
    path: ['platform'],
  })
export type StoredEvent = z.infer<typeof storedEventSchema>

export const MAX_EXPORT_MISSED_RANGES = 10
export const MAX_EXPORT_LOCATION_UNITS = 1024

export const exportRangeSchema = z.strictObject({ from: timestampSchema, to: timestampSchema })
export type ExportRange = z.infer<typeof exportRangeSchema>

export const exportProblemSchema = z.enum(['erasure_backlog'])
export type ExportProblem = z.infer<typeof exportProblemSchema>

export const exportStatusSchema = z.strictObject({
  configured: z.boolean(),
  retentionDays: z.int().min(1).max(3650).optional(),
  location: z.string().min(1).max(MAX_EXPORT_LOCATION_UNITS).optional(),
  startedAt: timestampSchema.optional(),
  exportedThrough: timestampSchema.optional(),
  lastRunAt: timestampSchema.optional(),
  lastRunRows: countSchema.optional(),
  missed: z.array(exportRangeSchema).max(MAX_EXPORT_MISSED_RANGES),
  missedErasures: z.array(exportRangeSchema).max(MAX_EXPORT_MISSED_RANGES),
  problem: exportProblemSchema.optional(),
})
export type ExportStatus = z.infer<typeof exportStatusSchema>

export const eventNameSourceSchema = z.enum(['referenced', 'server', 'observed'])
export type EventNameSource = z.infer<typeof eventNameSourceSchema>

export const eventNameSchema = z.strictObject({
  name: customEventNameSchema,
  source: eventNameSourceSchema,
  firstSeenAt: timestampSchema,
})
export type EventName = z.infer<typeof eventNameSchema>

export const platformStatusSchema = z.strictObject({
  lastAcceptedAt: timestampSchema.optional(),
  clientVersion: clientVersionSchema.optional(),
  lastRejectedAt: timestampSchema.optional(),
  lastRejectionReason: z.string().min(1).max(64).optional(),
})
export type PlatformStatus = z.infer<typeof platformStatusSchema>

export const installationStatusSchema = z.strictObject({
  platforms: z.strictObject({
    web: platformStatusSchema.optional(),
    ios: platformStatusSchema.optional(),
    android: platformStatusSchema.optional(),
  }),
  firstCampaignPublished: z.boolean(),
})
export type InstallationStatus = z.infer<typeof installationStatusSchema>
