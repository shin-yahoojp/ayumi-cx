import { ERROR_CODES, errorResponseSchema, errorStatus } from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestApplication, TEST_SECOND_ORIGIN, TEST_WEB_ORIGIN, testSecret } from '../support/index.js'
import type { TestApplication, TestApplicationOverrides } from '../support/index.js'
import { INTERNAL_DETAIL, createProbeModule } from './probe.js'

const SECURE_ENVIRONMENT = { AYUMI_PUBLIC_URL: 'https://ayumi.example.com', AYUMI_CLOUD: 'gcp' }
const CORS_HEADERS = [
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-expose-headers',
  'access-control-max-age',
]

let open: TestApplication[] = []

async function start(overrides: TestApplicationOverrides = {}): Promise<TestApplication> {
  const test = await createTestApplication({ modules: [createProbeModule()], ...overrides })
  open.push(test)
  return test
}

afterEach(async () => {
  await Promise.all(open.map((test) => test.close()))
  open = []
})

function expectApiHeaders(response: Response): void {
  expect(response.headers.get('x-request-id')).toMatch(/^req_[0-9a-hjkmnp-tv-z]{26}$/)
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(response.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'")
}

async function expectError(
  response: Response,
  code: string,
): Promise<{ details?: { path: string; message: string }[] }> {
  const text = await response.text()
  const parsed = errorResponseSchema.parse(JSON.parse(text))
  expect(parsed.error.code).toBe(code)
  expect(response.status).toBe(errorStatus(parsed.error.code as (typeof ERROR_CODES)[number]))
  expect(parsed.error.requestId).toBe(response.headers.get('x-request-id'))
  expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
  expectApiHeaders(response)
  return parsed.error
}

describe('conventions of every response', () => {
  it('sends the request id and the fixed headers on success, errors and unknown paths', async () => {
    const test = await start()
    const responses = [
      await test.request('/v1/health'),
      await test.request('/v1/admin/fail/forbidden'),
      await test.request('/v1/nothing-here'),
      await test.request('/v1/admin/fail/error'),
      await test.request('/v1/events', {
        method: 'OPTIONS',
        headers: { Origin: TEST_WEB_ORIGIN, 'Access-Control-Request-Method': 'POST' },
      }),
    ]
    for (const response of responses) {
      expectApiHeaders(response)
      expect(response.headers.has('strict-transport-security')).toBe(false)
    }
    expect(responses.map((response) => response.status)).toEqual([200, 403, 404, 500, 204])
    expect(new Set(responses.map((response) => response.headers.get('x-request-id'))).size).toBe(5)
  })

  it('answers JSON with an explicit character set', async () => {
    const test = await start()
    const response = await test.request('/v1/health')
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await response.json()).toEqual({ status: 'ok' })
  })

  it('SEC-41: sends Strict-Transport-Security when the public URL uses https', async () => {
    const test = await start({ environment: SECURE_ENVIRONMENT })
    for (const path of ['/v1/health', '/v1/unknown', '/v1/admin/fail/internal_error']) {
      expect((await test.request(path)).headers.get('strict-transport-security')).toBe(
        'max-age=63072000; includeSubDomains',
      )
    }
  })

  it('never takes the request id from the request', async () => {
    const test = await start()
    const response = await test.request('/v1/health', { headers: { 'X-Request-Id': 'chosen-by-caller' } })
    expect(response.headers.get('x-request-id')).not.toBe('chosen-by-caller')
  })

  it('overrides headers a handler tries to weaken', async () => {
    const test = await start({
      modules: [
        {
          name: 'weak',
          routes: [
            {
              method: 'GET',
              path: '/v1/admin/weak',
              access: { kind: 'public' },
              handler: () =>
                new Response('{}', {
                  headers: {
                    'Cache-Control': 'public, max-age=3600',
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Credentials': 'true',
                    'X-Request-Id': 'forged',
                  },
                }),
            },
            {
              method: 'GET',
              path: '/v1/frozen',
              access: { kind: 'public' },
              handler: () => Response.redirect('https://example.com/'),
            },
          ],
        },
      ],
    })
    const response = await test.request('/v1/admin/weak', { headers: { Origin: TEST_WEB_ORIGIN } })
    expectApiHeaders(response)
    for (const header of CORS_HEADERS) expect(response.headers.has(header)).toBe(false)
    const frozen = await test.request('/v1/frozen')
    expect(frozen.status).toBe(500)
    await expectError(frozen, 'internal_error')
  })
})

