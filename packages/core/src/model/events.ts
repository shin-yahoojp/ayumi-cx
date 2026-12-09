import { z } from 'zod'
import { clientIdSchema, eventIdSchema, segmentIdSchema, sessionIdSchema, visitorIdSchema } from './ids.js'
import {
  CUSTOM_EVENT_NAME_PATTERN,
  MAX_CLICK_LABEL_UNITS,
  MAX_MATCH_SEGMENTS,
  MAX_MATCH_SUBJECTS,
  MAX_PROOF_UNITS,
  MAX_PUBLIC_EVENTS,
  MAX_SERVER_EVENTS,
  MAX_SERVER_EVENTS_PER_SUBJECT,
  MAX_TOKEN_UNITS,
} from './limits.js'
import { platformSchema } from './primitives.js'
import {
  REASON_RESERVED_NAME,
  countSchema,
  customEventNameSchema,
  deviceTypeSchema,
  eventTimestampSchema,
  httpUrlSchema,
  pageTitleSchema,
  profileInputSchema,
  propertiesSchema,
  screenNameSchema,
  timestampSchema,
  timezoneSchema,
  userIdSchema,
} from './values.js'
import { hasControlCharacter } from '../conventions/text.js'

const LOCALE_PATTERN = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/
export const CLIENT_VERSION_PATTERN = /^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(?:[-+][0-9A-Za-z.+-]{1,40})?$/
const PREVIEW_CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{10}$/

export const MAX_DWELL_MS = 86_400_000

export const EVENT_TYPES = [
  'session_start',
  'page_view',
  'page_leave',
  'screen_view',
  'screen_leave',
  'app_foreground',
  'app_background',
  'user_link',
  'profile_set',
  'custom',
  'campaign_exposure',
  'campaign_impression',
  'campaign_click',
  'campaign_dismiss',
  'push_open',
] as const
export const eventTypeSchema = z.enum(EVENT_TYPES)
export const BUILT_IN_EVENT_KEY_SOURCE = EVENT_TYPES.filter((type) => type !== 'custom').join('|')
export const CUSTOM_EVENT_KEY_SOURCE = `custom:${CUSTOM_EVENT_NAME_PATTERN.source.slice(1, -1)}`
export type EventType = z.infer<typeof eventTypeSchema>

export const RENDER_ERRORS = ['unsupported', 'load_failed', 'timeout', 'occupied'] as const
export const renderErrorSchema = z.enum(RENDER_ERRORS)
export type RenderError = z.infer<typeof renderErrorSchema>

export const dismissReasonSchema = z.enum(['user', 'navigation'])
export type DismissReason = z.infer<typeof dismissReasonSchema>

export const pageContextSchema = z.object({
  url: httpUrlSchema,
  title: pageTitleSchema.optional().catch(undefined),
  referrer: httpUrlSchema.optional().catch(undefined),
})
export type PageContext = z.infer<typeof pageContextSchema>

export const screenContextSchema = z.object({ name: screenNameSchema })
export type ScreenContext = z.infer<typeof screenContextSchema>

export const strictPageContextSchema = z.strictObject({
  url: httpUrlSchema,
  title: pageTitleSchema.optional(),
  referrer: httpUrlSchema.optional(),
})
export const strictScreenContextSchema = z.strictObject({ name: screenNameSchema })

export const dwellMsSchema = z.int().min(0).max(MAX_DWELL_MS)
export const scrollPercentSchema = z.int().min(0).max(100)
export const decisionTokenSchema = z.string().min(1).max(MAX_TOKEN_UNITS)
export const identityProofSchema = z.string().min(1).max(MAX_PROOF_UNITS)
export const clickLabelSchema = z
  .string()
  .max(MAX_CLICK_LABEL_UNITS)
  .refine((label) => !hasControlCharacter(label), { error: 'control characters are not allowed' })

const clientEventBase = { id: eventIdSchema, timestamp: eventTimestampSchema, sessionId: sessionIdSchema }

