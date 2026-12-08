import { z } from 'zod'
import {
  CUSTOM_EVENT_NAME_PATTERN,
  DAY_KEY_PATTERN,
  MAX_EVENT_PROPERTIES,
  MAX_EVENT_PROPERTY_UNITS,
  MAX_PROFILE_PROPERTIES,
  MAX_PROFILE_PROPERTY_UNITS,
  MAX_SAFE_INTEGER_MAGNITUDE,
  MAX_SCREEN_NAME_UNITS,
  MAX_TITLE_UNITS,
  MAX_URL_UNITS,
  MAX_USER_ID_UNITS,
  PROPERTY_KEY_PATTERN,
  RESERVED_EVENT_NAME_PREFIX,
  SHA256_HEX_PATTERN,
} from './limits.js'
import { isForbiddenKey, safeRecord } from './maps.js'
import { hashedValueSchema } from './primitives.js'
import { hasControlCharacter } from '../conventions/text.js'

const TIMESTAMP_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/
const DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/
const TIMEZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/
const MAX_EVENT_EPOCH_MS = 9_999_999_999_999

export const REASON_RESERVED_NAME = 'reserved_name'

function isRealTimestamp(text: string): boolean {
  if (!TIMESTAMP_PATTERN.test(text)) return false
  const epochMs = Date.parse(text)
  return !Number.isNaN(epochMs) && new Date(epochMs).toISOString() === text
}

function isRealDate(text: string): boolean {
  return DATE_PATTERN.test(text) && isRealTimestamp(`${text}T00:00:00.000Z`)
}

function isRealDayKey(text: string): boolean {
  if (!DAY_KEY_PATTERN.test(text)) return false
  return isRealDate(`${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`)
}

function fitsEventKey(text: string): boolean {
  const epochMs = Date.parse(text)
  return epochMs >= 0 && epochMs <= MAX_EVENT_EPOCH_MS
}

function isHttpUrl(text: string): boolean {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return false
  }
  return url.protocol === 'http:' || url.protocol === 'https:'
}

function isKnownTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone })
    return true
  } catch {
    return false
  }
}

function isSafeMagnitude(value: number): boolean {
  return !Number.isInteger(value) || Math.abs(value) <= MAX_SAFE_INTEGER_MAGNITUDE
}

export const timestampSchema = z
  .string()
  .refine(isRealTimestamp, { error: 'expected a UTC timestamp formatted yyyy-MM-ddTHH:mm:ss.SSSZ' })
export type Timestamp = z.infer<typeof timestampSchema>

export const eventTimestampSchema = timestampSchema.refine(fitsEventKey, {
  error: 'the timestamp is outside the range an event can be stored with',
})

export const dateSchema = z.string().refine(isRealDate, { error: 'expected a calendar date yyyy-mm-dd' })
export const dayKeySchema = z.string().refine(isRealDayKey, { error: 'expected a calendar day yyyymmdd' })

export const timezoneSchema = z.string().min(1).max(64).regex(TIMEZONE_PATTERN)

export const ianaTimezoneSchema = z.string().check((ctx) => {
  if (timezoneSchema.safeParse(ctx.value).success && isKnownTimezone(ctx.value)) return
  ctx.issues.push({ code: 'custom', message: 'expected an IANA time zone name', input: ctx.value })
})

export const sha256HexSchema = z.string().regex(SHA256_HEX_PATTERN)

export const numberValueSchema = z
  .number()
  .refine(isSafeMagnitude, { error: 'integers must not exceed 2^53 - 1 in magnitude' })

export const countSchema = z.int().min(0)
export const versionSchema = z.int().min(1)
export const basisPointsSchema = z.int().min(0).max(10_000)

export const propertyKeySchema = z
  .string()
  .regex(PROPERTY_KEY_PATTERN)
  .refine((key) => !isForbiddenKey(key), { error: 'this key is not allowed' })

export const customEventNameSchema = z.string().check((ctx) => {
  if (!CUSTOM_EVENT_NAME_PATTERN.test(ctx.value)) {
    ctx.issues.push({ code: 'custom', message: 'invalid event name', input: ctx.value })
    return
  }
  const prefix = ctx.value.slice(0, RESERVED_EVENT_NAME_PREFIX.length).toLowerCase()
  if (prefix === RESERVED_EVENT_NAME_PREFIX) {
    ctx.issues.push({
      code: 'custom',
      message: 'event names that start with "ayumi" are reserved',
      input: ctx.value,
      params: { reason: REASON_RESERVED_NAME },
    })
  }
})

