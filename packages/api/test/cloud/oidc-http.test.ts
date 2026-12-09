import { describe, expect, it } from 'vitest'
import {
  ISSUER_CACHE_MS,
  KEY_REFRESH_INTERVAL_MS,
  MAX_ISSUER_RESPONSE_BYTES,
  createHttpIdentityIssuer,
  discoveryUrl,
  isAllowedEndpoint,
} from '../../src/drivers/oidc-http.js'
import type { IssuerFetch } from '../../src/drivers/oidc-http.js'
import { IssuerRefusedError, IssuerUnavailableError } from '../../src/kernel/ports/identity-issuer.js'
import { createFakeClock } from '../support/fake-clock.js'

const ISSUER = 'https://id.example.com/tenant'
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`
const DOCUMENT = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  jwks_uri: `${ISSUER}/keys`,
  response_types_supported: ['code'],
  code_challenge_methods_supported: ['S256'],
}
const KEYS = { keys: [{ kty: 'EC', crv: 'P-256', x: 'x', y: 'y', kid: 'k1' }] }

interface Call {
  readonly url: string
  readonly init: RequestInit
}

type Answer = Response | ((init: RequestInit) => Response | Promise<Response>)

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    ...init,
  })
}

function fakeFetch(answers: Record<string, Answer>): { calls: Call[]; fetch: IssuerFetch } {
  const calls: Call[] = []
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init })
      const answer = answers[url]
      if (answer === undefined) throw new TypeError(`unexpected address ${url}`)
      return typeof answer === 'function' ? answer(init) : answer.clone()
    },
  }
}

function issuerWith(answers: Record<string, Answer>, options: { timeoutMs?: number } = {}) {
  const clock = createFakeClock()
  const network = fakeFetch(answers)
  const issuer = createHttpIdentityIssuer({
    issuer: ISSUER,
    clientId: 'ayumi console',
    clientSecret: 's3cret:+/=',
    allowLoopbackHttp: false,
    clock,
    fetch: network.fetch,
    ...options,
  })
  return { issuer, clock, calls: network.calls }
}

function standard(extra: Record<string, Answer> = {}) {
  return { [DISCOVERY]: jsonResponse(DOCUMENT), [`${ISSUER}/keys`]: jsonResponse(KEYS), ...extra }
}

describe('discovery address and endpoint rules', () => {
  it('appends the well-known suffix after removing one final slash', () => {
    expect(discoveryUrl('https://id.example.com')).toBe(
      'https://id.example.com/.well-known/openid-configuration',
    )
    expect(discoveryUrl('https://id.example.com/t/')).toBe(
      'https://id.example.com/t/.well-known/openid-configuration',
    )
  })

  it('allows https, and http only on a loopback host when the local relaxations allow it', () => {
    expect(isAllowedEndpoint('https://id.example.com/token', false)).toBe(true)
    expect(isAllowedEndpoint('http://id.example.com/token', false)).toBe(false)
    expect(isAllowedEndpoint('http://127.0.0.1:9000/token', false)).toBe(false)
    expect(isAllowedEndpoint('http://127.0.0.1:9000/token', true)).toBe(true)
    expect(isAllowedEndpoint('http://id.example.com/token', true)).toBe(false)
    expect(isAllowedEndpoint('https://user:pw@id.example.com/token', false)).toBe(false)
    expect(isAllowedEndpoint('https://id.example.com/token#x', false)).toBe(false)
    expect(isAllowedEndpoint('ftp://id.example.com/token', false)).toBe(false)
    expect(isAllowedEndpoint('/token', false)).toBe(false)
  })
})

describe('createHttpIdentityIssuer', () => {
  it('reads the discovery document without cookies or redirects and keeps it for an hour', async () => {
    const { issuer, clock, calls } = issuerWith(standard())
    const [first, second] = await Promise.all([issuer.metadata(), issuer.metadata()])
    expect(first).toEqual({
      issuer: ISSUER,
      authorizationEndpoint: `${ISSUER}/authorize`,
      tokenEndpoint: `${ISSUER}/token`,
      jwksUri: `${ISSUER}/keys`,
      tokenAuthMethod: 'client_secret_basic',
    })
    expect(second).toBe(first)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit' })
    clock.advance(ISSUER_CACHE_MS - 1)
    await issuer.metadata()
    expect(calls).toHaveLength(1)
    clock.advance(1)
    await issuer.metadata()
    expect(calls).toHaveLength(2)
  })

  it.each([
    ['another issuer', { ...DOCUMENT, issuer: `${ISSUER}/` }],
    ['no code flow', { ...DOCUMENT, response_types_supported: ['id_token'] }],
    ['no S256', { ...DOCUMENT, code_challenge_methods_supported: ['plain'] }],
    ['an http token endpoint', { ...DOCUMENT, token_endpoint: 'http://id.example.com/token' }],
    ['a key set address with user information', { ...DOCUMENT, jwks_uri: 'https://a:b@id.example.com/keys' }],
    ['no authorization endpoint', { ...DOCUMENT, authorization_endpoint: undefined }],
    ['no client secret method', { ...DOCUMENT, token_endpoint_auth_methods_supported: ['private_key_jwt'] }],
  ])('refuses a discovery document with %s', async (_name, document) => {
    const { issuer } = issuerWith({ [DISCOVERY]: jsonResponse(document) })
    await expect(issuer.metadata()).rejects.toBeInstanceOf(IssuerUnavailableError)
  })

  it.each([
    ['a status other than 200', jsonResponse(DOCUMENT, { status: 302, headers: { location: 'https://x' } })],
    ['a server error', jsonResponse({}, { status: 500 })],
    [
      'a media type that is not JSON',
      new Response(JSON.stringify(DOCUMENT), { headers: { 'content-type': 'text/html' } }),
    ],
    ['text that is not JSON', new Response('{', { headers: { 'content-type': 'application/json' } })],
    ['a JSON array', jsonResponse([DOCUMENT])],
  ])('refuses %s and keeps nothing', async (_name, answer) => {
    let sent = 0
    const { issuer, calls } = issuerWith({
      [DISCOVERY]: () => {
        sent += 1
        return sent === 1 ? answer : jsonResponse(DOCUMENT)
      },
    })
    await expect(issuer.metadata()).rejects.toBeInstanceOf(IssuerUnavailableError)
    await expect(issuer.metadata()).resolves.toMatchObject({ issuer: ISSUER })
    expect(calls).toHaveLength(2)
  })

  it('accepts a JSON media type with a suffix', async () => {
    const answer = new Response(JSON.stringify(DOCUMENT), {
      headers: { 'content-type': 'application/jwk-set+json' },
    })
    await expect(issuerWith({ [DISCOVERY]: answer }).issuer.metadata()).resolves.toMatchObject({
      issuer: ISSUER,
    })
  })

  it('refuses an answer that declares more than 64 KiB', async () => {
    const answer = new Response('{}', {
      headers: {
        'content-type': 'application/json',
        'content-length': String(MAX_ISSUER_RESPONSE_BYTES + 1),
      },
    })
    await expect(issuerWith({ [DISCOVERY]: answer }).issuer.metadata()).rejects.toThrow(/too large/u)
  })

  it('stops reading an answer that grows beyond 64 KiB without declaring its length', async () => {
    let pulled = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1
        controller.enqueue(new Uint8Array(16_384).fill(0x20))
      },
    })
    const answer = new Response(stream, { headers: { 'content-type': 'application/json' } })
    await expect(issuerWith({ [DISCOVERY]: answer }).issuer.metadata()).rejects.toThrow(/too large/u)
    expect(pulled).toBeLessThanOrEqual(8)
  })

  it('gives up on an issuer that does not answer in time, even when the transport ignores the signal', async () => {
    let signal: AbortSignal | null = null
    const { issuer } = issuerWith(
      {
        [DISCOVERY]: (init: RequestInit) => {
          signal = init.signal ?? null
          return new Promise<Response>(() => undefined)
        },
      },
      { timeoutMs: 20 },
    )
    await expect(issuer.metadata()).rejects.toThrow(/in time/u)
    expect((signal as AbortSignal | null)?.aborted).toBe(true)
  })

  it('reports a transport failure as unavailable', async () => {
    const { issuer } = issuerWith({ [DISCOVERY]: () => Promise.reject(new TypeError('connection refused')) })
    await expect(issuer.metadata()).rejects.toBeInstanceOf(IssuerUnavailableError)
  })

  it('keeps the key set, shares one fetch and refreshes it at most once a minute', async () => {
    const { issuer, clock, calls } = issuerWith(standard())
    const keyCalls = () => calls.filter((call) => call.url.endsWith('/keys')).length
    const [keys] = await Promise.all([issuer.keys({ refresh: false }), issuer.keys({ refresh: true })])
    expect(keys).toEqual(KEYS.keys)
    expect(keyCalls()).toBe(1)
    await issuer.keys({ refresh: true })
    expect(keyCalls()).toBe(1)
    clock.advance(KEY_REFRESH_INTERVAL_MS)
    await issuer.keys({ refresh: false })
    expect(keyCalls()).toBe(1)
    await issuer.keys({ refresh: true })
    expect(keyCalls()).toBe(2)
  })

  it('considers at most 50 keys and refuses a key set without keys', async () => {
    const many = Array.from({ length: 60 }, (_, index) => ({ kty: 'EC', kid: `k${String(index)}` }))
    const { issuer } = issuerWith(standard({ [`${ISSUER}/keys`]: jsonResponse({ keys: many }) }))
    expect(await issuer.keys({ refresh: false })).toHaveLength(50)
    const empty = issuerWith(standard({ [`${ISSUER}/keys`]: jsonResponse({ keys: 'none' }) }))
    await expect(empty.issuer.keys({ refresh: false })).rejects.toBeInstanceOf(IssuerUnavailableError)
  })

  it('redeems a code with client_secret_basic and returns the ID token', async () => {
    const { issuer, calls } = issuerWith(
      standard({ [`${ISSUER}/token`]: jsonResponse({ id_token: 'a.b.c' }) }),
    )
    const token = await issuer.redeem({
      code: 'the-code',
      codeVerifier: 'verifier',
      redirectUri: 'https://a.example.com/admin/',
    })
    expect(token).toBe('a.b.c')
    const call = calls.find((entry) => entry.url.endsWith('/token'))
    expect(call?.init).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit' })
    const headers = call?.init.headers as Record<string, string>
    expect(headers.authorization).toBe(`Basic ${btoa('ayumi+console:s3cret%3A%2B%2F%3D')}`)
    expect(Object.fromEntries(new URLSearchParams(call?.init.body as string))).toEqual({
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: 'https://a.example.com/admin/',
      code_verifier: 'verifier',
    })
  })

  it('sends the client secret in the body when the issuer offers only client_secret_post', async () => {
    const document = { ...DOCUMENT, token_endpoint_auth_methods_supported: ['client_secret_post'] }
    const { issuer, calls } = issuerWith({
      [DISCOVERY]: jsonResponse(document),
      [`${ISSUER}/token`]: jsonResponse({ id_token: 'a.b.c' }),
    })
    await issuer.redeem({ code: 'c', codeVerifier: 'v', redirectUri: 'https://a.example.com/admin/' })
    const call = calls.find((entry) => entry.url.endsWith('/token'))
    expect((call?.init.headers as Record<string, string>).authorization).toBeUndefined()
    expect(new URLSearchParams(call?.init.body as string).get('client_secret')).toBe('s3cret:+/=')
  })

  it.each([
    ['a refused code', jsonResponse({ error: 'invalid_grant' }, { status: 400 })],
    ['an answer without an ID token', jsonResponse({ access_token: 'x' })],
    ['an ID token that is too long', jsonResponse({ id_token: 'a'.repeat(16_385) })],
  ])('treats %s as a refusal', async (_name, answer) => {
    const { issuer } = issuerWith(standard({ [`${ISSUER}/token`]: answer }))
    await expect(
      issuer.redeem({ code: 'c', codeVerifier: 'v', redirectUri: 'https://a.example.com/admin/' }),
    ).rejects.toBeInstanceOf(IssuerRefusedError)
  })

  it('treats a server error at the token endpoint as unavailable', async () => {
    const { issuer } = issuerWith(standard({ [`${ISSUER}/token`]: jsonResponse({}, { status: 503 }) }))
    await expect(
      issuer.redeem({ code: 'c', codeVerifier: 'v', redirectUri: 'https://a.example.com/admin/' }),
    ).rejects.toBeInstanceOf(IssuerUnavailableError)
  })
})
