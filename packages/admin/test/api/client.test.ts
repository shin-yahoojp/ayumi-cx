import {
  loginRequestSchema,
  loginResponseSchema,
  metaResponseSchema,
  sessionResponseSchema,
} from '@ayumi-cx/core'
import { describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  apiPath,
  buildQuery,
  collectPages,
  createApiClient,
  fetchSession,
  isApiError,
  type ApiClientOptions,
} from '../../src/api/index.js'

interface Captured {
  url: string
  init: RequestInit
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'req-1', ...headers },
  })
}

function errorBody(code: string, details?: { path: string; message: string }[]) {
  return {
    error: { code, message: 'Something went wrong.', requestId: 'req_1', ...(details ? { details } : {}) },
  }
}

function setup(responses: Response[], overrides: Partial<ApiClientOptions> = {}) {
  const calls: Captured[] = []
  const fetchFake = vi.fn((url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} })
    const next = responses.shift()
    if (!next) throw new Error('unexpected request')
    return Promise.resolve(next)
  })
  const client = createApiClient({
    fetch: fetchFake as unknown as typeof fetch,
    getCsrfToken: () => 'csrf-token',
    ...overrides,
  })
  return { client, calls, fetchFake }
}

const meta = {
  environment: 'prod',
  kind: 'production',
  version: '1.0.0',
  timezone: 'Asia/Tokyo',
  mfa: 'required',
  approval: 'required',
  singleSignOn: 'off',
  passwordSignIn: 'on',
  push: 'off',
}