export const userIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_USER_ID_UNITS)
  .refine((userId) => !hasControlCharacter(userId), { error: 'control characters are not allowed' })

export const httpUrlSchema = z
  .string()
  .min(1)
  .max(MAX_URL_UNITS)
  .refine(isHttpUrl, { error: 'expected an http or https URL' })

export const pageTitleSchema = z.string().max(MAX_TITLE_UNITS)

export const screenNameSchema = z
  .string()
  .min(1)
  .max(MAX_SCREEN_NAME_UNITS)
  .refine((name) => !hasControlCharacter(name), { error: 'control characters are not allowed' })

export function nameSchema(maxUnits: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(maxUnits)
    .refine((name) => !hasControlCharacter(name), { error: 'control characters are not allowed' })
}

export const descriptionSchema = z.string().max(500)

export const eventPropertyValueSchema = z.union([
  z.string().max(MAX_EVENT_PROPERTY_UNITS),
  numberValueSchema,
  z.boolean(),
])

export const profileInputValueSchema = z.union([
  z.string().max(MAX_PROFILE_PROPERTY_UNITS),
  numberValueSchema,
  z.boolean(),
])

export const propertiesSchema = safeRecord(eventPropertyValueSchema, {
  keyPattern: PROPERTY_KEY_PATTERN,
  maxKeys: MAX_EVENT_PROPERTIES,
  nullAsAbsent: true,
})
export type Properties = z.infer<typeof propertiesSchema>

export const profileInputSchema = safeRecord(profileInputValueSchema, {
  keyPattern: PROPERTY_KEY_PATTERN,
  maxKeys: MAX_PROFILE_PROPERTIES,
  nullAsAbsent: true,
})

// Redaction replaces a short match with a longer marker, so text the server stores can outgrow the limit of its input.
export const REDACTION_HEADROOM = 4
export const MAX_STORED_EVENT_PROPERTY_UNITS = MAX_EVENT_PROPERTY_UNITS * REDACTION_HEADROOM
export const MAX_STORED_PROFILE_PROPERTY_UNITS = MAX_PROFILE_PROPERTY_UNITS * REDACTION_HEADROOM
export const MAX_STORED_TITLE_UNITS = MAX_TITLE_UNITS * REDACTION_HEADROOM
export const MAX_STORED_SCREEN_NAME_UNITS = MAX_SCREEN_NAME_UNITS * REDACTION_HEADROOM
export const MAX_STORED_URL_UNITS = MAX_URL_UNITS * REDACTION_HEADROOM

export const storedPropertiesSchema = safeRecord(
  z.union([z.string().max(MAX_STORED_EVENT_PROPERTY_UNITS), numberValueSchema, z.boolean()]),
  { keyPattern: PROPERTY_KEY_PATTERN, maxKeys: MAX_EVENT_PROPERTIES },
)

export const storedProfileValueSchema = z.union([
  z.string().max(MAX_STORED_PROFILE_PROPERTY_UNITS),
  numberValueSchema,
  z.boolean(),
  hashedValueSchema,
])

export const profilePropertiesSchema = safeRecord(storedProfileValueSchema, {
  keyPattern: PROPERTY_KEY_PATTERN,
  maxKeys: MAX_PROFILE_PROPERTIES,
})

export const storedUrlSchema = z
  .string()
  .min(1)
  .max(MAX_STORED_URL_UNITS)
  .refine(isHttpUrl, { error: 'expected an http or https URL' })

export const storedTitleSchema = z.string().max(MAX_STORED_TITLE_UNITS)

export const storedScreenNameSchema = z.string().min(1).max(MAX_STORED_SCREEN_NAME_UNITS)

function isEmailShaped(text: string): boolean {
  const at = text.indexOf('@')
  if (at < 1 || at > 64 || at !== text.lastIndexOf('@')) return false
  const domain = text.slice(at + 1)
  if (domain.startsWith('.') || domain.endsWith('.') || !domain.includes('.') || domain.includes('..'))
    return false
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) <= 0x20) return false
  }
  return !hasControlCharacter(text)
}

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(254)
  .refine(isEmailShaped, { error: 'expected an e-mail address' })

export const opaqueTokenSchema = z.string().min(1).max(1024)

export const deviceTypeSchema = z.enum(['mobile', 'tablet', 'desktop'])
export type DeviceType = z.infer<typeof deviceTypeSchema>
