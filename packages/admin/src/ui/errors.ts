import { isApiError } from '../api/index.js'
import { interpolate } from '../i18n/index.js'
import type { uiMessages } from './messages.js'

type UiMessages = { readonly [K in keyof (typeof uiMessages)['en']]: string }

const CODE_MESSAGES: Readonly<Record<string, keyof UiMessages>> = {
  forbidden: 'errorForbidden',
  address_not_allowed: 'errorAddressNotAllowed',
  not_found: 'errorNotFound',
  network_error: 'errorNetwork',
  unavailable: 'errorUnavailable',
  internal_error: 'errorInternal',
  invalid_response: 'errorInvalidResponse',
  version_conflict: 'errorConflict',
  validation_failed: 'errorValidation',
}

export function describeError(error: unknown, messages: UiMessages): string {
  if (!isApiError(error)) return messages.errorUnknown
  if (error.code === 'rate_limited') {
    return error.retryAfterSeconds === null
      ? messages.errorRateLimited
      : interpolate(messages.errorRateLimitedSeconds, { seconds: error.retryAfterSeconds })
  }
  const key = Object.hasOwn(CODE_MESSAGES, error.code) ? CODE_MESSAGES[error.code] : undefined
  if (key) return messages[key]
  return error.message.length > 0 ? error.message : messages.errorUnknown
}

export function requestIdOf(error: unknown): string | null {
  return isApiError(error) ? error.requestId : null
}
