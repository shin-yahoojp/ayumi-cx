import { ApiError, errorFromBody, isAbortError } from './errors.js'
import { buildQuery, type QueryParams } from './paths.js'

export const ADMIN_API_BASE = '/v1/admin'
export const CSRF_HEADER = 'X-Ayumi-Csrf'
export const BACKGROUND_HEADER = 'X-Ayumi-Background'

export interface SchemaIssue {
  readonly path: readonly PropertyKey[]
  readonly message: string
}

export type SafeParseResult<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly error: { readonly issues: readonly SchemaIssue[] } }

export interface Schema<T> {
  safeParse(input: unknown): SafeParseResult<T>
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface CallOptions {
  query?: QueryParams
  signal?: AbortSignal
  background?: boolean
  access?: 'session' | 'public'
  reauth?: boolean
  endSessionOn401?: boolean
}

export interface RequestOptions<T> extends CallOptions {
  body?: unknown
  bodySchema?: Schema<unknown>
  schema?: Schema<T>
}

export interface TextResponse {
  text: string
  contentType: string
  fileName: string | null
}

export interface ApiClientOptions {
  baseUrl?: string
  fetch?: typeof fetch
  getCsrfToken: () => string | null
  onSessionEnded?: (error: ApiError) => void
  onSessionStateChanged?: (error: ApiError) => void
  requestReauth?: () => Promise<boolean>
  validateResponses?: boolean
}

export interface ApiClient {
  request<T>(method: HttpMethod, path: string, options: RequestOptions<T> & { schema: Schema<T> }): Promise<T>
  requestNoContent(
    method: HttpMethod,
    path: string,
    options?: Omit<RequestOptions<never>, 'schema'>,
  ): Promise<void>
  get<T>(path: string, schema: Schema<T>, options?: CallOptions): Promise<T>
  post<T>(
    path: string,
    body: unknown,
    schema: Schema<T>,
    options?: CallOptions & { bodySchema?: Schema<unknown> },
  ): Promise<T>
  put<T>(
    path: string,
    body: unknown,
    schema: Schema<T>,
    options?: CallOptions & { bodySchema?: Schema<unknown> },
  ): Promise<T>
  patch<T>(
    path: string,
    body: unknown,
    schema: Schema<T>,
    options?: CallOptions & { bodySchema?: Schema<unknown> },
  ): Promise<T>
  getText(path: string, accept: string, options?: CallOptions): Promise<TextResponse>
}

const SESSION_STATE_CODES: ReadonlySet<string> = new Set(['mfa_required', 'mfa_enrollment_required'])
const UNSAFE_PATH_PATTERN = /(?:\/\/|\/\.\.?(?:\/|$)|[?#\\])/
const FILE_NAME_PATTERN = /filename="([A-Za-z0-9._-]{1,128})"/

export function assertSafePath(path: string): void {
  if (!path.startsWith('/') || UNSAFE_PATH_PATTERN.test(path)) {
    throw new TypeError('An API path must be absolute within the API and must not contain a query')
  }
}

export function validationError(error: { readonly issues: readonly SchemaIssue[] }): ApiError {
  return new ApiError({
    status: 0,
    code: 'validation_failed',
    message: 'The request is not valid.',
    details: error.issues.slice(0, 200).map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message.slice(0, 500),
    })),
  })
}

function isStateChanging(method: HttpMethod): boolean {
  return method !== 'GET'
}

function isJsonContentType(value: string | null): boolean {
  if (value === null) return false
  const mediaType = value.split(';')[0]?.trim().toLowerCase()
  return mediaType === 'application/json'
}