describe('error model', () => {
  it.each(ERROR_CODES)('answers %s with its status and the one envelope', async (code) => {
    const test = await start()
    const response = await test.request(`/v1/admin/fail/${code}`)
    const error = await expectError(response, code)
    expect(error.details).toBeUndefined()
    expect(response.headers.get('retry-after')).toBe(code === 'rate_limited' ? '42' : null)
  })

  it.each([
    ['an unexpected error', 'error', 500, 'internal_error'],
    ['a thrown value that is not an error', 'string', 500, 'internal_error'],
    ['an unhandled write conflict', 'condition', 500, 'internal_error'],
    ['a code outside the catalogue', 'unknown-code', 500, 'internal_error'],
    ['a transient store failure', 'transient', 503, 'unavailable'],
  ])('turns %s into %s %s without any detail', async (_label, kind, status, code) => {
    const test = await start()
    const response = await test.request(`/v1/admin/fail/${kind}`)
    expect(response.status).toBe(status)
    const text = await response.clone().text()
    await expectError(response, code)
    for (const leak of [
      INTERNAL_DETAIL,
      'select',
      '/srv/app',
      'internal.ts',
      'stack',
      ' at ',
      'Error:',
      'node_modules',
      'ConditionFailed',
      'Transient',
    ]) {
      expect(text).not.toContain(leak)
    }
    expect(Object.keys(JSON.parse(text).error).sort()).toEqual(['code', 'message', 'requestId'])
  })

  it('SEC-59: logs unexpected errors by class and call site, never by message', async () => {
    const test = await start()
    const response = await test.request('/v1/admin/fail/error')
    const entry = test.logs.find((log) => log.event === 'request_failed')
    expect(entry).toMatchObject({
      level: 'error',
      requestId: response.headers.get('x-request-id'),
      route: '/v1/admin/fail/:kind',
      errorCode: 'internal_error',
      errorName: 'Error',
    })
    expect(String(entry?.errorStack)).toContain('probe.ts')
    expect(JSON.stringify(test.logs)).not.toContain('select')
    await test.request('/v1/admin/fail/transient')
    expect(test.logs.find((log) => log.event === 'request_unavailable')).toMatchObject({
      level: 'warn',
      errorName: 'TransientStoreError',
    })
    await test.request('/v1/admin/fail/forbidden')
    expect(test.logs.filter((log) => log.level === 'error')).toHaveLength(1)
  })

  it('turns zod issues into validation_failed without the offending values or keys', async () => {
    const test = await start()
    const response = await test.request('/v1/admin/fail/zod')
    const text = await response.clone().text()
    const error = await expectError(response, 'validation_failed')
    expect(error.details).toEqual([
      { path: 'name', message: 'is too large or too long' },
      { path: 'count', message: 'is missing or has the wrong type' },
      { path: '', message: 'has fields that are not known' },
    ])
    expect(text).not.toContain('private-value')
    expect(text).not.toContain('extra')
  })

  it('turns an invalid store cursor into validation_failed', async () => {
    const test = await start()
    const error = await expectError(await test.request('/v1/admin/fail/cursor'), 'validation_failed')
    expect(error.details).toEqual([{ path: 'cursor', message: 'is not a cursor of this list' }])
  })
})

describe('method and path allow-list', () => {
  it.each([
    ['GET', '/'],
    ['GET', '/v1'],
    ['GET', '/v1/'],
    ['GET', '/v2/health'],
    ['GET', '/health'],
    ['GET', '/v1/health/'],
    ['GET', '/v1/Health'],
    ['GET', '/v1/health/extra'],
    ['GET', '/v1//health'],
    ['GET', '/v1/health%2f'],
    ['GET', '/admin/index.html'],
    ['GET', '/v1/admin'],
    ['POST', '/v1/health'],
    ['PUT', '/v1/events'],
    ['DELETE', '/v1/events'],
    ['GET', '/v1/events'],
    ['PATCH', '/v1/admin/meta'],
    ['OPTIONS', '/v1/admin/meta'],
    ['OPTIONS', '/v1/admin/auth/login'],
    ['OPTIONS', '/v1/server/events'],
    ['OPTIONS', '/v1/unknown'],
    ['HEAD', '/v1/events'],
  ])('answers 404 not_found for %s %s', async (method, path) => {
    const test = await start()
    const response = await test.request(path, { method })
    expect(response.status).toBe(404)
    if (method !== 'HEAD') await expectError(response, 'not_found')
    for (const header of CORS_HEADERS) expect(response.headers.has(header)).toBe(false)
  })

  it('answers HEAD for a GET route without a body', async () => {
    const test = await start()
    const response = await test.request('/v1/health', { method: 'HEAD' })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('')
    expectApiHeaders(response)
  })

  it('matches a percent-encoded spelling of a path like the path itself, but keeps the edge exemption literal', async () => {
    const test = await start()
    expect((await test.request('/v1/%68ealth')).status).toBe(200)
    const guarded = await start({
      environment: { AYUMI_EDGE: 'required', AYUMI_CLIENT_ADDRESS_HEADER: 'x-edge-client' },
      secrets: { edge: testSecret(0x41) },
    })
    expect((await guarded.request('/v1/health')).status).toBe(200)
    expect((await guarded.request('/v1/%68ealth')).status).toBe(403)
  })

  it('ignores the query string when it matches a path', async () => {
    const test = await start()
    expect((await test.request('/v1/health?x=1&y=%2F')).status).toBe(200)
  })
})

