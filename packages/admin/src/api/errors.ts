import { errorResponseSchema, type ErrorDetail } from '@ayumi-cx/core'

export const CLIENT_ERROR_CODES = ['network_error', 'invalid_response'] as const
export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[number]

export interface ApiErrorInit {
  status: number
  code: string
  message: string
  details?: readonly ErrorDetail[]
  requestId?: string | null
  retryAfterSeconds?: number | null
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: readonly ErrorDetail[]
  readonly requestId: string | null
  readonly retryAfterSeconds: number | null

  constructor(init: ApiErrorInit) {
    super(init.message)
    this.name = 'ApiError'
    this.status = init.status
    this.code = init.code
    this.details = Object.freeze([...(init.details ?? [])])
    this.requestId = init.requestId ?? null
    this.retryAfterSeconds = init.retryAfterSeconds ?? null
  }

  fieldErrors(): Readonly<Record<string, string>> {
    const result: Record<string, string> = Object.create(null) as Record<string, string>
    for (const detail of this.details) {
      if (!Object.hasOwn(result, detail.path)) result[detail.path] = detail.message
    }
    return result
  }
}

export function isApiError(error: unknown, code?: string): error is ApiError {
  return error instanceof ApiError && (code === undefined || error.code === code)
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

const RETRY_AFTER_PATTERN = /^\d{1,6}$/

export function parseRetryAfter(value: string | null): number | null {
  if (value === null) return null
  const trimmed = value.trim()
  return RETRY_AFTER_PATTERN.test(trimmed) ? Number(trimmed) : null
}

export function errorFromBody(status: number, body: unknown, headers: Headers): ApiError {
  const retryAfterSeconds = parseRetryAfter(headers.get('Retry-After'))
  const parsed = errorResponseSchema.safeParse(body)
  if (parsed.success) {
    const { code, message, details, requestId } = parsed.data.error
    return new ApiError({ status, code, message, details: details ?? [], requestId, retryAfterSeconds })
  }
  return new ApiError({
    status,
    code: 'invalid_response',
    message: 'The server answered with an unexpected error.',
    requestId: headers.get('X-Request-Id'),
    retryAfterSeconds,
  })
}