interface RawResponse {
  response: Response
  text: string
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const baseUrl = options.baseUrl ?? ADMIN_API_BASE
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis)
  const validateResponses = options.validateResponses ?? true

  function headersFor(method: HttpMethod, call: CallOptions, accept: string, hasBody: boolean): Headers {
    const headers = new Headers({ Accept: accept })
    if (isStateChanging(method) || hasBody) headers.set('Content-Type', 'application/json')
    if (isStateChanging(method)) {
      const token = options.getCsrfToken()
      if (token) headers.set(CSRF_HEADER, token)
    }
    if (call.background) headers.set(BACKGROUND_HEADER, '1')
    return headers
  }

  async function send(
    method: HttpMethod,
    path: string,
    call: RequestOptions<unknown>,
    accept: string,
  ): Promise<RawResponse> {
    assertSafePath(path)
    if (call.bodySchema && call.body !== undefined) {
      const checked = call.bodySchema.safeParse(call.body)
      if (!checked.success) throw validationError(checked.error)
    }
    const hasBody = call.body !== undefined
    const init: RequestInit = {
      method,
      headers: headersFor(method, call, accept, hasBody),
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      ...(hasBody ? { body: JSON.stringify(call.body) } : {}),
      ...(call.signal ? { signal: call.signal } : {}),
    }
    let response: Response
    try {
      response = await fetchImpl(`${baseUrl}${path}${buildQuery(call.query)}`, init)
    } catch (error) {
      if (isAbortError(error) || call.signal?.aborted) throw error
      throw new ApiError({ status: 0, code: 'network_error', message: 'The server could not be reached.' })
    }
    const text = await response.text()
    return { response, text }
  }

  function parseJson(raw: RawResponse): unknown {
    if (raw.text.length === 0) return undefined
    if (!isJsonContentType(raw.response.headers.get('Content-Type'))) return undefined
    try {
      return JSON.parse(raw.text) as unknown
    } catch {
      return undefined
    }
  }

  function failureOf(raw: RawResponse, call: CallOptions): ApiError {
    const error = errorFromBody(raw.response.status, parseJson(raw), raw.response.headers)
    const access = call.access ?? 'session'
    const endsSession = access === 'session' && (call.endSessionOn401 ?? true)
    if (endsSession && raw.response.status === 401) options.onSessionEnded?.(error)
    if (access === 'session' && SESSION_STATE_CODES.has(error.code)) options.onSessionStateChanged?.(error)
    return error
  }

  async function exchange(
    method: HttpMethod,
    path: string,
    call: RequestOptions<unknown>,
    accept: string,
  ): Promise<RawResponse> {
    const raw = await send(method, path, call, accept)
    if (raw.response.ok) return raw
    const error = failureOf(raw, call)
    const mayReauth = (call.reauth ?? true) && (call.access ?? 'session') === 'session'
    if (error.code !== 'reauth_required' || !mayReauth || !options.requestReauth) throw error
    const confirmed = await options.requestReauth()
    if (!confirmed || call.signal?.aborted) throw error
    const retried = await send(method, path, call, accept)
    if (retried.response.ok) return retried
    throw failureOf(retried, call)
  }

  function invalidResponse(raw: RawResponse): ApiError {
    return new ApiError({
      status: raw.response.status,
      code: 'invalid_response',
      message: 'The server answered with an unexpected response.',
      requestId: raw.response.headers.get('X-Request-Id'),
    })
  }

  async function request<T>(
    method: HttpMethod,
    path: string,
    call: RequestOptions<T> & { schema: Schema<T> },
  ) {
    const raw = await exchange(method, path, call, 'application/json')
    const body = parseJson(raw)
    if (body === undefined) throw invalidResponse(raw)
    if (!validateResponses) return body as T
    const parsed = call.schema.safeParse(body)
    if (!parsed.success) throw invalidResponse(raw)
    return parsed.data
  }

  async function requestNoContent(
    method: HttpMethod,
    path: string,
    call: Omit<RequestOptions<never>, 'schema'> = {},
  ): Promise<void> {
    const raw = await exchange(method, path, call, 'application/json')
    if (raw.response.status !== 204 && raw.text.length > 0 && parseJson(raw) === undefined) {
      throw invalidResponse(raw)
    }
  }

  async function getText(path: string, accept: string, call: CallOptions = {}): Promise<TextResponse> {
    const raw = await exchange('GET', path, call, accept)
    const disposition = raw.response.headers.get('Content-Disposition') ?? ''
    return {
      text: raw.text,
      contentType: raw.response.headers.get('Content-Type') ?? '',
      fileName: FILE_NAME_PATTERN.exec(disposition)?.[1] ?? null,
    }
  }

  return {
    request,
    requestNoContent,
    get: (path, schema, call = {}) => request('GET', path, { ...call, schema }),
    post: (path, body, schema, call = {}) => request('POST', path, { ...call, body, schema }),
    put: (path, body, schema, call = {}) => request('PUT', path, { ...call, body, schema }),
    patch: (path, body, schema, call = {}) => request('PATCH', path, { ...call, body, schema }),
    getText,
  }
}

export async function unsubscribeEmail(token: string): Promise<void> {
  const response = await fetch('/v1/email/unsubscribe', {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  })
  if (response.status !== 204) throw new Error('Email unsubscribe request failed')
}