describe('request bodies', () => {
  const KIB = 1024

  function envelope(test: TestApplication, size: number): string {
    const head = `{"clientKey":"${test.config.clientKeys.ios ?? ''}","platform":"ios","pad":"`
    return `${head}${'x'.repeat(size - head.length - 2)}"}`
  }

  function post(
    test: TestApplication,
    path: string,
    body: BodyInit,
    headers: Record<string, string>,
  ): Promise<Response> {
    return test.request(path, { method: 'POST', body, headers, duplex: 'half' } as RequestInit)
  }

  function stream(text: string, chunk = 65_536): ReadableStream<Uint8Array> {
    const bytes = new TextEncoder().encode(text)
    let offset = 0
    return new ReadableStream({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close()
          return
        }
        controller.enqueue(bytes.slice(offset, offset + chunk))
        offset += chunk
      },
    })
  }

  it('accepts a public body of exactly 256 KiB and refuses one byte more', async () => {
    const test = await start()
    const headers = { 'Content-Type': 'text/plain;charset=UTF-8' }
    expect((await post(test, '/v1/events', envelope(test, 256 * KIB), headers)).status).toBe(200)
    await expectError(
      await post(test, '/v1/events', envelope(test, 256 * KIB + 1), headers),
      'payload_too_large',
    )
  })

  it('refuses a declared length over the limit without reading the body', async () => {
    const test = await start()
    let pulled = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1
        controller.enqueue(new Uint8Array(1024))
      },
    })
    const response = await post(test, '/v1/events', body, {
      'Content-Type': 'application/json',
      'Content-Length': String(256 * KIB + 1),
    })
    await expectError(response, 'payload_too_large')
    expect(pulled).toBeLessThanOrEqual(1)
  })

  it('stops reading a stream without a declared length as soon as the limit is passed', async () => {
    const test = await start()
    let pulled = 0
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1
        controller.enqueue(new Uint8Array(64 * KIB).fill(0x20))
      },
      cancel() {
        cancelled = true
      },
    })
    const response = await post(test, '/v1/events', body, { 'Content-Type': 'application/json' })
    await expectError(response, 'payload_too_large')
    expect(pulled).toBeLessThanOrEqual(6)
    expect(cancelled).toBe(true)
  })

  it('enforces the limit on a streamed body that understates its length', async () => {
    const test = await start()
    const response = await post(test, '/v1/events', stream(envelope(test, 300 * KIB)), {
      'Content-Type': 'application/json',
      'Content-Length': '100',
    })
    await expectError(response, 'payload_too_large')
  })

  it('reads a streamed body within the limit', async () => {
    const test = await start()
    const response = await post(test, '/v1/events', stream(envelope(test, 200 * KIB), 999), {
      'Content-Type': 'application/json',
    })
    expect(response.status).toBe(200)
    expect((await response.json()).body.pad).toHaveLength(
      200 * KIB - envelope(test, 200 * KIB).indexOf('"pad":"') - 9,
    )
  })

  it('applies 256 KiB to server ingestion', async () => {
    const test = await start()
    const key = test.apiKey(test.addApiKey())
    expect((await key.post('/v1/server/events', `{"pad":"${'x'.repeat(256 * KIB - 10)}"}`)).status).toBe(200)
    await expectError(
      await key.post('/v1/server/events', `{"pad":"${'x'.repeat(256 * KIB - 9)}"}`),
      'payload_too_large',
    )
  })

  it('applies 1 MiB to admin bodies and 4 MiB to routes marked large', async () => {
    const test = await start()
    const operator = test.operator(await test.signIn())
    const padded = (size: number): string => `{"name":"n","pad":"${'x'.repeat(size - 21)}"}`
    await expectError(await operator.post('/v1/admin/segments', padded(1024 * KIB + 1)), 'payload_too_large')
    await expectError(await operator.post('/v1/admin/segments', padded(1024 * KIB)), 'validation_failed')
    expect((await operator.post('/v1/admin/campaigns', padded(4096 * KIB))).status).toBe(201)
    await expectError(await operator.post('/v1/admin/campaigns', padded(4096 * KIB + 1)), 'payload_too_large')
  })

  it.each([
    ['an empty body', ''],
    ['a truncated document', '{"clientKey":'],
    ['trailing text', '{} {}'],
    ['a comment', '{/* c */}'],
    ['single quotes', "{'a':1}"],
    ['a byte order mark', '﻿{}'],
    ['a bare word', 'undefined'],
  ])('answers invalid_json for %s', async (_label, body) => {
    const test = await start()
    await expectError(
      await post(test, '/v1/events', body, { 'Content-Type': 'application/json' }),
      'invalid_json',
    )
  })

  it('answers invalid_json for bytes that are not UTF-8', async () => {
    const test = await start()
    const body = new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0x22, 0x7d])
    await expectError(
      await post(test, '/v1/events', body, { 'Content-Type': 'application/json' }),
      'invalid_json',
    )
  })

  it('accepts 16 levels of nesting and refuses 17 before parsing', async () => {
    const test = await start()
    const nested = (depth: number): string => {
      const key = test.config.clientKeys.ios ?? ''
      return `{"clientKey":"${key}","platform":"ios","deep":${'['.repeat(depth - 1)}"]}[{"${']'.repeat(depth - 1)}}`
    }
    const headers = { 'Content-Type': 'application/json' }
    expect((await post(test, '/v1/events', nested(16), headers)).status).toBe(200)
    const error = await expectError(await post(test, '/v1/events', nested(17), headers), 'validation_failed')
    expect(error.details).toEqual([{ path: '', message: 'is nested deeper than 16 levels' }])
  })

  it('refuses a body made of 200,000 opening brackets without overflowing the stack', async () => {
    const test = await start()
    const response = await post(test, '/v1/events', '['.repeat(200_000), {
      'Content-Type': 'application/json',
    })
    await expectError(response, 'validation_failed')
  })

  it('refuses a content length that is not a number', async () => {
    const test = await start()
    const response = await post(test, '/v1/events', stream('{}'), {
      'Content-Type': 'application/json',
      'Content-Length': '12abc',
    })
    await expectError(response, 'validation_failed')
  })

  it('refuses compressed request bodies', async () => {
    const test = await start()
    for (const encoding of ['gzip', 'br', 'deflate', 'identity, gzip']) {
      const response = await post(test, '/v1/events', envelope(test, 200), {
        'Content-Type': 'application/json',
        'Content-Encoding': encoding,
      })
      await expectError(response, 'unsupported_media_type')
    }
    expect(
      (
        await post(test, '/v1/events', envelope(test, 200), {
          'Content-Type': 'application/json',
          'Content-Encoding': 'identity',
        })
      ).status,
    ).toBe(200)
  })

  it('does not read the body of a route that declares none', async () => {
    const test = await start()
    const operator = test.operator(await test.signIn())
    const response = await operator.post('/v1/admin/auth/logout', 'x'.repeat(2 * 1024 * KIB))
    expect(response.status).toBe(204)
  })
})