describe('createApiClient', () => {
  it('sends same-origin GET requests without the CSRF header and parses the response', async () => {
    const { client, calls } = setup([jsonResponse(200, meta)])
    const result = await client.get('/meta', metaResponseSchema)
    expect(result.environment).toBe('prod')
    const call = calls[0]!
    expect(call.url).toBe('/v1/admin/meta')
    expect(call.init.credentials).toBe('same-origin')
    expect(call.init.mode).toBe('same-origin')
    expect(call.init.redirect).toBe('error')
    const headers = new Headers(call.init.headers)
    expect(headers.get('X-Ayumi-Csrf')).toBeNull()
    expect(headers.get('Accept')).toBe('application/json')
    expect(headers.get('Content-Type')).toBeNull()
  })

  it('adds the CSRF header and JSON content type to every state-changing request', async () => {
    const { client, calls } = setup([
      jsonResponse(200, { state: 'full' }),
      new Response(null, { status: 204 }),
    ])
    await client.post('/things', { name: 'a' }, loginResponseSchema)
    await client.requestNoContent('DELETE', '/things/1')
    for (const call of calls) {
      const headers = new Headers(call.init.headers)
      expect(headers.get('X-Ayumi-Csrf')).toBe('csrf-token')
      expect(headers.get('Content-Type')).toBe('application/json')
    }
    expect(calls[0]!.init.body).toBe('{"name":"a"}')
    expect(calls[1]!.init.body).toBeUndefined()
  })

  it('omits the CSRF header when no token is known', async () => {
    const { client, calls } = setup([jsonResponse(200, { state: 'full' })], { getCsrfToken: () => null })
    await client.post('/auth/login', {}, loginResponseSchema, { access: 'public' })
    expect(new Headers(calls[0]!.init.headers).get('X-Ayumi-Csrf')).toBeNull()
  })

  it('marks background requests', async () => {
    const { client, calls } = setup([jsonResponse(200, meta)])
    await client.get('/meta', metaResponseSchema, { background: true })
    expect(new Headers(calls[0]!.init.headers).get('X-Ayumi-Background')).toBe('1')
  })

  it('encodes the query and skips empty values', async () => {
    const { client, calls } = setup([jsonResponse(200, meta)])
    await client.get('/meta', metaResponseSchema, {
      query: { q: 'a b&c', status: '', cursor: null, limit: 5 },
    })
    expect(calls[0]!.url).toBe('/v1/admin/meta?q=a+b%26c&limit=5')
  })

  it('maps the error envelope to ApiError with status, code, details, request id and retry time', async () => {
    const { client } = setup([
      jsonResponse(429, errorBody('rate_limited', [{ path: 'email', message: 'Too many.' }]), {
        'Retry-After': '30',
      }),
    ])
    const error = await client.get('/meta', metaResponseSchema).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    const apiError = error as ApiError
    expect(apiError.status).toBe(429)
    expect(apiError.code).toBe('rate_limited')
    expect(apiError.requestId).toBe('req_1')
    expect(apiError.retryAfterSeconds).toBe(30)
    expect(apiError.fieldErrors()['email']).toBe('Too many.')
  })

  it('turns a malformed error body into invalid_response without echoing it', async () => {
    const { client } = setup([
      new Response('<html>secret-internals</html>', {
        status: 500,
        headers: { 'Content-Type': 'text/html' },
      }),
    ])
    const error = (await client
      .get('/meta', metaResponseSchema)
      .catch((caught: unknown) => caught)) as ApiError
    expect(error.code).toBe('invalid_response')
    expect(error.status).toBe(500)
    expect(error.message).not.toContain('secret')
  })

  it('rejects a successful response that does not match the schema', async () => {
    const { client } = setup([jsonResponse(200, { ...meta, extra: 'field' })])
    const error = (await client
      .get('/meta', metaResponseSchema)
      .catch((caught: unknown) => caught)) as ApiError
    expect(error.code).toBe('invalid_response')
  })

  it('rejects a successful response that is not JSON', async () => {
    const { client } = setup([new Response('{}', { status: 200, headers: { 'Content-Type': 'text/plain' } })])
    const error = (await client
      .get('/meta', metaResponseSchema)
      .catch((caught: unknown) => caught)) as ApiError
    expect(error.code).toBe('invalid_response')
  })

  it('reports a session that ended on 401 for session requests only', async () => {
    const onSessionEnded = vi.fn()
    const { client } = setup(
      [jsonResponse(401, errorBody('unauthenticated')), jsonResponse(401, errorBody('unauthenticated'))],
      { onSessionEnded },
    )
    await expect(client.get('/campaigns', metaResponseSchema)).rejects.toMatchObject({ status: 401 })
    expect(onSessionEnded).toHaveBeenCalledTimes(1)
    await expect(client.get('/auth/login', metaResponseSchema, { access: 'public' })).rejects.toMatchObject({
      code: 'unauthenticated',
    })
    expect(onSessionEnded).toHaveBeenCalledTimes(1)
  })

  it('reports a session that needs its second factor', async () => {
    const onSessionStateChanged = vi.fn()
    const { client } = setup([jsonResponse(403, errorBody('mfa_required'))], { onSessionStateChanged })
    await expect(client.get('/campaigns', metaResponseSchema)).rejects.toMatchObject({ code: 'mfa_required' })
    expect(onSessionStateChanged).toHaveBeenCalledTimes(1)
  })

  it('asks for re-authentication and retries once when it succeeds', async () => {
    const requestReauth = vi.fn(() => Promise.resolve(true))
    const { client, calls } = setup(
      [jsonResponse(403, errorBody('reauth_required')), jsonResponse(200, { state: 'full' })],
      { requestReauth },
    )
    const result = await client.post('/api-keys', { name: 'k' }, loginResponseSchema)
    expect(result.state).toBe('full')
    expect(requestReauth).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(2)
    expect(calls[1]!.init.body).toBe('{"name":"k"}')
  })

  it('does not retry when the operator cancels re-authentication', async () => {
    const requestReauth = vi.fn(() => Promise.resolve(false))
    const { client, calls } = setup([jsonResponse(403, errorBody('reauth_required'))], { requestReauth })
    await expect(client.post('/api-keys', {}, loginResponseSchema)).rejects.toMatchObject({
      code: 'reauth_required',
    })
    expect(calls).toHaveLength(1)
  })

  it('retries only once even when the server asks again', async () => {
    const requestReauth = vi.fn(() => Promise.resolve(true))
    const { client, calls } = setup(
      [jsonResponse(403, errorBody('reauth_required')), jsonResponse(403, errorBody('reauth_required'))],
      { requestReauth },
    )
    await expect(client.post('/api-keys', {}, loginResponseSchema)).rejects.toMatchObject({
      code: 'reauth_required',
    })
    expect(requestReauth).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(2)
  })

  it('does not prompt when re-authentication is disabled for the call', async () => {
    const requestReauth = vi.fn(() => Promise.resolve(true))
    const { client } = setup([jsonResponse(403, errorBody('reauth_required'))], { requestReauth })
    await expect(
      client.post('/auth/reauth', {}, loginResponseSchema, { reauth: false }),
    ).rejects.toBeInstanceOf(ApiError)
    expect(requestReauth).not.toHaveBeenCalled()
  })

  it('propagates an abort without wrapping it', async () => {
    const controller = new AbortController()
    const fetchFake = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'))
        })
      })
    })
    const client = createApiClient({ fetch: fetchFake as unknown as typeof fetch, getCsrfToken: () => null })
    const pending = client.get('/meta', metaResponseSchema, { signal: controller.signal })
    controller.abort()
    const error = await pending.catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(DOMException)
    expect((error as DOMException).name).toBe('AbortError')
    expect(fetchFake.mock.calls[0]![1]!.signal).toBe(controller.signal)
  })

  it('maps a network failure to network_error', async () => {
    const client = createApiClient({
      fetch: () => Promise.reject(new TypeError('offline')),
      getCsrfToken: () => null,
    })
    await expect(client.get('/meta', metaResponseSchema)).rejects.toMatchObject({
      code: 'network_error',
      status: 0,
    })
  })

  it('validates the body before sending and never sends an invalid one', async () => {
    const { client, fetchFake } = setup([])
    const error = await client
      .post('/x', { email: 'not-an-address', password: 'x' }, loginResponseSchema, {
        bodySchema: loginRequestSchema,
      })
      .catch((caught: unknown) => caught)
    expect(isApiError(error, 'validation_failed')).toBe(true)
    expect((error as ApiError).details[0]!.path).toBe('email')
    expect(JSON.stringify(error)).not.toContain('not-an-address')
    expect(fetchFake).not.toHaveBeenCalled()
  })

  it('refuses unsafe paths', async () => {
    const { client, fetchFake } = setup([])
    for (const path of ['campaigns', '//evil.example.org/x', '/a/../b', '/a?b=1', '/a#b', '/a\\b']) {
      await expect(client.get(path, metaResponseSchema)).rejects.toBeInstanceOf(TypeError)
    }
    expect(fetchFake).not.toHaveBeenCalled()
  })

  it('reads text downloads with a safe file name', async () => {
    const { client } = setup([
      new Response('a,b\n1,2\n', {
        status: 200,
        headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="report.csv"' },
      }),
    ])
    const result = await client.getText('/report', 'text/csv')
    expect(result).toEqual({ text: 'a,b\n1,2\n', contentType: 'text/csv', fileName: 'report.csv' })
  })
})

