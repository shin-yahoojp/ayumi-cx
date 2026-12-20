import { PUSH_PROJECT_ID_PATTERN, utf8Decode } from '@ayumi-cx/core'
import { GoogleAccessError } from '../kernel/ports/google-access.js'
import type { GoogleAccessTokens } from '../kernel/ports/google-access.js'
import type { PushGateway, PushMessage, PushOutcome } from '../kernel/ports/push-gateway.js'

export type FcmFetch = (url: string, init: RequestInit) => Promise<Response>

export interface FcmGatewayOptions {
  readonly origin: string
  readonly projectId: string
  readonly tokens: GoogleAccessTokens
  readonly now: () => number
  readonly fetch?: FcmFetch
}

export const FCM_TIMEOUT_MS = 10_000
export const MAX_FCM_RESPONSE_BYTES = 65_536
const MAX_RETRY_AFTER_SECONDS = 600
const FCM_ERROR_TYPE = 'type.googleapis.com/google.firebase.fcm.v1.FcmError'

type ErrorCode = string | null

function discard(body: { cancel(): Promise<void> } | null | undefined): void {
  void body?.cancel().catch(() => undefined)
}

async function readLimited(response: Response): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (!Number.isFinite(declared) || declared > MAX_FCM_RESPONSE_BYTES) {
    discard(response.body)
    return null
  }
  const reader = response.body?.getReader()
  if (reader === undefined) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_FCM_RESPONSE_BYTES) {
      discard(reader)
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function fcmErrorCode(bytes: Uint8Array | null): ErrorCode {
  const text = bytes === null ? null : utf8Decode(bytes)
  let parsed: unknown
  try {
    parsed = text === null ? null : JSON.parse(text)
  } catch {
    return null
  }
  const error = objectOf(objectOf(parsed)?.error)
  if (error === null) return null
  const details = Array.isArray(error.details) ? error.details : []
  for (const detail of details) {
    const entry = objectOf(detail)
    if (entry?.['@type'] === FCM_ERROR_TYPE && typeof entry.errorCode === 'string') return entry.errorCode
  }
  return typeof error.status === 'string' ? error.status : null
}

export function retryAfterSeconds(header: string | null): number | null {
  if (header === null || !/^[0-9]{1,4}$/.test(header)) return null
  const seconds = Number(header)
  return seconds >= 1 && seconds <= MAX_RETRY_AFTER_SECONDS ? seconds : null
}

export function outcomeOf(status: number, code: ErrorCode, retryAfter: string | null): PushOutcome {
  if (status >= 200 && status < 300) return { kind: 'sent' }
  if (code === 'UNREGISTERED') return { kind: 'unregistered' }
  if (code === 'SENDER_ID_MISMATCH') return { kind: 'sender_mismatch' }
  if (code === 'INVALID_ARGUMENT') return { kind: 'invalid_argument' }
  if (code === 'THIRD_PARTY_AUTH_ERROR') return { kind: 'third_party_auth' }
  if (status === 401 || status === 403) {
    const shown = code !== null && /^[A-Z_]{1,64}$/.test(code) ? code : 'none'
    return { kind: 'not_authorized', detail: `fcm ${String(status)} ${shown}` }
  }
  if (status === 429 || status === 500 || status === 503) {
    return { kind: 'retry', retryAfterSeconds: retryAfterSeconds(retryAfter), quota: status === 429 }
  }
  return { kind: 'unknown' }
}

export function fcmBody(message: PushMessage, nowMs: number): string {
  return JSON.stringify({
    message: {
      token: message.token,
      notification: { title: message.title, body: message.body },
      data: { ...message.data },
      android: { ttl: `${String(message.ttlSeconds)}s`, collapse_key: message.collapseId },
      apns: {
        headers: {
          'apns-expiration': String(Math.floor(nowMs / 1000) + message.ttlSeconds),
          'apns-collapse-id': message.collapseId,
        },
      },
    },
  })
}

export function createFcmGateway(options: FcmGatewayOptions): PushGateway {
  if (!PUSH_PROJECT_ID_PATTERN.test(options.projectId)) throw new TypeError('the FCM project id is not valid')
  const url = `${new URL(options.origin).origin}/v1/projects/${options.projectId}/messages:send`
  const fetcher = options.fetch ?? ((input: string, init: RequestInit) => fetch(input, init))

  async function attempt(message: PushMessage, signal: AbortSignal): Promise<PushOutcome> {
    const timeout = AbortSignal.timeout(FCM_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetcher(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await options.tokens.token()}`,
          'content-type': 'application/json; charset=utf-8',
        },
        body: fcmBody(message, options.now()),
        redirect: 'manual',
        credentials: 'omit',
        signal: AbortSignal.any([signal, timeout]),
      })
    } catch (error) {
      if (error instanceof GoogleAccessError) return { kind: 'not_authorized', detail: error.detail }
      return { kind: 'unknown' }
    }
    if (response.status >= 300 && response.status < 400) {
      discard(response.body)
      return { kind: 'unknown' }
    }
    let bytes: Uint8Array | null
    try {
      bytes = await readLimited(response)
    } catch {
      return { kind: 'unknown' }
    }
    if (response.status >= 200 && response.status < 300) return { kind: 'sent' }
    return outcomeOf(response.status, fcmErrorCode(bytes), response.headers.get('retry-after'))
  }

  return {
    async send(message, signal) {
      const first = await attempt(message, signal)
      if (first.kind !== 'not_authorized') return first
      options.tokens.invalidate()
      return attempt(message, signal)
    },
  }
}
