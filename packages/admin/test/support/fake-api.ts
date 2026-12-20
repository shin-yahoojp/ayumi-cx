import {
  actionInputSchema,
  apiKeyCreateRequestSchema,
  campaignInputSchema,
  imageUploadSchema,
  campaignUpdateRequestSchema,
  explainRequestSchema,
  exportRequestSchema,
  importBundleSchema,
  invitationRequestSchema,
  loginRequestSchema,
  mfaConfirmRequestSchema,
  mfaVerifyRequestSchema,
  passkeyRegistrationRequestSchema,
  operatorPatchRequestSchema,
  passwordChangeRequestSchema,
  previewRequestSchema,
  profileEraseRequestSchema,
  profileEventsRequestSchema,
  profileExportRequestSchema,
  profileLookupRequestSchema,
  reauthRequestSchema,
  rejectRequestSchema,
  segmentCreateRequestSchema,
  segmentUpdateRequestSchema,
  tokenInspectRequestSchema,
  tokenRedeemRequestSchema,
  type MetaResponse,
  type SessionResponse,
} from '@ayumi-cx/core'
import { makeMeta, makeSession } from './factories.js'

export type FakeMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface FakeRequest {
  method: FakeMethod
  path: string
  params: Readonly<Record<string, string>>
  query: URLSearchParams
  headers: Headers
  body: unknown
}

export interface FakeResponse {
  status?: number
  body?: unknown
  text?: { content: string; contentType: string }
  headers?: Readonly<Record<string, string>>
}

export type FakeHandler = (request: FakeRequest) => FakeResponse | Promise<FakeResponse>

interface RequestSchema {
  safeParse(input: unknown): { success: boolean }
}

interface Registration {
  method: FakeMethod
  pattern: string
  handler: FakeHandler
  remaining: number
}

const BASE = '/v1/admin'
const NO_BODY = 'no-body'

const REQUEST_SCHEMAS: readonly (readonly [FakeMethod, string, RequestSchema | typeof NO_BODY])[] = [
  ['POST', '/auth/login', loginRequestSchema],
  ['POST', '/auth/mfa/verify', mfaVerifyRequestSchema],
  ['POST', '/auth/mfa/enroll', NO_BODY],
  ['POST', '/auth/mfa/confirm', mfaConfirmRequestSchema],
  ['POST', '/auth/mfa/recovery-codes', NO_BODY],
  ['POST', '/auth/mfa/disable', NO_BODY],
  ['DELETE', '/auth/mfa/totp', NO_BODY],
  ['POST', '/auth/passkeys/registration-options', NO_BODY],
  ['POST', '/auth/passkeys/authentication-options', NO_BODY],
  ['POST', '/auth/passkeys', passkeyRegistrationRequestSchema],
  ['DELETE', '/auth/passkeys/:id', NO_BODY],
  ['POST', '/auth/reauth', reauthRequestSchema],
  ['POST', '/auth/password', passwordChangeRequestSchema],
  ['DELETE', '/auth/sessions/:id', NO_BODY],
  ['POST', '/auth/logout', NO_BODY],
  ['POST', '/auth/token/inspect', tokenInspectRequestSchema],
  ['POST', '/auth/token/redeem', tokenRedeemRequestSchema],
  ['POST', '/campaigns', campaignInputSchema],
  ['PUT', '/campaigns/:id', campaignUpdateRequestSchema],
  ['POST', '/campaigns/:id/duplicate', NO_BODY],
  ['POST', '/campaigns/:id/submit', actionInputSchema],
  ['POST', '/campaigns/:id/withdraw', actionInputSchema],
  ['POST', '/campaigns/:id/approve', actionInputSchema],
  ['POST', '/campaigns/:id/reject', rejectRequestSchema],
  ['POST', '/campaigns/:id/publish', actionInputSchema],
  ['POST', '/campaigns/:id/pause', actionInputSchema],
  ['POST', '/campaigns/:id/archive', actionInputSchema],
  ['POST', '/campaigns/:id/preview', previewRequestSchema],
  ['POST', '/campaigns/:id/explain', explainRequestSchema],
  ['POST', '/images', imageUploadSchema],
  ['DELETE', '/images/:id', NO_BODY],
  ['POST', '/segments', segmentCreateRequestSchema],
  ['PUT', '/segments/:id', segmentUpdateRequestSchema],
  ['DELETE', '/segments/:id', NO_BODY],
  ['DELETE', '/event-names/:name', NO_BODY],
  ['POST', '/feed/watch', NO_BODY],
  ['POST', '/profiles/lookup', profileLookupRequestSchema],
  ['POST', '/profiles/events', profileEventsRequestSchema],
  ['POST', '/profiles/export', profileExportRequestSchema],
  ['POST', '/profiles/erase', profileEraseRequestSchema],
  ['POST', '/operators/invitations', invitationRequestSchema],
  ['DELETE', '/operators/:id/invitation', NO_BODY],
  ['PATCH', '/operators/:id', operatorPatchRequestSchema],
  ['POST', '/operators/:id/reset-credentials', NO_BODY],
  ['POST', '/api-keys', apiKeyCreateRequestSchema],
  ['DELETE', '/api-keys/:id', NO_BODY],
  ['POST', '/export', exportRequestSchema],
  ['POST', '/import', importBundleSchema],
]

