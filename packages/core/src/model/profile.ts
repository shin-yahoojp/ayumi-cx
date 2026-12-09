import { z } from 'zod'
import { campaignStateSchema } from './campaign.js'
import { BUILT_IN_EVENT_KEY_SOURCE, CUSTOM_EVENT_KEY_SOURCE } from './events.js'
import { ID_PREFIXES, prefixedIdPattern, profileIdSchema, visitorIdSchema } from './ids.js'
import { DAY_KEY_PATTERN, MAX_PROFILE_PROPERTIES, RING_KEY_UNITS } from './limits.js'
import { safeRecord } from './maps.js'
import { platformSchema } from './primitives.js'
import {
  countSchema,
  dayKeySchema,
  profilePropertiesSchema,
  propertyKeySchema,
  timestampSchema,
} from './values.js'

const EVENT_KEY_PATTERN = new RegExp(`^(?:${BUILT_IN_EVENT_KEY_SOURCE}|${CUSTOM_EVENT_KEY_SOURCE})$`)
const CAMPAIGN_KEY_PATTERN = prefixedIdPattern(ID_PREFIXES.campaign)
const PUSH_CAMPAIGN_KEY_PATTERN = prefixedIdPattern(ID_PREFIXES.pushCampaign)
const RING_KEY_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${RING_KEY_UNITS}}$`)

export const MAX_PROFILE_COUNTERS = 50
export const MAX_PROFILE_CAMPAIGNS = 50
export const MAX_COUNTER_DAYS = 31
export const MAX_RECENT_EVENT_IDS = 64
export const MAX_MERGED_VISITORS = 8
export const MAX_PROFILE_PUSH_OPENS = 50

export const eventKeySchema = z.string().regex(EVENT_KEY_PATTERN)
export const ringKeySchema = z.string().regex(RING_KEY_PATTERN)

export const eventCounterSchema = z.strictObject({
  total: countSchema,
  days: safeRecord(countSchema, { keyPattern: DAY_KEY_PATTERN, maxKeys: MAX_COUNTER_DAYS }),
  lastDay: dayKeySchema,
})
export type EventCounter = z.infer<typeof eventCounterSchema>

export const profileKindSchema = z.enum(['anonymous', 'identified'])
export type ProfileKind = z.infer<typeof profileKindSchema>

export const profileSchema = z
  .strictObject({
    id: profileIdSchema,
    kind: profileKindSchema,
    properties: profilePropertiesSchema,
    serverKeys: z.array(propertyKeySchema).max(MAX_PROFILE_PROPERTIES),
    firstSeenAt: timestampSchema,
    lastSeenAt: timestampSchema,
    previousSeenAt: timestampSchema.optional(),
    sessionCount: countSchema,
    platforms: z.array(platformSchema).max(platformSchema.options.length),
    counters: safeRecord(eventCounterSchema, {
      keyPattern: EVENT_KEY_PATTERN,
      maxKeys: MAX_PROFILE_COUNTERS,
    }),
    campaigns: safeRecord(campaignStateSchema, {
      keyPattern: CAMPAIGN_KEY_PATTERN,
      maxKeys: MAX_PROFILE_CAMPAIGNS,
    }),
    recentEventIds: z.array(ringKeySchema).max(MAX_RECENT_EVENT_IDS),
    mergedVisitors: z.array(visitorIdSchema).max(MAX_MERGED_VISITORS),
    pushOpens: safeRecord(timestampSchema, {
      keyPattern: PUSH_CAMPAIGN_KEY_PATTERN,
      maxKeys: MAX_PROFILE_PUSH_OPENS,
    }).optional(),
  })
  .refine((profile) => profile.id.startsWith('u:') === (profile.kind === 'identified'), {
    error: 'the kind of a profile follows from its id',
    path: ['kind'],
  })
export type Profile = z.infer<typeof profileSchema>

export const profileLinkSchema = z.strictObject({
  kind: z.literal('link'),
  linkedTo: profileIdSchema.refine((id) => id.startsWith('u:'), {
    error: 'a link points to an identified profile',
  }),
  pending: profileSchema.optional(),
})
export type ProfileLink = z.infer<typeof profileLinkSchema>

export const profileRecordSchema = z.union([profileSchema, profileLinkSchema])
export type ProfileRecord = z.infer<typeof profileRecordSchema>

export const deviceRecordSchema = z.strictObject({
  visitorId: visitorIdSchema,
  linkedAt: timestampSchema,
  merged: z.boolean(),
})
export type DeviceRecord = z.infer<typeof deviceRecordSchema>
