import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createLambdaHandler } from '../../src/entry/lambda-adapter.js'
import type { HttpApiEvent } from '../../src/entry/lambda-adapter.js'

const ORIGIN = 'https://ayumi.example.com'

const RECORDED_GET: HttpApiEvent = {
  version: '2.0',
  rawPath: '/v1/admin/campaigns',
  rawQueryString: 'limit=10&cursor=abc',
  cookies: ['ayumi_session=one', 'ayumi_device=two'],
  headers: {
    accept: 'application/json',
    host: 'abc123.execute-api.ap-northeast-1.amazonaws.com',
    'x-ayumi-edge-auth': 'edge-value',
    'cloudfront-viewer-address': '203.0.113.10:443',
  },
  requestContext: { http: { method: 'GET', sourceIp: '198.51.100.7' } },
  isBase64Encoded: false,
}

const RECORDED_POST: HttpApiEvent = {
  version: '2.0',
  rawPath: '/v1/events',
  rawQueryString: '',
  headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://shop.example.com' },
  requestContext: { http: { method: 'POST', sourceIp: '198.51.100.7' } },
  body: Buffer.from('{"clientKey":"ck","events":[]}').toString('base64'),
  isBase64Encoded: true,
}

interface Seen {
  request: Request
  socketAddress: string | null
  body: string
}

function recorder(response: () => Response): {
  seen: Seen[]
  handler: ReturnType<typeof createLambdaHandler>
} {
  const seen: Seen[] = []
  const handler = createLambdaHandler(async (request, socketAddress) => {
    seen.push({ request, socketAddress, body: await request.text() })
    return response()
  }, ORIGIN)
  return { seen, handler }
}

describe('lambda adapter (API Gateway HTTP API, payload 2.0)', () => {
  it('rebuilds the request on the public origin with path, query, headers and cookies', async () => {
    const { seen, handler } = recorder(
      () => new Response('{"ok":true}', { headers: { 'content-type': 'application/json; charset=utf-8' } }),
    )
    const result = await handler(RECORDED_GET)
    const first = seen[0]
    expect(first?.request.url).toBe(`${ORIGIN}/v1/admin/campaigns?limit=10&cursor=abc`)
    expect(first?.request.method).toBe('GET')
    expect(first?.request.headers.get('cookie')).toBe('ayumi_session=one; ayumi_device=two')
    expect(first?.request.headers.get('x-ayumi-edge-auth')).toBe('edge-value')
    expect(first?.request.headers.get('cloudfront-viewer-address')).toBe('203.0.113.10:443')
    expect(first?.socketAddress).toBe('198.51.100.7')
    expect(result).toEqual({
      statusCode: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: '{"ok":true}',
      isBase64Encoded: false,
    })
  })

  it('decodes a base64 body', async () => {
    const { seen, handler } = recorder(() => new Response(null, { status: 204 }))
    const result = await handler(RECORDED_POST)
    expect(seen[0]?.body).toBe('{"clientKey":"ck","events":[]}')
    expect(seen[0]?.request.headers.get('content-type')).toBe('text/plain;charset=UTF-8')
    expect(result.statusCode).toBe(204)
    expect(result.body).toBe('')
  })

  it('passes a plain text body through', async () => {
    const { seen, handler } = recorder(() => new Response(null, { status: 204 }))
    await handler({ ...RECORDED_POST, body: '{"a":1}', isBase64Encoded: false })
    expect(seen[0]?.body).toBe('{"a":1}')
  })

  it('returns every Set-Cookie header in the cookies list', async () => {
    const { handler } = recorder(() => {
      const headers = new Headers({ 'content-type': 'application/json' })
      headers.append('set-cookie', '__Host-ayumi_session=a; Path=/; Secure; HttpOnly')
      headers.append('set-cookie', '__Host-ayumi_device=b; Path=/; Secure; HttpOnly')
      return new Response('{}', { headers })
    })
    const result = await handler(RECORDED_GET)
    expect(result.cookies).toEqual([
      '__Host-ayumi_session=a; Path=/; Secure; HttpOnly',
      '__Host-ayumi_device=b; Path=/; Secure; HttpOnly',
    ])
    expect(result.headers['set-cookie']).toBeUndefined()
  })

  it('returns a gzip body as base64 so the bytes survive', async () => {
    const payload = JSON.stringify({ items: 'x'.repeat(4000) })
    const { handler } = recorder(
      () =>
        new Response(gzipSync(payload), {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'content-encoding': 'gzip',
            vary: 'Accept-Encoding',
          },
        }),
    )
    const result = await handler({ ...RECORDED_GET, headers: { 'accept-encoding': 'gzip' } })
    expect(result.isBase64Encoded).toBe(true)
    expect(result.headers['content-encoding']).toBe('gzip')
    expect(gunzipSync(Buffer.from(result.body, 'base64')).toString()).toBe(payload)
  })

  it('returns an unknown content type as base64', async () => {
    const { handler } = recorder(
      () =>
        new Response(new Uint8Array([0, 255, 1]), {
          headers: { 'content-type': 'application/octet-stream' },
        }),
    )
    const result = await handler(RECORDED_GET)
    expect(result.isBase64Encoded).toBe(true)
    expect([...Buffer.from(result.body, 'base64')]).toEqual([0, 255, 1])
  })

  it('sends no body for HEAD', async () => {
    const { handler } = recorder(
      () => new Response('{"a":1}', { headers: { 'content-type': 'application/json' } }),
    )
    const result = await handler({ ...RECORDED_GET, requestContext: { http: { method: 'HEAD' } } })
    expect(result.body).toBe('')
  })

  it.each<[string, HttpApiEvent]>([
    ['no method', { ...RECORDED_GET, requestContext: {} }],
    ['an unknown method', { ...RECORDED_GET, requestContext: { http: { method: 'TRACE' } } }],
    ['no path', { ...RECORDED_GET, rawPath: undefined }],
    ['a relative path', { ...RECORDED_GET, rawPath: 'v1/health' }],
    ['a path that names another host', { ...RECORDED_GET, rawPath: '//attacker.example.org/v1/health' }],
    ['an oversized path', { ...RECORDED_GET, rawPath: `/${'a'.repeat(5000)}` }],
  ])('answers 400 for an event with %s, without calling the application', async (_label, event) => {
    const { seen, handler } = recorder(() => new Response(null))
    const result = await handler(event)
    expect(result.statusCode).toBe(400)
    expect(JSON.parse(result.body)).toMatchObject({ error: { code: 'validation_failed' } })
    expect(seen).toHaveLength(0)
  })

  it('keeps the request on the public origin whatever the Host header says', async () => {
    const { seen, handler } = recorder(() => new Response(null, { status: 204 }))
    await handler({ ...RECORDED_GET, headers: { host: 'attacker.example.org' } })
    expect(new URL(seen[0]?.request.url ?? '').origin).toBe(ORIGIN)
  })
})