describe('media types', () => {
  it.each([
    ['text/plain;charset=UTF-8', 200],
    ['text/plain', 200],
    ['TEXT/PLAIN; charset="utf-8"', 200],
    ['application/json', 200],
    ['application/json; charset=utf-8', 200],
    ['application/json;charset=iso-8859-1', 415],
    ['text/plain;charset=shift_jis', 415],
    ['application/x-www-form-urlencoded', 415],
    ['multipart/form-data; boundary=x', 415],
    ['text/html', 415],
    ['application/jsonp', 415],
    ['application/json, text/plain', 415],
    ['', 415],
  ])('public endpoints answer %j with %i', async (contentType, status) => {
    const test = await start()
    const headers: Record<string, string> = contentType === '' ? {} : { 'Content-Type': contentType }
    const body = new TextEncoder().encode(
      JSON.stringify({ clientKey: test.config.clientKeys.android, platform: 'android' }),
    )
    const response = await test.request('/v1/events', { method: 'POST', body, headers })
    expect(response.status).toBe(status)
    if (status === 415) await expectError(response, 'unsupported_media_type')
  })

  it('server ingestion takes application/json only', async () => {
    const test = await start()
    const key = test.apiKey(test.addApiKey())
    expect((await key.post('/v1/server/events', {})).status).toBe(200)
    await expectError(
      await key.post('/v1/server/events', {}, { headers: { 'Content-Type': 'text/plain' } }),
      'unsupported_media_type',
    )
  })

  it('an admin write with another media type fails the request forgery check', async () => {
    const test = await start()
    const operator = test.operator(await test.signIn())
    for (const contentType of [
      'text/plain',
      'application/x-www-form-urlencoded',
      'multipart/form-data',
      'application/json;charset=latin1',
    ]) {
      await expectError(
        await operator.post(
          '/v1/admin/segments',
          { name: 'n' },
          { headers: { 'Content-Type': contentType } },
        ),
        'csrf_failed',
      )
    }
  })
})