export const clientEventSchema = z.discriminatedUnion('type', [
  z.object({ ...clientEventBase, type: z.literal('session_start') }),
  z.object({ ...clientEventBase, type: z.literal('page_view'), page: pageContextSchema }),
  z.object({
    ...clientEventBase,
    type: z.literal('page_leave'),
    page: pageContextSchema,
    dwellMs: dwellMsSchema,
    maxScrollPercent: scrollPercentSchema.optional(),
  }),
  z.object({ ...clientEventBase, type: z.literal('screen_view'), screen: screenContextSchema }),
  z.object({
    ...clientEventBase,
    type: z.literal('screen_leave'),
    screen: screenContextSchema,
    dwellMs: dwellMsSchema,
  }),
  z.object({ ...clientEventBase, type: z.literal('app_foreground') }),
  z.object({ ...clientEventBase, type: z.literal('app_background') }),
  z.object({
    ...clientEventBase,
    type: z.literal('user_link'),
    userId: userIdSchema,
    proof: identityProofSchema.optional(),
    profile: profileInputSchema.optional(),
  }),
  z.object({ ...clientEventBase, type: z.literal('profile_set'), profile: profileInputSchema }),
  z.object({
    ...clientEventBase,
    type: z.literal('custom'),
    name: customEventNameSchema,
    properties: propertiesSchema.optional(),
  }),
  z.object({
    ...clientEventBase,
    type: z.literal('campaign_exposure'),
    token: decisionTokenSchema,
    renderError: renderErrorSchema.optional(),
  }),
  z.object({ ...clientEventBase, type: z.literal('campaign_impression'), token: decisionTokenSchema }),
  z.object({
    ...clientEventBase,
    type: z.literal('campaign_click'),
    token: decisionTokenSchema,
    label: clickLabelSchema.optional(),
  }),
  z.object({
    ...clientEventBase,
    type: z.literal('campaign_dismiss'),
    token: decisionTokenSchema,
    reason: dismissReasonSchema,
  }),
  z.object({ ...clientEventBase, type: z.literal('push_open'), token: decisionTokenSchema }),
])
export type ClientEvent = z.infer<typeof clientEventSchema>

export const EVENT_REJECTION_REASONS = [
  'invalid_event',
  'invalid_property',
  'reserved_name',
  'timestamp_out_of_range',
  'invalid_token',
  'invalid_proof',
] as const
export type EventRejectionReason = (typeof EVENT_REJECTION_REASONS)[number]

export const EVENT_WARNING_REASONS = ['pii_property', 'server_owned_property'] as const
export type EventWarningReason = (typeof EVENT_WARNING_REASONS)[number]

export type SchemaRejectionReason = Extract<
  EventRejectionReason,
  'invalid_event' | 'invalid_property' | 'reserved_name'
>

const PROPERTY_MAP_FIELDS: readonly PropertyKey[] = ['properties', 'profile']

function isReservedNameIssue(issue: z.core.$ZodIssue): boolean {
  return issue.code === 'custom' && issue.params?.reason === REASON_RESERVED_NAME
}

export function eventRejectionReason(error: z.ZodError): SchemaRejectionReason {
  const issues = error.issues
  if (issues.every((issue) => PROPERTY_MAP_FIELDS.includes(issue.path[0] ?? ''))) return 'invalid_property'
  if (issues.every(isReservedNameIssue)) return 'reserved_name'
  return 'invalid_event'
}

function withoutUndefined<T extends Record<string, unknown>>(value: T): T {
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) result[key] = item
  }
  return result as T
}

const localeSchema = z.string().min(1).max(35).regex(LOCALE_PATTERN)
const deviceVersionSchema = z
  .string()
  .min(1)
  .max(32)
  .refine((version) => !hasControlCharacter(version), { error: 'control characters are not allowed' })

export const deviceSchema = z
  .object({
    locale: localeSchema.optional().catch(undefined),
    timezone: timezoneSchema.optional().catch(undefined),
    deviceType: deviceTypeSchema.optional().catch(undefined),
    appVersion: deviceVersionSchema.optional().catch(undefined),
    osVersion: deviceVersionSchema.optional().catch(undefined),
  })
  .transform(withoutUndefined)
export type Device = z.infer<typeof deviceSchema>

export const storedDeviceSchema = z.strictObject({
  locale: localeSchema.optional(),
  timezone: timezoneSchema.optional(),
  deviceType: deviceTypeSchema.optional(),
  appVersion: deviceVersionSchema.optional(),
  osVersion: deviceVersionSchema.optional(),
})

export const clientVersionSchema = z.string().max(64).regex(CLIENT_VERSION_PATTERN)
export const previewCodeSchema = z.string().regex(PREVIEW_CODE_PATTERN)