describe('Session end and re-authentication are separate options', () => {
  it('keeps the session on a 401 when endSessionOn401 is false and still offers re-authentication', async () => {
    const onSessionEnded = vi.fn()
    const requestReauth = vi.fn(() => Promise.resolve(true))
    const { client } = setup(
      [
        jsonResponse(401, errorBody('unauthenticated')),
        jsonResponse(403, errorBody('reauth_required')),
        jsonResponse(200, meta),
      ],
      { onSessionEnded, requestReauth },
    )
    await expect(
      client.post('/auth/mfa/confirm', {}, metaResponseSchema, { endSessionOn401: false }),
    ).rejects.toMatchObject({ status: 401 })
    expect(onSessionEnded).not.toHaveBeenCalled()
    await expect(
      client.post('/auth/mfa/confirm', {}, metaResponseSchema, { endSessionOn401: false }),
    ).resolves.toEqual(meta)
    expect(requestReauth).toHaveBeenCalledTimes(1)
  })

  it('ends the session on a 401 by default', async () => {
    const onSessionEnded = vi.fn()
    const { client } = setup([jsonResponse(401, errorBody('unauthenticated'))], { onSessionEnded })
    await expect(client.get('/campaigns', metaResponseSchema)).rejects.toMatchObject({ status: 401 })
    expect(onSessionEnded).toHaveBeenCalledTimes(1)
  })
})

describe('fetchSession', () => {
  it('returns null when there is no session', async () => {
    const onSessionEnded = vi.fn()
    const { client } = setup([jsonResponse(401, errorBody('unauthenticated'))], { onSessionEnded })
    await expect(fetchSession(client)).resolves.toBeNull()
    expect(onSessionEnded).not.toHaveBeenCalled()
  })

  it('rethrows other failures', async () => {
    const { client } = setup([jsonResponse(503, errorBody('unavailable'))])
    await expect(fetchSession(client)).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('parses with the session schema', () => {
    expect(sessionResponseSchema.safeParse({}).success).toBe(false)
  })
})

describe('paths and pages', () => {
  it('encodes every interpolated segment', () => {
    expect(apiPath`/campaigns/${'cmp_a/b?c'}/live`).toBe('/campaigns/cmp_a%2Fb%3Fc/live')
    expect(() => apiPath`/campaigns/${'..'}`).toThrow(TypeError)
    expect(() => apiPath`/campaigns/${''}`).toThrow(TypeError)
  })

  it('builds an empty query as an empty string', () => {
    expect(buildQuery({ a: undefined, b: '' })).toBe('')
    expect(buildQuery(undefined)).toBe('')
  })

  it('collects pages until the end and stops on a repeated cursor', async () => {
    const pages = new Map<string | null, { items: number[]; nextCursor: string | null }>([
      [null, { items: [1, 2], nextCursor: 'c1' }],
      ['c1', { items: [3], nextCursor: null }],
    ])
    const result = await collectPages((cursor) => Promise.resolve(pages.get(cursor)!))
    expect(result).toEqual({ items: [1, 2, 3], complete: true })
    const looping = await collectPages(() => Promise.resolve({ items: [1], nextCursor: 'same' }))
    expect(looping.complete).toBe(false)
    expect(looping.items).toEqual([1, 1])
    const limited = await collectPages((cursor) => Promise.resolve(pages.get(cursor)!), { maxItems: 1 })
    expect(limited).toEqual({ items: [1], complete: false })
  })
})