describe('cross-origin access', () => {
  const preflight = (origin: string | null, method: string | null = 'POST'): RequestInit => ({
    method: 'OPTIONS',
    headers: {
      ...(origin === null ? {} : { Origin: origin }),
      ...(method === null ? {} : { 'Access-Control-Request-Method': method }),
      'Access-Control-Request-Headers': 'content-type',
    },
  })

  it.each([TEST_WEB_ORIGIN, TEST_SECOND_ORIGIN])(
    'answers the preflight of the allowed origin %s with 204',
    async (origin) => {
      const test = await start()
      for (const path of ['/v1/events', '/v1/decide']) {
        const response = await test.request(path, preflight(origin))
        expect(response.status).toBe(204)
        expect(await response.text()).toBe('')
        expect(response.headers.get('access-control-allow-origin')).toBe(origin)
        expect(response.headers.get('access-control-allow-methods')).toBe('POST')
        expect(response.headers.get('access-control-allow-headers')).toBe('Content-Type')
        expect(response.headers.get('access-control-max-age')).toBe('600')
        expect(response.headers.get('access-control-expose-headers')).toBe('Retry-After')
        expect(response.headers.get('vary')).toBe('Origin')
        expect(response.headers.has('access-control-allow-credentials')).toBe(false)
      }
    },
  )

  it.each([
    ['another origin', 'https://evil.example.org'],
    ['the same host with another scheme', 'http://shop.example.com'],
    ['the same host with a port', 'https://shop.example.com:8443'],
    ['a subdomain', 'https://www.shop.example.com'],
    ['a suffix match', 'https://shop.example.com.evil.example.org'],
    ['the opaque origin', 'null'],
    ['a wildcard', '*'],
    ['upper case', 'HTTPS://SHOP.EXAMPLE.COM'],
    ['no origin', null],
  ])('refuses the preflight of %s without CORS headers', async (_label, origin) => {
    const test = await start()
    const response = await test.request('/v1/events', preflight(origin))
    await expectError(response, 'origin_not_allowed')
    for (const header of CORS_HEADERS) expect(response.headers.has(header)).toBe(false)
    expect(response.headers.get('vary')).toBe('Origin')
  })

  it('refuses a preflight for a method the path does not have, and one without a requested method', async () => {
    const test = await start()
    expect((await test.request('/v1/events', preflight(TEST_WEB_ORIGIN, 'DELETE'))).status).toBe(403)
    expect((await test.request('/v1/events', preflight(TEST_WEB_ORIGIN, null))).status).toBe(403)
    expect((await test.request('/v1/health', preflight(TEST_WEB_ORIGIN, 'GET'))).status).toBe(204)
    expect((await test.request('/v1/health', preflight(TEST_WEB_ORIGIN, 'POST'))).status).toBe(403)
  })

  it('adds the origin to answers for allowed origins, also to errors', async () => {
    const test = await start()
    const ok = await test.client('web').post('/v1/events')
    const rejected = await test.request('/v1/events', {
      method: 'POST',
      headers: { Origin: TEST_WEB_ORIGIN, 'Content-Type': 'text/html' },
      body: '{}',
    })
    const limited = await test.request('/v1/fail/rate_limited', { headers: { Origin: TEST_WEB_ORIGIN } })
    expect([ok.status, rejected.status, limited.status]).toEqual([200, 415, 429])
    for (const response of [ok, rejected, limited]) {
      expect(response.headers.get('access-control-allow-origin')).toBe(TEST_WEB_ORIGIN)
      expect(response.headers.get('access-control-expose-headers')).toBe('Retry-After')
      expect(response.headers.get('vary')).toBe('Origin')
      expect(response.headers.has('access-control-allow-credentials')).toBe(false)
      expect(response.headers.has('access-control-allow-methods')).toBe(false)
    }
    expect(limited.headers.get('retry-after')).toBe('42')
  })

  it('sends no CORS header to other origins and to requests without an origin', async () => {
    const test = await start()
    const foreign = await test.client('ios', 'https://evil.example.org').post('/v1/events')
    const none = await test.client('ios').post('/v1/events')
    expect([foreign.status, none.status]).toEqual([200, 200])
    for (const response of [foreign, none]) {
      for (const header of CORS_HEADERS) expect(response.headers.has(header)).toBe(false)
      expect(response.headers.get('vary')).toBe('Origin')
    }
  })

  it('never sends CORS headers from the admin API or server ingestion', async () => {
    const test = await start()
    const operator = test.operator(await test.signIn())
    const key = test.apiKey(test.addApiKey())
    const withOrigin = { headers: { Origin: TEST_WEB_ORIGIN } }
    const responses = [
      await test.request('/v1/admin/meta', withOrigin),
      await operator.get('/v1/admin/campaigns', withOrigin),
      await test.request('/v1/admin/auth/login', preflight(TEST_WEB_ORIGIN)),
      await test.request('/v1/admin/auth/login', {
        method: 'POST',
        headers: { Origin: TEST_WEB_ORIGIN, 'Content-Type': 'application/json' },
        body: '{}',
      }),
      await key.post('/v1/server/events', {}, withOrigin),
      await test.request('/v1/server/events', preflight(TEST_WEB_ORIGIN)),
    ]
    expect(responses.map((response) => response.status)).toEqual([200, 200, 404, 403, 200, 404])
    for (const response of responses) {
      for (const header of CORS_HEADERS) expect(response.headers.has(header)).toBe(false)
      expect(response.headers.has('vary')).toBe(false)
    }
  })

  it('allows no origin at all when the list is empty', async () => {
    const test = await start({ environment: { AYUMI_ALLOWED_ORIGINS: '' } })
    expect((await test.request('/v1/events', preflight(TEST_WEB_ORIGIN))).status).toBe(403)
    await expectError(await test.client('web', TEST_WEB_ORIGIN).post('/v1/events'), 'origin_not_allowed')
  })
})

