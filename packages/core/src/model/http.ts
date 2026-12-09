import { z } from 'zod'
import { requestIdSchema } from './audit.js'
import { DAY_MS } from './limits.js'
import { createSafeMap, isForbiddenKey } from './maps.js'
import { dateSchema, opaqueTokenSchema } from './values.js'

const ERROR_CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/
const DIGITS_PATTERN = /^(?:0|[1-9][0-9]{0,11})$/

export const MAX_PAGE_LIMIT = 100
export const DEFAULT_PAGE_LIMIT = 50
export const MAX_DATE_SPAN_DAYS = 92
export const MAX_ERROR_DETAILS = 200

const ERROR_STATUS_ENTRIES = [
  ['invalid_json', 400],
  ['validation_failed', 400],
  ['unauthenticated', 401],
  ['invalid_client_key', 401],
  ['invalid_api_key', 401],
  ['forbidden', 403],
  ['origin_not_allowed', 403],
  ['platform_mismatch', 403],
  ['csrf_failed', 403],
  ['mfa_required', 403],
  ['mfa_enrollment_required', 403],
  ['reauth_required', 403],
  ['edge_required', 403],
  ['address_not_allowed', 403],
  ['not_found', 404],
  ['version_conflict', 409],
  ['invalid_state', 409],
  ['approval_required', 409],
  ['self_approval', 409],
  ['review_outdated', 409],
  ['segment_in_use', 409],
  ['image_in_use', 409],
  ['already_exists', 409],
  ['last_owner', 409],
  ['limit_exceeded', 409],
  ['payload_too_large', 413],
  ['unsupported_media_type', 415],
  ['rate_limited', 429],
  ['internal_error', 500],
  ['unavailable', 503],
] as const

export type ErrorCode = (typeof ERROR_STATUS_ENTRIES)[number][0]
export const ERROR_CODES: readonly ErrorCode[] = Object.freeze(ERROR_STATUS_ENTRIES.map(([code]) => code))
export const errorCodeSchema = z.enum(ERROR_STATUS_ENTRIES.map(([code]) => code))

const ERROR_STATUS: ReadonlyMap<string, number> = new Map<string, number>(ERROR_STATUS_ENTRIES)

export function errorStatus(code: ErrorCode): number {
  return ERROR_STATUS.get(code) ?? 500
}

export const errorDetailSchema = z.strictObject({
  path: z.string().max(512),
  message: z.string().max(500),
})
export type ErrorDetail = z.infer<typeof errorDetailSchema>

export const errorResponseSchema = z.strictObject({
  error: z.strictObject({
    code: z.string().regex(ERROR_CODE_PATTERN),
    message: z.string().min(1).max(500),
    details: z.array(errorDetailSchema).max(MAX_ERROR_DETAILS).optional(),
    requestId: requestIdSchema,
  }),
})
export type ErrorResponse = z.infer<typeof errorResponseSchema>

export const cursorSchema = opaqueTokenSchema

export interface Page<T> {
  items: T[]
  nextCursor: string | null
}

export function pageSchema<T extends z.ZodType>(item: T) {
  return z.strictObject({
    items: z.array(item).max(MAX_PAGE_LIMIT),
    nextCursor: cursorSchema.nullable(),
  })
}

export function itemsSchema<T extends z.ZodType>(item: T, max: number) {
  return z.strictObject({ items: z.array(item).max(max) })
}

export function queryIntSchema(min: number, max: number) {
  return z
    .union([z.number(), z.string().regex(DIGITS_PATTERN).transform(Number)])
    .pipe(z.int().min(min).max(max))
}

export const queryBooleanSchema = z.union([
  z.boolean(),
  z.literal('true').transform(() => true),
  z.literal('false').transform(() => false),
])

export const pageLimitSchema = queryIntSchema(1, MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT)

function withoutEmptyValues(input: unknown): unknown {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return input
  const result = createSafeMap<unknown>()
  for (const [key, value] of Object.entries(input)) {
    if (isForbiddenKey(key)) return null
    if (value !== '') result[key] = value
  }
  return result
}

export function querySchema<S extends z.ZodRawShape>(shape: S) {
  return z.preprocess(withoutEmptyValues, z.strictObject(shape))
}

export const pageQueryShape = { limit: pageLimitSchema, cursor: cursorSchema.optional() }
export const pageQuerySchema = querySchema(pageQueryShape)
export type PageQuery = z.infer<typeof pageQuerySchema>

export function dateSpanDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS)
}

export function isDateRange(range: { from?: string | undefined; to?: string | undefined }): boolean {
  if (range.from === undefined || range.to === undefined) return true
  const days = dateSpanDays(range.from, range.to)
  return days >= 0 && days <= MAX_DATE_SPAN_DAYS
}

export const DATE_RANGE_ERROR = 'the range runs forward and spans at most 92 days'
export const dateRangeShape = { from: dateSchema.optional(), to: dateSchema.optional() }
export const dateRangeQuerySchema = querySchema(dateRangeShape).refine(isDateRange, {
  error: DATE_RANGE_ERROR,
  path: ['to'],
})
export type DateRangeQuery = z.infer<typeof dateRangeQuerySchema>