const PUBLIC_WRITES: ReadonlySet<string> = new Set([
  '/auth/login',
  '/auth/token/inspect',
  '/auth/token/redeem',
])

export function json(
  body: unknown,
  status = 200,
  headers: Readonly<Record<string, string>> = {},
): FakeResponse {
  return { status, body, headers }
}

export function text(
  content: string,
  contentType: string,
  status = 200,
  headers: Readonly<Record<string, string>> = {},
): FakeResponse {
  return { status, text: { content, contentType }, headers }
}

export function noContent(): FakeResponse {
  return { status: 204 }
}

export function apiError(
  status: number,
  code: string,
  options: {
    details?: { path: string; message: string }[]
    headers?: Record<string, string>
    message?: string
  } = {},
): FakeResponse {
  return {
    status,
    headers: options.headers ?? {},
    body: {
      error: {
        code,
        message: options.message ?? 'The request could not be completed.',
        requestId: 'req_test',
        ...(options.details ? { details: options.details } : {}),
      },
    },
  }
}

export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const patternParts = pattern.split('/')
  const pathParts = path.split('/')
  if (patternParts.length !== pathParts.length) return null
  const params: Record<string, string> = Object.create(null) as Record<string, string>
  for (let index = 0; index < patternParts.length; index += 1) {
    const expected = patternParts[index] ?? ''
    const actual = pathParts[index] ?? ''
    if (expected.startsWith(':')) {
      if (actual.length === 0) return null
      params[expected.slice(1)] = decodeURIComponent(actual)
    } else if (expected !== actual) {
      return null
    }
  }
  return params
}

export interface FakeApiOptions {
  meta?: MetaResponse
  session?: SessionResponse | null
}

export interface FakeApi {
  readonly fetch: typeof fetch
  readonly requests: readonly FakeRequest[]
  readonly violations: readonly string[]
  meta: MetaResponse
  session: SessionResponse | null
  on(method: FakeMethod, pattern: string, response: FakeHandler | FakeResponse): FakeApi
  once(method: FakeMethod, pattern: string, response: FakeHandler | FakeResponse): FakeApi
  requestsTo(method: FakeMethod, pattern: string): FakeRequest[]
  assertClean(): void
}

function toHandler(response: FakeHandler | FakeResponse): FakeHandler {
  return typeof response === 'function' ? response : () => response
}

function parseBody(init: RequestInit | undefined): { body: unknown; problem: string | null } {
  if (init?.body === undefined || init.body === null) return { body: undefined, problem: null }
  if (typeof init.body !== 'string') return { body: undefined, problem: 'the body is not a JSON string' }
  try {
    return { body: JSON.parse(init.body) as unknown, problem: null }
  } catch {
    return { body: undefined, problem: 'the body is not valid JSON' }
  }
}

export const NAVIGATION_COUNTS = { draft: 0, in_review: 0, published: 0, paused: 0 }