const envelopeShape = {
  clientKey: z.string().min(1).max(128),
  visitorId: visitorIdSchema,
  platform: platformSchema,
  clientVersion: clientVersionSchema,
  clientTime: timestampSchema,
  device: deviceSchema.optional().catch(undefined),
  previewCode: previewCodeSchema.optional(),
}

export const envelopeSchema = z.object({
  ...envelopeShape,
  events: z.array(z.unknown()).min(1).max(MAX_PUBLIC_EVENTS),
})
export type Envelope = z.infer<typeof envelopeSchema>

export const locationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page'), page: pageContextSchema }),
  z.object({ kind: z.literal('screen'), screen: screenContextSchema }),
])
export type Location = z.infer<typeof locationSchema>

export const strictLocationSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('page'), page: strictPageContextSchema }),
  z.strictObject({ kind: z.literal('screen'), screen: strictScreenContextSchema }),
])

export const decideRequestSchema = z.object({
  ...envelopeShape,
  events: z.array(z.unknown()).max(MAX_PUBLIC_EVENTS),
  sessionId: sessionIdSchema,
  location: locationSchema,
})
export type DecideRequest = z.infer<typeof decideRequestSchema>

export const eventIssueSchema = z.strictObject({
  id: z.string().max(64),
  reason: z.string().min(1).max(64),
})
export type EventIssue = z.infer<typeof eventIssueSchema>

export const ingestResultSchema = z.strictObject({
  accepted: countSchema,
  rejected: z.array(eventIssueSchema).max(MAX_SERVER_EVENTS),
  warnings: z.array(eventIssueSchema).max(MAX_SERVER_EVENTS * 2),
})
export type IngestResult = z.infer<typeof ingestResultSchema>

export const visitorSubjectSchema = z.strictObject({ visitorId: visitorIdSchema })
export const userSubjectSchema = z.strictObject({ userId: userIdSchema })
export const subjectSchema = z.union([visitorSubjectSchema, userSubjectSchema])
export type Subject = z.infer<typeof subjectSchema>

const serverEventBase = { id: clientIdSchema, timestamp: eventTimestampSchema }

export const serverEventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...serverEventBase,
    type: z.literal('custom'),
    subject: subjectSchema,
    name: customEventNameSchema,
    properties: propertiesSchema.optional(),
  }),
  z.strictObject({
    ...serverEventBase,
    type: z.literal('profile_set'),
    subject: subjectSchema,
    profile: profileInputSchema,
  }),
  z.strictObject({
    ...serverEventBase,
    type: z.literal('user_link'),
    subject: visitorSubjectSchema,
    userId: userIdSchema,
    profile: profileInputSchema.optional(),
  }),
])
export type ServerEvent = z.infer<typeof serverEventSchema>

export const serverEventsRequestSchema = z.strictObject({
  events: z.array(z.unknown()).min(1).max(MAX_SERVER_EVENTS),
})
export type ServerEventsRequest = z.infer<typeof serverEventsRequestSchema>

export const segmentMatchRequestSchema = z.strictObject({
  segments: z
    .array(segmentIdSchema)
    .min(1)
    .max(MAX_MATCH_SEGMENTS)
    .refine((ids) => new Set(ids).size === ids.length, { error: 'a segment may be listed once' }),
  subjects: z.array(subjectSchema).min(1).max(MAX_MATCH_SUBJECTS),
})
export type SegmentMatchRequest = z.infer<typeof segmentMatchRequestSchema>

export const segmentMatchSchema = z.strictObject({
  known: z.boolean(),
  matched: z.array(segmentIdSchema).max(MAX_MATCH_SEGMENTS),
})
export type SegmentMatch = z.infer<typeof segmentMatchSchema>

export const segmentMatchResponseSchema = z.strictObject({
  results: z.array(segmentMatchSchema).max(MAX_MATCH_SUBJECTS),
})
export type SegmentMatchResponse = z.infer<typeof segmentMatchResponseSchema>

export function subjectKey(subject: Subject): string {
  return 'visitorId' in subject ? `v:${subject.visitorId}` : `u:${subject.userId}`
}

export function exceedsSubjectLimit(events: readonly ServerEvent[]): boolean {
  const counts = new Map<string, number>()
  for (const event of events) {
    const key = subjectKey(event.subject)
    const count = (counts.get(key) ?? 0) + 1
    if (count > MAX_SERVER_EVENTS_PER_SUBJECT) return true
    counts.set(key, count)
  }
  return false
}
