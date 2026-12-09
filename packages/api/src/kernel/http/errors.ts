import { ERROR_CODES, errorStatus } from '@ayumi-cx/core'
import type { ErrorCode, ErrorDetail } from '@ayumi-cx/core'
import type { z } from 'zod'
import { InvalidCursorError, TransientStoreError } from '../ports/document-store.js'
import { TransientObjectStoreError } from '../ports/object-store.js'

export const MAX_RESPONSE_DETAILS = 50
const MAX_PATH_SEGMENTS = 12
const SAFE_SEGMENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const MAX_DETAIL_MESSAGE_UNITS = 200
const DEFAULT_RETRY_AFTER_SECONDS = 1
const MAX_RETRY_AFTER_SECONDS = 86_400

export const ERROR_MESSAGES: Readonly<Record<ErrorCode, string>> = Object.freeze({
  invalid_json: 'The request body is not valid JSON.',
  validation_failed: 'The request is not valid.',
  unauthenticated: 'Authentication is required.',
  invalid_client_key: 'The client key is not valid.',
  invalid_api_key: 'The API key is not valid.',
  forbidden: 'This action is not permitted.',
  origin_not_allowed: 'This origin is not allowed.',
  platform_mismatch: 'The client key belongs to another platform.',
  csrf_failed: 'The request did not pass the request forgery checks.',
  mfa_required: 'The second factor has to be verified first.',
  mfa_enrollment_required: 'A second factor has to be enrolled first.',
  reauth_required: 'Recent authentication is required.',
  edge_required: 'The request did not arrive through the edge.',
  address_not_allowed: 'The admin API cannot be used from this network address.',
  not_found: 'The resource does not exist.',
  version_conflict: 'The resource was changed in the meantime.',
  invalid_state: 'The resource is not in a state that allows this action.',
  approval_required: 'This action needs the approval of a second operator.',
  self_approval: 'A submission cannot be approved by its author.',
  review_outdated: 'The reviewed content has changed since the review.',
  segment_in_use: 'The segment is used by a campaign.',
  image_in_use: 'The image is named by a campaign.',
  already_exists: 'The resource already exists.',
  last_owner: 'The last active owner cannot be removed.',
  limit_exceeded: 'A limit was reached.',
  payload_too_large: 'The request body is too large.',
  unsupported_media_type: 'The media type of the request is not supported.',
  rate_limited: 'Too many requests.',
  internal_error: 'The request could not be processed.',
  unavailable: 'The service is temporarily unavailable.',
})

export interface ApiErrorOptions {
  details?: readonly ErrorDetail[]
  retryAfterSeconds?: number
}

export class ApiError extends Error {
  override readonly name = 'ApiError'
  readonly code: ErrorCode
  readonly status: number
  readonly details: readonly ErrorDetail[]
  readonly retryAfterSeconds: number | null

  constructor(code: ErrorCode, options: ApiErrorOptions = {}) {
    const known: ErrorCode = ERROR_CODES.includes(code) ? code : 'internal_error'
    super(ERROR_MESSAGES[known])
    this.code = known
    this.status = errorStatus(known)
    this.details = Object.freeze((options.details ?? []).slice(0, MAX_RESPONSE_DETAILS).map(safeDetail))
    this.retryAfterSeconds = known === 'rate_limited' ? retryAfter(options.retryAfterSeconds) : null
  }
}

function retryAfter(seconds: number | undefined): number {
  if (seconds === undefined || !Number.isFinite(seconds)) return DEFAULT_RETRY_AFTER_SECONDS
  return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(DEFAULT_RETRY_AFTER_SECONDS, Math.ceil(seconds)))
}

function safeDetail(detail: ErrorDetail): ErrorDetail {
  return {
    path: detail.path.slice(0, 256),
    message: detail.message.slice(0, MAX_DETAIL_MESSAGE_UNITS),
  }
}

export function apiError(code: ErrorCode, details?: readonly ErrorDetail[]): ApiError {
  return new ApiError(code, details === undefined ? {} : { details })
}

export function validationFailed(path: string, message: string): ApiError {
  return new ApiError('validation_failed', { details: [{ path, message }] })
}

export function rateLimited(retryAfterSeconds: number): ApiError {
  return new ApiError('rate_limited', { retryAfterSeconds })
}

function pathSegment(segment: PropertyKey): string {
  if (typeof segment === 'number') return Number.isInteger(segment) && segment >= 0 ? String(segment) : '*'
  if (typeof segment === 'string' && SAFE_SEGMENT_PATTERN.test(segment)) return segment
  return '*'
}

function issuePath(path: readonly PropertyKey[], prefix: string): string {
  const segments = path.slice(0, MAX_PATH_SEGMENTS).map(pathSegment)
  return (prefix === '' ? segments : [prefix, ...segments]).join('.')
}

// Messages are chosen here by issue code: the texts zod writes can repeat keys or values of the input.
function issueMessage(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case 'invalid_type':
      return 'is missing or has the wrong type'
    case 'too_big':
      return 'is too large or too long'
    case 'too_small':
      return 'is too small or too short'
    case 'invalid_format':
      return 'does not have the required format'
    case 'unrecognized_keys':
      return 'has fields that are not known'
    case 'invalid_value':
      return 'is not one of the allowed values'
    case 'not_multiple_of':
      return 'is not a multiple of the required step'
    case 'invalid_union':
      return 'does not match any allowed form'
    case 'invalid_key':
      return 'has a key that is not allowed'
    case 'invalid_element':
      return 'has an element that is not allowed'
    case 'custom':
      return issue.message.length > 0 ? issue.message : 'is not valid'
    default:
      return 'is not valid'
  }
}

export function zodDetails(error: z.ZodError, prefix = ''): ErrorDetail[] {
  return error.issues.slice(0, MAX_RESPONSE_DETAILS).map((issue) => ({
    path: issuePath(issue.path, prefix),
    message: issueMessage(issue),
  }))
}

export function zodFailure(error: z.ZodError, prefix = ''): ApiError {
  return new ApiError('validation_failed', { details: zodDetails(error, prefix) })
}

function isZodError(error: unknown): error is z.ZodError {
  return (
    error instanceof Error &&
    error.name === 'ZodError' &&
    Array.isArray((error as { issues?: unknown }).issues)
  )
}

export interface ErrorOutcome {
  readonly error: ApiError
  readonly expected: boolean
}

export function toApiError(error: unknown): ErrorOutcome {
  if (error instanceof ApiError) return { error, expected: true }
  if (isZodError(error)) return { error: zodFailure(error), expected: true }
  if (error instanceof InvalidCursorError) {
    return { error: validationFailed('cursor', 'is not a cursor of this list'), expected: true }
  }
  if (error instanceof TransientStoreError || error instanceof TransientObjectStoreError) {
    return { error: new ApiError('unavailable'), expected: false }
  }
  return { error: new ApiError('internal_error'), expected: false }
}

export interface ErrorBody {
  error: { code: ErrorCode; message: string; details?: ErrorDetail[]; requestId: string }
}

export function errorBody(error: ApiError, requestId: string): ErrorBody {
  const body: ErrorBody = { error: { code: error.code, message: error.message, requestId } }
  if (error.details.length > 0) body.error.details = [...error.details]
  return body
}