describe('edge secret', () => {
  const current = testSecret(0x51)
  const previous = testSecret(0x52)
  const edge = {
    environment: { AYUMI_EDGE: 'required', AYUMI_CLIENT_ADDRESS_HEADER: 'X-Edge-Client' },
    secrets: { edge: `${current},${previous}` },
  }

  it.each([
    ['GET', '/v1/admin/meta'],
    ['POST', '/v1/events'],
    ['OPTIONS', '/v1/events'],
    ['POST', '/v1/server/events'],
    ['GET', '/v1/unknown'],
    ['HEAD', '/v1/health'],
    ['POST', '/v1/health'],
    ['GET', '/v1/health/'],
  ])('refuses %s %s that did not pass the edge', async (method, path) => {
    const test = await start(edge)
    const response = await test.request(path, { method })
    expect(response.status).toBe(403)
    if (method !== 'HEAD') await expectError(response, 'edge_required')
    for (const header of CORS_HEADERS) expect(response.headers.has(header)).toBe(false)
  })

  it.each([
    ['a wrong secret', testSecret(0x53)],
    ['an empty header', ''],
    ['a prefix of the secret', current.slice(0, -1)],
    ['the secret with a suffix', `${current}x`],
    ['both secrets in one header', `${current},${previous}`],
    ['a header of 5,000 characters', 'A'.repeat(5000)],
  ])('refuses %s', async (_label, value) => {
    const test = await start(edge)
    await expectError(
      await test.request('/v1/admin/meta', { headers: { 'X-Ayumi-Edge-Auth': value } }),
      'edge_required',
    )
  })

  it('accepts the current and the previous secret', async () => {
    const test = await start(edge)
    for (const secret of [current, previous]) {
      expect(
        (await test.request('/v1/admin/meta', { headers: { 'X-Ayumi-Edge-Auth': secret } })).status,
      ).toBe(200)
    }
  })

  it('lets GET /v1/health through without the header, and nothing else', async () => {
    const test = await start(edge)
    expect((await test.request('/v1/health')).status).toBe(200)
    expect((await test.request('/v1/health?probe=1')).status).toBe(200)
    expect((await test.request('/v1/address')).status).toBe(403)
  })

  it('does not look at the header when no edge is configured', async () => {
    const test = await start()
    expect(
      (await test.request('/v1/admin/meta', { headers: { 'X-Ayumi-Edge-Auth': 'anything' } })).status,
    ).toBe(200)
  })

  it('refuses every request when the edge is required but no secret is loaded', async () => {
    const test = await start({ environment: edge.environment })
    await expectError(
      await test.request('/v1/admin/meta', { headers: { 'X-Ayumi-Edge-Auth': '' } }),
      'edge_required',
    )
    await expectError(await test.request('/v1/admin/meta'), 'edge_required')
  })
})

describe('admin address allow-list (SEC-26)', () => {
  const restricted = { environment: { AYUMI_ADMIN_ALLOWED_ADDRESSES: '203.0.113.0/24,2001:db8:1::/48' } }

  function from(socketAddress: string) {
    return { socketAddress }
  }

  it.each([
    ['GET', '/v1/admin/meta'],
    ['POST', '/v1/admin/auth/login'],
    ['GET', '/v1/admin/auth/session'],
    ['GET', '/v1/admin/campaigns'],
    ['DELETE', '/v1/admin/campaigns/cmp_1'],
    ['GET', '/v1/admin/unknown'],
    ['OPTIONS', '/v1/admin/meta'],
    ['GET', '/v1/admin'],
    ['GET', '/v1/%61dmin/meta'],
  ])('refuses %s %s from an address outside the ranges before anything else', async (method, path) => {
    const test = await start(restricted)
    const response = await test.request(path, { method }, from('198.51.100.7'))
    await expectError(response, 'address_not_allowed')
    for (const header of CORS_HEADERS) expect(response.headers.has(header)).toBe(false)
  })

  it('answers the admin API from an address inside the ranges, at both ends of a range', async () => {
    const test = await start(restricted)
    for (const address of [
      '203.0.113.0',
      '203.0.113.255',
      '2001:db8:1::',
      '2001:db8:1:ffff:ffff:ffff:ffff:ffff',
    ]) {
      expect((await test.request('/v1/admin/meta', {}, from(address))).status, address).toBe(200)
    }
    for (const address of ['203.0.112.255', '203.0.114.0', '2001:db8:2::', '2001:db8:0:ffff::1']) {
      await expectError(await test.request('/v1/admin/meta', {}, from(address)), 'address_not_allowed')
    }
  })

  it('matches an IPv6 address before its reduction to /64', async () => {
    const test = await start({ environment: { AYUMI_ADMIN_ALLOWED_ADDRESSES: '2001:db8:1:2::5/128' } })
    expect((await test.request('/v1/admin/meta', {}, from('2001:db8:1:2::5'))).status).toBe(200)
    await expectError(
      await test.request('/v1/admin/meta', {}, from('2001:db8:1:2::6')),
      'address_not_allowed',
    )
  })

  it('treats an IPv4-mapped IPv6 address as its IPv4 address', async () => {
    const test = await start(restricted)
    expect((await test.request('/v1/admin/meta', {}, from('::ffff:203.0.113.9'))).status).toBe(200)
  })

  it('refuses a request whose address is unknown, even when every address is listed', async () => {
    const test = await start({ environment: { AYUMI_ADMIN_ALLOWED_ADDRESSES: '0.0.0.0/0,::/0' } })
    expect((await test.request('/v1/admin/meta', {}, from('198.51.100.7'))).status).toBe(200)
    expect((await test.request('/v1/admin/meta', {}, from('2001:db8::1'))).status).toBe(200)
    await expectError(await test.request('/v1/admin/meta'), 'address_not_allowed')
    await expectError(await test.request('/v1/admin/meta', {}, from('not-an-address')), 'address_not_allowed')
  })

  it('does not take the address from a forwarding header that is not trusted', async () => {
    const test = await start(restricted)
    const response = await test.request(
      '/v1/admin/meta',
      { headers: { 'X-Forwarded-For': '203.0.113.7' } },
      from('198.51.100.7'),
    )
    await expectError(response, 'address_not_allowed')
  })

  it('reads the address the edge set, and only after the edge secret was verified', async () => {
    const secret = testSecret(0x71)
    const test = await start({
      environment: {
        ...restricted.environment,
        AYUMI_EDGE: 'required',
        AYUMI_CLIENT_ADDRESS_HEADER: 'X-Edge-Client',
      },
      secrets: { edge: secret },
    })
    const through = { 'X-Ayumi-Edge-Auth': secret, 'X-Edge-Client': '203.0.113.7:443' }
    expect((await test.request('/v1/admin/meta', { headers: through }, from('198.51.100.7'))).status).toBe(
      200,
    )
    const outside = { 'X-Ayumi-Edge-Auth': secret, 'X-Edge-Client': '198.51.100.7:443' }
    await expectError(
      await test.request('/v1/admin/meta', { headers: outside }, from('203.0.113.7')),
      'address_not_allowed',
    )
    await expectError(
      await test.request(
        '/v1/admin/meta',
        { headers: { 'X-Edge-Client': '203.0.113.7' } },
        from('203.0.113.7'),
      ),
      'edge_required',
    )
  })

  it('leaves the health check, measurement, delivery and server routes alone', async () => {
    const test = await start(restricted)
    const outside = from('198.51.100.7')
    expect((await test.request('/v1/health', {}, outside)).status).toBe(200)
    expect((await test.request('/v1/address', {}, outside)).status).toBe(200)
    const events = await test.client('web', TEST_WEB_ORIGIN).post('/v1/events', {}, { bindings: outside })
    expect(events.status).toBe(200)
    const options = {
      method: 'OPTIONS',
      headers: { Origin: TEST_WEB_ORIGIN, 'Access-Control-Request-Method': 'POST' },
    }
    expect((await test.request('/v1/events', options, outside)).status).toBe(204)
    const server = await test.request('/v1/server/events', { method: 'POST' }, outside)
    expect(((await server.json()) as { error: { code: string } }).error.code).not.toBe('address_not_allowed')
  })

  it('places no restriction while the list is empty', async () => {
    const test = await start({ environment: { AYUMI_ADMIN_ALLOWED_ADDRESSES: '' } })
    expect((await test.request('/v1/admin/meta', {}, from('198.51.100.7'))).status).toBe(200)
    expect((await test.request('/v1/admin/meta')).status).toBe(200)
  })
})