export function createFakeApi(options: FakeApiOptions = {}): FakeApi {
  const registrations: Registration[] = []
  const requests: FakeRequest[] = []
  const violations: string[] = []

  const api: FakeApi = {
    fetch: undefined as unknown as typeof fetch,
    requests,
    violations,
    meta: options.meta ?? makeMeta(),
    session: options.session === undefined ? makeSession() : options.session,
    on(method, pattern, response) {
      registrations.push({
        method,
        pattern,
        handler: toHandler(response),
        remaining: Number.POSITIVE_INFINITY,
      })
      return api
    },
    once(method, pattern, response) {
      registrations.push({ method, pattern, handler: toHandler(response), remaining: 1 })
      return api
    },
    requestsTo(method, pattern) {
      return requests.filter(
        (request) => request.method === method && matchPath(pattern, request.path) !== null,
      )
    },
    assertClean() {
      if (violations.length > 0) {
        throw new Error(`The fake API saw unexpected or invalid requests:\n${violations.join('\n')}`)
      }
    },
  }

  api.on('GET', '/meta', () => json(api.meta))
  api.on('GET', '/auth/session', () => (api.session ? json(api.session) : apiError(401, 'unauthenticated')))
  api.on('GET', '/auth/passkeys', json({ items: [] }))
  api.on('GET', '/export/status', json({ configured: false, missed: [], missedErasures: [] }))
  api.on('POST', '/auth/logout', () => {
    api.session = null
    return noContent()
  })
  api.on('GET', '/campaigns', (request) => {
    if (request.query.get('limit') === '1' && request.query.get('counts') === 'true') {
      return json({ items: [], nextCursor: null, counts: NAVIGATION_COUNTS })
    }
    violations.push('GET /campaigns: no handler')
    return apiError(500, 'internal_error')
  })

  function checkTransport(method: FakeMethod, path: string, init: RequestInit | undefined, headers: Headers) {
    const label = `${method} ${path}`
    if (init?.credentials !== 'same-origin') violations.push(`${label}: credentials must be same-origin`)
    if (init?.mode !== 'same-origin') violations.push(`${label}: mode must be same-origin`)
    if (method === 'GET') return true
    if (headers.get('Content-Type') !== 'application/json')
      violations.push(`${label}: missing JSON content type`)
    if (PUBLIC_WRITES.has(path) || !api.session) return true
    if (headers.get('X-Ayumi-Csrf') !== api.session.csrfToken) {
      violations.push(`${label}: missing or wrong CSRF header`)
      return false
    }
    return true
  }

  function checkBody(method: FakeMethod, path: string, body: unknown) {
    const entry = REQUEST_SCHEMAS.find(
      ([entryMethod, pattern]) => entryMethod === method && matchPath(pattern, path),
    )
    if (!entry) return
    const schema = entry[2]
    if (schema === NO_BODY) {
      if (body !== undefined) violations.push(`${method} ${path}: this endpoint takes no body`)
      return
    }
    if (!schema.safeParse(body).success)
      violations.push(`${method} ${path}: the body does not match Core's schema`)
  }

  function findRegistration(method: FakeMethod, path: string) {
    const candidates = registrations.filter((entry) => entry.method === method && entry.remaining > 0)
    const ordered = [
      ...candidates.filter((entry) => Number.isFinite(entry.remaining)),
      ...candidates.filter((entry) => !Number.isFinite(entry.remaining)).reverse(),
    ]
    for (const entry of ordered) {
      const params = matchPath(entry.pattern, path)
      if (params) return { entry, params }
    }
    return null
  }

  async function respond(url: string, init: RequestInit | undefined): Promise<Response> {
    await Promise.resolve()
    const parsed = new URL(url, 'https://console.example.com')
    const method = (init?.method ?? 'GET') as FakeMethod
    if (!parsed.pathname.startsWith(`${BASE}/`)) {
      violations.push(`${method} ${parsed.pathname}: request outside the admin API`)
      return toResponse(apiError(500, 'internal_error'))
    }
    const path = parsed.pathname.slice(BASE.length)
    const headers = new Headers(init?.headers)
    const { body, problem } = parseBody(init)
    if (problem) violations.push(`${method} ${path}: ${problem}`)
    if (!checkTransport(method, path, init, headers)) return toResponse(apiError(403, 'csrf_failed'))
    checkBody(method, path, body)
    const registration = findRegistration(method, path)
    if (registration) {
      registration.entry.remaining -= 1
      const request: FakeRequest = {
        method,
        path,
        params: registration.params,
        query: parsed.searchParams,
        headers,
        body,
      }
      requests.push(request)
      return toResponse(await registration.entry.handler(request))
    }
    requests.push({ method, path, params: {}, query: parsed.searchParams, headers, body })
    violations.push(`${method} ${path}: no handler`)
    return toResponse(apiError(500, 'internal_error'))
  }

  const fetchFake = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (init?.signal?.aborted) return Promise.reject(new DOMException('aborted', 'AbortError'))
    return respond(url, init)
  }
  Object.defineProperty(api, 'fetch', { value: fetchFake })
  return api
}

function toResponse(response: FakeResponse): Response {
  const status = response.status ?? 200
  const headers = new Headers({ 'X-Request-Id': 'req_test', ...response.headers })
  if (response.text !== undefined) {
    headers.set('Content-Type', response.text.contentType)
    return new Response(response.text.content, { status, headers })
  }
  if (response.body === undefined || status === 204) return new Response(null, { status, headers })
  headers.set('Content-Type', 'application/json')
  return new Response(JSON.stringify(response.body), { status, headers })
}