describe('client address', () => {
  async function address(test: TestApplication, headers: Record<string, string>, socketAddress?: string) {
    const response = await test.request(
      '/v1/address',
      { headers },
      socketAddress === undefined ? {} : { socketAddress },
    )
    return (await response.json()) as {
      known: boolean
      value: string | null
      limiterKey: string
      printed: string
    }
  }

  it('uses the socket address when no proxy is trusted and ignores forwarding headers', async () => {
    const test = await start()
    const result = await address(
      test,
      { 'X-Forwarded-For': '198.51.100.9', 'X-Edge-Client': '198.51.100.8' },
      '203.0.113.7',
    )
    expect(result).toMatchObject({ known: true, value: '203.0.113.7' })
    expect(result.limiterKey).toMatch(/^address:[A-Za-z0-9_-]{43}$/)
    expect(result.limiterKey).not.toContain('203')
    expect(result.printed).toBe('[client-address] "[client-address]"')
  })

  it('shares one limiter key between requests whose address is unknown', async () => {
    const test = await start()
    expect(await address(test, {})).toMatchObject({
      known: false,
      value: null,
      limiterKey: 'address:unknown',
    })
    expect(await address(test, {}, 'not-an-address')).toMatchObject({
      known: false,
      limiterKey: 'address:unknown',
    })
  })

  it.each([
    [1, '198.51.100.1, 198.51.100.2, 198.51.100.3', '198.51.100.3'],
    [2, '198.51.100.1, 198.51.100.2, 198.51.100.3', '198.51.100.2'],
    [3, '198.51.100.1,198.51.100.2,198.51.100.3', '198.51.100.1'],
    [4, '198.51.100.1, 198.51.100.2, 198.51.100.3', null],
    [1, '', null],
    [1, 'unknown', null],
    [2, 'spoofed, 198.51.100.2, 198.51.100.3', '198.51.100.2'],
  ])('with %i trusted hops reads X-Forwarded-For %j as %j', async (hops, forwarded, expected) => {
    const test = await start({ environment: { AYUMI_TRUSTED_PROXY_HOPS: String(hops) } })
    const result = await address(test, forwarded === '' ? {} : { 'X-Forwarded-For': forwarded }, '10.0.0.1')
    expect(result.value).toBe(expected)
    expect(result.known).toBe(expected !== null)
  })

  it.each([
    ['203.0.113.7:51234', '203.0.113.7'],
    [' 203.0.113.7 ', '203.0.113.7'],
    ['[2001:db8:1:2:3:4:5:6]:443', '2001:db8:1:2::/64'],
    ['2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:db8:1:2::/64'],
    ['2001:DB8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['[::ffff:203.0.113.7]:8080', '203.0.113.7'],
    ['203.0.113.256', null],
    ['203.0.113', null],
    ['2001:db8::g', null],
    ['example.com', null],
    ['203.0.113.7, 198.51.100.1', null],
    ['', null],
    ['1'.repeat(65), null],
  ])('normalizes the edge header value %j to %j', async (value, expected) => {
    const secret = testSecret(0x61)
    const test = await start({
      environment: { AYUMI_EDGE: 'required', AYUMI_CLIENT_ADDRESS_HEADER: 'X-Edge-Client' },
      secrets: { edge: secret },
    })
    const result = await address(
      test,
      { 'X-Ayumi-Edge-Auth': secret, 'X-Edge-Client': value, 'X-Forwarded-For': '198.51.100.9' },
      '10.0.0.1',
    )
    expect(result.value).toBe(expected)
  })

  it('gives one limiter key to a /64 network and different keys to different addresses', async () => {
    const test = await start()
    const first = await address(test, {}, '2001:db8:1:2::1')
    const sameNetwork = await address(test, {}, '2001:db8:1:2:ffff::9')
    const otherNetwork = await address(test, {}, '2001:db8:1:3::1')
    const again = await address(test, {}, '2001:db8:1:2::1')
    expect(sameNetwork.limiterKey).toBe(first.limiterKey)
    expect(again.limiterKey).toBe(first.limiterKey)
    expect(otherNetwork.limiterKey).not.toBe(first.limiterKey)
  })

  it('derives limiter keys under a key that differs per process', async () => {
    const one = await start({ seed: 1 })
    const two = await start({ seed: 2 })
    expect((await address(one, {}, '203.0.113.7')).limiterKey).not.toBe(
      (await address(two, {}, '203.0.113.7')).limiterKey,
    )
  })

  it('does not trust the edge header on the health check that skipped the edge', async () => {
    const test = await start({
      modules: [
        {
          name: 'health',
          routes: [
            {
              method: 'GET',
              path: '/v1/health',
              access: { kind: 'public' },
              handler: (c) => new Response(JSON.stringify({ known: c.get('clientAddress').known })),
            },
          ],
        },
      ],
      environment: { AYUMI_EDGE: 'required', AYUMI_CLIENT_ADDRESS_HEADER: 'X-Edge-Client' },
      secrets: { edge: testSecret(0x61) },
    })
    const response = await test.request(
      '/v1/health',
      { headers: { 'X-Edge-Client': '203.0.113.7' } },
      { socketAddress: '203.0.113.8' },
    )
    expect(await response.json()).toEqual({ known: false })
  })
})

describe('request log', () => {
  it('writes one line per request with the route template and nothing that identifies the caller', async () => {
    const test = await start()
    const session = await test.signIn()
    test.clock.advance(1)
    await test.operator(session).get('/v1/admin/campaigns/cmp_01jdqz4x8f000000000000000a', {
      query: { secret: 'query-value' },
      bindings: { socketAddress: '203.0.113.7' },
    })
    await test.client('web').post('/v1/events', { visitorId: 'visitor-0000-0000-0000' })
    await test.request('/v1/private/path-value?token=abc')
    const requests = test.logs.filter((log) => log.event === 'request')
    expect(requests.map((log) => [log.method, log.route, log.status])).toEqual([
      ['GET', '/v1/admin/campaigns/:id', 200],
      ['POST', '/v1/events', 200],
      ['GET', 'unmatched', 404],
    ])
    for (const log of requests) {
      expect(Object.keys(log).sort()).toEqual([
        'durationMs',
        'event',
        'level',
        'method',
        'requestId',
        'route',
        'status',
        'time',
      ])
      expect(log.durationMs).toBe(0)
    }
    const text = JSON.stringify(test.logs)
    for (const hidden of [
      'cmp_01jdqz',
      'query-value',
      'visitor-0000',
      'path-value',
      'abc',
      '203.0.113.7',
      session.token,
      session.operatorId,
      TEST_WEB_ORIGIN,
      'ck_web_',
    ]) {
      expect(text).not.toContain(hidden)
    }
  })

  it('measures the duration with the clock', async () => {
    const test = await start({
      modules: [
        {
          name: 'slow',
          routes: [
            {
              method: 'GET',
              path: '/v1/slow',
              access: { kind: 'public' },
              handler: () => {
                test.clock.advance(250)
                return new Response('{}')
              },
            },
          ],
        },
      ],
    })
    await test.request('/v1/slow')
    expect(test.logs.find((log) => log.event === 'request')).toMatchObject({
      durationMs: 250,
      time: '2026-12-01T00:00:00.250Z',
    })
  })

  it('records an unusual method as OTHER', async () => {
    const test = await start()
    await test.request('/v1/health', { method: 'PROPFIND' })
    expect(test.logs.find((log) => log.event === 'request')).toMatchObject({ method: 'OTHER', status: 404 })
  })
})
