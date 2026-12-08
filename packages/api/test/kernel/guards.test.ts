import { ROLES, hasPermission } from '@ayumi-cx/core'
import type { Role, SessionState } from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { TransientStoreError } from '../../src/kernel/ports/document-store.js'
import { REAUTH_WINDOW_MS } from '../../src/kernel/security/access.js'
import { csrfToken } from '../../src/kernel/security/guards.js'
import { TEST_CLIENT_KEYS, TEST_WEB_ORIGIN, createTestApplication } from '../support/index.js'
import type { TestApplication, TestApplicationOverrides, TestSession } from '../support/index.js'
import { createProbeModule } from './probe.js'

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

async function codeOf(response: Response): Promise<string> {
  if (response.status < 400) return String(response.status)
  return ((await response.json()) as { error: { code: string } }).error.code
}

function writeInit(
  test: TestApplication,
  session: TestSession | null,
  headers: Record<string, string | null>,
): RequestInit {
  const merged: Record<string, string | null> = {
    'Content-Type': 'application/json',
    Origin: test.config.publicUrl,
    ...(session === null ? {} : { Cookie: session.cookie, 'X-Ayumi-Csrf': session.csrf }),
    ...headers,
  }
  const kept = Object.entries(merged).filter((entry): entry is [string, string] => entry[1] !== null)
  return { method: 'POST', headers: Object.fromEntries(kept), body: JSON.stringify({ name: 'n' }) }
}

describe('operator sessions', () => {
  it('answers 401 without a session cookie, for reads and writes', async () => {
    const test = await start()
    expect(await codeOf(await test.request('/v1/admin/campaigns'))).toBe('unauthenticated')
    expect(await codeOf(await test.anonymous().post('/v1/admin/segments', { name: 'n' }))).toBe(
      'unauthenticated',
    )
    expect(test.authenticators.sessionCalls).toEqual([])
  })

  it('answers 401 for a token the authenticator does not know', async () => {
    const test = await start()
    const session = await test.signIn()
    test.authenticators.sessions.clear()
    expect(await codeOf(await test.operator(session).get('/v1/admin/campaigns'))).toBe('unauthenticated')
    expect(test.authenticators.sessionCalls).toEqual([{ token: session.token, background: false }])
  })

  it.each([
    ['too short', 'ayumi_session=abc'],
    ['too long', `ayumi_session=${'a'.repeat(44)}`],
    ['with characters outside base64url', `ayumi_session=${'a'.repeat(42)}+`],
    ['empty', 'ayumi_session='],
    ['under the production name', `__Host-ayumi_session=${'a'.repeat(43)}`],
    ['under another name', `session=${'a'.repeat(43)}`],
  ])('answers 401 for a cookie that is %s without asking the authenticator', async (_label, cookie) => {
    const test = await start()
    expect(await codeOf(await test.request('/v1/admin/campaigns', { headers: { Cookie: cookie } }))).toBe(
      'unauthenticated',
    )
    expect(test.authenticators.sessionCalls).toEqual([])
  })

  it('treats a session cookie that is sent twice as absent', async () => {
    const test = await start()
    const session = await test.signIn()
    const planted = `ayumi_session=${'b'.repeat(43)}`
    for (const cookie of [
      `${planted}; ${session.cookie}`,
      `${session.cookie}; ${planted}`,
      `${session.cookie}; ${session.cookie}`,
    ]) {
      expect(await codeOf(await test.request('/v1/admin/campaigns', { headers: { Cookie: cookie } }))).toBe(
        'unauthenticated',
      )
    }
    expect(test.authenticators.sessionCalls).toEqual([])
    const withOthers = `theme=dark; ${session.cookie}; ayumi_device=${'c'.repeat(43)}`
    expect((await test.request('/v1/admin/campaigns', { headers: { Cookie: withOthers } })).status).toBe(200)
  })

  it('reads the cookie under its __Host- name when the public URL is not a loopback address', async () => {
    const test = await start({
      environment: { AYUMI_PUBLIC_URL: 'https://ayumi.example.com', AYUMI_CLOUD: 'gcp' },
    })
    const session = await test.signIn()
    expect(session.cookie.startsWith('__Host-ayumi_session=')).toBe(true)
    expect((await test.operator(session).get('/v1/admin/campaigns')).status).toBe(200)
    const bare = { headers: { Cookie: `ayumi_session=${session.token}` } }
    expect(await codeOf(await test.request('/v1/admin/campaigns', bare))).toBe('unauthenticated')
  })

  it('hands the handler a principal with role, permissions, state and time of authentication', async () => {
    const test = await start()
    const session = await test.signIn({ role: 'editor' })
    const body = (await (await test.operator(session).get('/v1/admin/auth/session')).json()) as {
      principal: Record<string, unknown>
    }
    expect(body.principal).toMatchObject({
      kind: 'operator',
      operatorId: session.operatorId,
      sessionId: session.sessionId,
      role: 'editor',
      state: 'full',
      authenticatedAt: test.clock.now(),
    })
    expect(body.principal.permissions).toContain('campaign:write')
    expect(body.principal.permissions).not.toContain('operator:manage')
  })

  it('gives a pending session no permission and no time of authentication', async () => {
    const test = await start()
    const session = await test.signIn({
      role: 'owner',
      state: 'pending_mfa',
      authenticatedAt: test.clock.now(),
    })
    const body = (await (await test.operator(session).get('/v1/admin/auth/session')).json()) as {
      principal: Record<string, unknown>
    }
    expect(body.principal).toMatchObject({ state: 'pending_mfa', permissions: [], authenticatedAt: null })
  })

  it('passes the background marker to the authenticator only for the exact value 1', async () => {
    const test = await start()
    const operator = test.operator(await test.signIn())
    await operator.get('/v1/admin/campaigns', { headers: { 'X-Ayumi-Background': '1' } })
    await operator.get('/v1/admin/campaigns', { headers: { 'X-Ayumi-Background': 'true' } })
    await operator.get('/v1/admin/campaigns')
    expect(test.authenticators.sessionCalls.map((call) => call.background)).toEqual([true, false, false])
  })

  it('answers 503 when the session cannot be read', async () => {
    const test = await start()
    const session = await test.signIn()
    test.authenticators.failWith(new TransientStoreError())
    expect(await codeOf(await test.operator(session).get('/v1/admin/campaigns'))).toBe('unavailable')
    expect(await codeOf(await test.apiKey(test.addApiKey()).post('/v1/server/events', {}))).toBe(
      'unavailable',
    )
  })
})

describe('session states (SEC-04, SEC-20)', () => {
  const routes: [string, string, Record<SessionState, string>][] = [
    ['GET', '/v1/admin/auth/session', { pending_enrollment: '200', pending_mfa: '200', full: '200' }],
    ['POST', '/v1/admin/auth/logout', { pending_enrollment: '204', pending_mfa: '204', full: '204' }],
    [
      'POST',
      '/v1/admin/auth/mfa/verify',
      { pending_enrollment: 'mfa_enrollment_required', pending_mfa: '200', full: 'invalid_state' },
    ],
    [
      'POST',
      '/v1/admin/auth/mfa/enroll',
      { pending_enrollment: '200', pending_mfa: 'mfa_required', full: '200' },
    ],
    [
      'GET',
      '/v1/admin/auth/sessions',
      { pending_enrollment: 'mfa_enrollment_required', pending_mfa: 'mfa_required', full: '200' },
    ],
    [
      'GET',
      '/v1/admin/campaigns',
      { pending_enrollment: 'mfa_enrollment_required', pending_mfa: 'mfa_required', full: '200' },
    ],
    [
      'POST',
      '/v1/admin/segments',
      { pending_enrollment: 'mfa_enrollment_required', pending_mfa: 'mfa_required', full: '201' },
    ],
    [
      'POST',
      '/v1/admin/api-keys',
      { pending_enrollment: 'mfa_enrollment_required', pending_mfa: 'mfa_required', full: '200' },
    ],
  ]

  it.each(routes)('%s %s answers by session state', async (method, path, expected) => {
    const test = await start()
    for (const state of ['pending_enrollment', 'pending_mfa', 'full'] as const) {
      const session = await test.signIn({ role: 'owner', state })
      const body = method === 'GET' ? undefined : { name: 'n' }
      expect(await codeOf(await test.operator(session).request(method, path, body)), state).toBe(
        expected[state],
      )
    }
  })

  it('checks the state before the permission and the permission before recent authentication', async () => {
    const test = await start()
    const pendingViewer = await test.signIn({ role: 'viewer', state: 'pending_mfa' })
    expect(await codeOf(await test.operator(pendingViewer).post('/v1/admin/api-keys', {}))).toBe(
      'mfa_required',
    )
    const staleViewer = await test.signIn({
      role: 'viewer',
      authenticatedAt: test.clock.now() - REAUTH_WINDOW_MS - 1,
    })
    expect(await codeOf(await test.operator(staleViewer).post('/v1/admin/api-keys', {}))).toBe('forbidden')
    const staleOwner = await test.signIn({
      role: 'owner',
      authenticatedAt: test.clock.now() - REAUTH_WINDOW_MS - 1,
    })
    expect(await codeOf(await test.operator(staleOwner).post('/v1/admin/api-keys', {}))).toBe(
      'reauth_required',
    )
  })
})

describe('permissions (SEC-20)', () => {
  it.each(ROLES)('lets the role %s reach exactly the routes its permissions cover', async (role: Role) => {
    const test = await start()
    const operator = test.operator(await test.signIn({ role }))
    const allowed = (permission: Parameters<typeof hasPermission>[1]): boolean =>
      hasPermission(role, permission)
    expect(await codeOf(await operator.get('/v1/admin/campaigns'))).toBe(
      allowed('campaign:read') ? '200' : 'forbidden',
    )
    expect(await codeOf(await operator.get('/v1/admin/segments'))).toBe(
      allowed('segment:read') ? '200' : 'forbidden',
    )
    expect(await codeOf(await operator.post('/v1/admin/segments', { name: 'n' }))).toBe(
      allowed('segment:write') ? '201' : 'forbidden',
    )
    expect(await codeOf(await operator.post('/v1/admin/campaigns', {}))).toBe(
      allowed('campaign:write') ? '201' : 'forbidden',
    )
    expect(await codeOf(await operator.post('/v1/admin/api-keys', {}))).toBe(
      allowed('apikey:manage') ? '200' : 'forbidden',
    )
    expect(await codeOf(await operator.get('/v1/admin/auth/sessions'))).toBe('200')
  })

  it('requires every listed permission', async () => {
    const test = await start({
      modules: [
        {
          name: 'both',
          routes: [
            {
              method: 'POST',
              path: '/v1/admin/import',
              access: {
                kind: 'operator',
                permissions: ['campaign:read', 'operator:manage'],
                states: ['full'],
                reauth: false,
                apiKeyScope: null,
              },
              handler: () => new Response(null, { status: 204 }),
            },
          ],
        },
      ],
    })
    expect(
      await codeOf(await test.operator(await test.signIn({ role: 'editor' })).post('/v1/admin/import')),
    ).toBe('forbidden')
    expect(
      await codeOf(await test.operator(await test.signIn({ role: 'owner' })).post('/v1/admin/import')),
    ).toBe('204')
  })

  it('refuses a body the operator may not send before reading it', async () => {
    const test = await start()
    const viewer = test.operator(await test.signIn({ role: 'viewer' }))
    expect(await codeOf(await viewer.post('/v1/admin/segments', '{"broken":'))).toBe('forbidden')
    expect(await codeOf(await viewer.post('/v1/admin/campaigns', 'x'.repeat(5 * 1024 * 1024)))).toBe(
      'forbidden',
    )
    expect(await codeOf(await test.anonymous().post('/v1/admin/segments', '{"broken":'))).toBe(
      'unauthenticated',
    )
  })
})

describe('request forgery (SEC-05)', () => {
  it('accepts a write with JSON, the public origin, same-origin fetch metadata and the CSRF token', async () => {
    const test = await start()
    const session = await test.signIn()
    expect(
      (
        await test.request(
          '/v1/admin/segments',
          writeInit(test, session, { 'Sec-Fetch-Site': 'same-origin' }),
        )
      ).status,
    ).toBe(201)
    expect((await test.request('/v1/admin/segments', writeInit(test, session, {}))).status).toBe(201)
  })

  it.each([
    ['no Origin', { Origin: null }],
    ['another origin', { Origin: TEST_WEB_ORIGIN }],
    ['the public origin with a trailing slash', { Origin: 'http://localhost:8787/' }],
    ['the public origin in upper case', { Origin: 'HTTP://LOCALHOST:8787' }],
    ['the public host on another port', { Origin: 'http://localhost:8788' }],
    ['the opaque origin', { Origin: 'null' }],
    ['a same-site fetch', { 'Sec-Fetch-Site': 'same-site' }],
    ['a cross-site fetch', { 'Sec-Fetch-Site': 'cross-site' }],
    ['a user-initiated navigation', { 'Sec-Fetch-Site': 'none' }],
    ['no Content-Type', { 'Content-Type': null }],
    ['a form Content-Type', { 'Content-Type': 'application/x-www-form-urlencoded' }],
    ['a text Content-Type', { 'Content-Type': 'text/plain' }],
    ['no CSRF header', { 'X-Ayumi-Csrf': null }],
    ['an empty CSRF header', { 'X-Ayumi-Csrf': '' }],
    ['a CSRF header of the wrong shape', { 'X-Ayumi-Csrf': 'not-a-token' }],
    ['a wrong CSRF token', { 'X-Ayumi-Csrf': 'A'.repeat(43) }],
  ])('refuses a write with %s', async (_label, headers) => {
    const test = await start()
    const session = await test.signIn()
    expect(await codeOf(await test.request('/v1/admin/segments', writeInit(test, session, headers)))).toBe(
      'csrf_failed',
    )
  })

  it('refuses the CSRF token of another session and of another environment', async () => {
    const test = await start()
    const other = await start({ environment: { AYUMI_ENV: 'other' } })
    const session = await test.signIn()
    const second = await test.signIn()
    const foreign = await csrfToken(other.secrets.keys.csrf, session.sessionId)
    expect(
      await codeOf(
        await test.request('/v1/admin/segments', writeInit(test, session, { 'X-Ayumi-Csrf': second.csrf })),
      ),
    ).toBe('csrf_failed')
    expect(
      await codeOf(
        await test.request('/v1/admin/segments', writeInit(test, session, { 'X-Ayumi-Csrf': foreign })),
      ),
    ).toBe('csrf_failed')
  })

  it('keeps the CSRF token of a session while its session token changes', async () => {
    const test = await start()
    const session = await test.signIn()
    const record = test.authenticators.sessions.get(session.token)
    test.authenticators.sessions.clear()
    const reissued = 'r'.repeat(43)
    if (record !== undefined) test.authenticators.sessions.set(reissued, record)
    const init = writeInit(test, session, { Cookie: `ayumi_session=${reissued}` })
    expect((await test.request('/v1/admin/segments', init)).status).toBe(201)
  })

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('applies to %s', async (method) => {
    const test = await start({
      modules: [
        {
          name: 'methods',
          routes: [
            {
              method: method as 'POST',
              path: '/v1/admin/things/:id',
              access: {
                kind: 'operator',
                permissions: [],
                states: ['full'],
                reauth: false,
                apiKeyScope: null,
              },
              handler: () => new Response(null, { status: 204 }),
            },
          ],
        },
      ],
    })
    const session = await test.signIn()
    const ok = await test.operator(session).request(method, '/v1/admin/things/1')
    const forged = await test.request('/v1/admin/things/1', {
      method,
      headers: { Cookie: session.cookie, 'Content-Type': 'application/json', Origin: test.config.publicUrl },
    })
    expect([ok.status, await codeOf(forged)]).toEqual([204, 'csrf_failed'])
  })

  it('applies the origin and content-type rules to public admin writes such as sign-in', async () => {
    const test = await start()
    expect((await test.anonymous().post('/v1/admin/auth/login', { email: 'a@example.com' })).status).toBe(200)
    const init = (headers: Record<string, string>): RequestInit => ({ method: 'POST', headers, body: '{}' })
    expect(
      await codeOf(await test.request('/v1/admin/auth/login', init({ 'Content-Type': 'application/json' }))),
    ).toBe('csrf_failed')
    expect(
      await codeOf(
        await test.request(
          '/v1/admin/auth/login',
          init({ 'Content-Type': 'text/plain', Origin: test.config.publicUrl }),
        ),
      ),
    ).toBe('csrf_failed')
    expect(
      await codeOf(
        await test.request(
          '/v1/admin/auth/login',
          init({
            'Content-Type': 'application/json',
            Origin: test.config.publicUrl,
            'Sec-Fetch-Site': 'cross-site',
          }),
        ),
      ),
    ).toBe('csrf_failed')
  })

  it('checks request forgery before authentication and before the body is read', async () => {
    const test = await start()
    const response = await test.request('/v1/admin/segments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"broken":',
    })
    expect(await codeOf(response)).toBe('csrf_failed')
    expect(test.authenticators.sessionCalls).toEqual([])
  })

  it('needs no origin, token or content type for reads', async () => {
    const test = await start()
    const session = await test.signIn()
    expect((await test.request('/v1/admin/campaigns', { headers: { Cookie: session.cookie } })).status).toBe(
      200,
    )
    expect(
      (await test.request('/v1/admin/campaigns', { method: 'HEAD', headers: { Cookie: session.cookie } }))
        .status,
    ).toBe(200)
  })
})

describe('recent authentication (SEC-06)', () => {
  it.each([
    [0, '200'],
    [REAUTH_WINDOW_MS - 1, '200'],
    [REAUTH_WINDOW_MS, 'reauth_required'],
    [86_400_000, 'reauth_required'],
    [-1, 'reauth_required'],
  ])('with the last authentication %i ms ago answers %s', async (age, expected) => {
    const test = await start()
    const session = await test.signIn({ authenticatedAt: test.clock.now() - age })
    expect(await codeOf(await test.operator(session).post('/v1/admin/api-keys', {}))).toBe(expected)
  })

  it('requires it of a session that never authenticated completely', async () => {
    const test = await start()
    const session = await test.signIn({ authenticatedAt: null })
    expect(await codeOf(await test.operator(session).post('/v1/admin/api-keys', {}))).toBe('reauth_required')
    expect(await codeOf(await test.operator(session).post('/v1/admin/segments', { name: 'n' }))).toBe('201')
  })

  it('expires as the clock moves', async () => {
    const test = await start()
    const operator = test.operator(await test.signIn())
    test.clock.advance(REAUTH_WINDOW_MS - 1)
    expect(await codeOf(await operator.post('/v1/admin/api-keys', {}))).toBe('200')
    test.clock.advance(1)
    expect(await codeOf(await operator.post('/v1/admin/api-keys', {}))).toBe('reauth_required')
  })

  it('asks a full session for it on a route that pending sessions reach without', async () => {
    const test = await start()
    const pending = await test.signIn({ state: 'pending_enrollment' })
    const stale = await test.signIn({ authenticatedAt: test.clock.now() - REAUTH_WINDOW_MS - 1 })
    expect(await codeOf(await test.operator(pending).post('/v1/admin/auth/mfa/enroll'))).toBe('200')
    expect(await codeOf(await test.operator(stale).post('/v1/admin/auth/mfa/enroll'))).toBe('reauth_required')
  })
})

describe('API keys (SEC-09)', () => {
  it('authorizes server ingestion with the scope events:write', async () => {
    const test = await start()
    const key = test.addApiKey({ scopes: ['events:write'] })
    const response = await test.apiKey(key).post('/v1/server/events', { events: [] })
    expect(((await response.json()) as { principal: unknown }).principal).toEqual({
      kind: 'api_key',
      keyId: key.keyId,
      createdBy: test.authenticators.apiKeys.get(key.secret)?.createdBy,
      scopes: ['events:write'],
    })
  })

  it('answers 403 for a key without the scope', async () => {
    const test = await start()
    const key = test.addApiKey({ scopes: ['analytics:read', 'campaign:read', 'segment:read'] })
    expect(await codeOf(await test.apiKey(key).post('/v1/server/events', {}))).toBe('forbidden')
  })

  it.each([
    ['no Authorization header', null],
    ['an unknown key', `Bearer ayk_${'0'.repeat(26)}_${'a'.repeat(43)}`],
    ['another scheme', 'Basic dXNlcjpwYXNz'],
    ['a bare secret', `ayk_${'0'.repeat(26)}_${'a'.repeat(43)}`],
    ['a secret of the wrong shape', 'Bearer not-an-api-key'],
    ['a session token as bearer', `Bearer ${'a'.repeat(43)}`],
    ['two spaces', `Bearer  ayk_${'0'.repeat(26)}_${'a'.repeat(43)}`],
    ['an empty bearer', 'Bearer '],
  ])('answers 401 invalid_api_key for %s', async (label, header) => {
    const test = await start()
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (header !== null) headers.Authorization = header
    const response = await test.request('/v1/server/events', { method: 'POST', headers, body: '{}' })
    expect(await codeOf(response)).toBe('invalid_api_key')
    expect(test.authenticators.apiKeyCalls).toHaveLength(label === 'an unknown key' ? 1 : 0)
  })

  it('does not accept a key in the query string, the body or a cookie', async () => {
    const test = await start()
    const key = test.addApiKey()
    const response = await test.request(
      `/v1/server/events?api_key=${key.secret}&access_token=${key.secret}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: `ayumi_session=${key.secret}` },
        body: JSON.stringify({ apiKey: key.secret }),
      },
    )
    expect(await codeOf(response)).toBe('invalid_api_key')
  })

  it('does not accept a session cookie for server ingestion', async () => {
    const test = await start()
    expect(await codeOf(await test.operator(await test.signIn()).post('/v1/server/events', {}))).toBe(
      'invalid_api_key',
    )
  })

  it('rejects the key before reading the body', async () => {
    const test = await start()
    const response = await test.request('/v1/server/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"broken":',
    })
    expect(await codeOf(response)).toBe('invalid_api_key')
  })

  it('reads admin lists with the read scope of the same name, and only GET routes that allow it', async () => {
    const test = await start()
    const reader = test.apiKey(test.addApiKey({ scopes: ['campaign:read'] }))
    const other = test.apiKey(test.addApiKey({ scopes: ['segment:read', 'events:write'] }))
    const list = await reader.get('/v1/admin/campaigns')
    expect(((await list.json()) as { items: string[] }).items).toEqual(['api_key'])
    expect(await codeOf(await other.get('/v1/admin/campaigns'))).toBe('forbidden')
    expect(await codeOf(await reader.get('/v1/admin/segments'))).toBe('unauthenticated')
    expect(await codeOf(await reader.get('/v1/admin/auth/sessions'))).toBe('unauthenticated')
    expect(await codeOf(await reader.post('/v1/admin/campaigns', {}))).toBe('csrf_failed')
    expect(
      await codeOf(
        await reader.post('/v1/admin/campaigns', {}, { headers: { Origin: test.config.publicUrl } }),
      ),
    ).toBe('unauthenticated')
  })

  it('does not fall back to the session cookie when an Authorization header is sent to a route that takes keys', async () => {
    const test = await start()
    const session = await test.signIn()
    const response = await test.request('/v1/admin/campaigns', {
      headers: { Cookie: session.cookie, Authorization: 'Bearer wrong' },
    })
    expect(await codeOf(response)).toBe('invalid_api_key')
    expect(test.authenticators.sessionCalls).toEqual([])
  })
})

describe('client keys (SEC-31)', () => {
  it.each(['web', 'ios', 'android'] as const)('resolves the %s key to its platform', async (platform) => {
    const test = await start()
    const response = await test.client(platform).post('/v1/events', { events: [] })
    expect(await response.json()).toMatchObject({
      platform,
      origin: platform === 'web' ? TEST_WEB_ORIGIN : null,
    })
  })

  it.each([
    ['an unknown key', `ck_ios_${'f'.repeat(32)}`],
    ['a key of the wrong shape', 'not-a-key'],
    ['a key with another case', TEST_CLIENT_KEYS.ios.toUpperCase()],
    ['a key with a suffix', `${TEST_CLIENT_KEYS.ios}0`],
    ['a prefix of a key', TEST_CLIENT_KEYS.ios.slice(0, -1)],
  ])('answers 401 invalid_client_key for %s', async (_label, clientKey) => {
    const test = await start()
    expect(await codeOf(await test.client('ios').post('/v1/events', { clientKey }))).toBe(
      'invalid_client_key',
    )
  })

  it('answers 401 for the key of a platform that is not configured', async () => {
    const test = await start({ environment: { AYUMI_CLIENT_KEY_ANDROID: undefined } })
    expect(
      await codeOf(
        await test
          .client('ios')
          .post('/v1/events', { clientKey: TEST_CLIENT_KEYS.android, platform: 'android' }),
      ),
    ).toBe('invalid_client_key')
    expect((await test.client('ios').post('/v1/events')).status).toBe(200)
  })

  it('refuses the Flutter client as a platform before looking at the key', async () => {
    const test = await start()
    const flutterKey = `ck_flutter_${'3d'.repeat(16)}`
    for (const clientKey of [flutterKey, TEST_CLIENT_KEYS.ios]) {
      const response = await test.client('ios').post('/v1/events', { clientKey, platform: 'flutter' })
      expect(response.status).toBe(400)
      expect(await codeOf(response)).toBe('validation_failed')
    }
  })

  it('answers 403 platform_mismatch when the platform differs from the platform of the key', async () => {
    const test = await start()
    expect(await codeOf(await test.client('ios').post('/v1/events', { platform: 'android' }))).toBe(
      'platform_mismatch',
    )
    expect(await codeOf(await test.client('web').post('/v1/events', { platform: 'ios' }))).toBe(
      'platform_mismatch',
    )
    expect(
      await codeOf(await test.client('ios').post('/v1/events', { clientKey: TEST_CLIENT_KEYS.web })),
    ).toBe('platform_mismatch')
  })

  it.each([
    ['no origin', null],
    ['an origin that is not listed', 'https://evil.example.org'],
    ['the opaque origin', 'null'],
    ['a listed origin with a path', `${TEST_WEB_ORIGIN}/`],
  ])('binds the web key to the allowed origins: %s is refused', async (_label, origin) => {
    const test = await start()
    expect(await codeOf(await test.client('web', origin).post('/v1/events'))).toBe('origin_not_allowed')
  })

  it('does not bind app keys to an origin', async () => {
    const test = await start()
    expect((await test.client('android', 'https://evil.example.org').post('/v1/events')).status).toBe(200)
    expect((await test.client('ios', 'null').post('/v1/events')).status).toBe(200)
  })

  it.each([
    ['no client key', { clientKey: undefined }, 'clientKey'],
    ['a client key that is not text', { clientKey: 7 }, 'clientKey'],
    ['an empty client key', { clientKey: '' }, 'clientKey'],
    ['a client key of 129 characters', { clientKey: 'k'.repeat(129) }, 'clientKey'],
    ['no platform', { platform: undefined }, 'platform'],
    ['an unknown platform', { platform: 'desktop' }, 'platform'],
  ])('answers 400 validation_failed for %s', async (_label, fields, path) => {
    const test = await start()
    const response = await test.client('ios').post('/v1/events', fields)
    const body = (await response.json()) as { error: { code: string; details: { path: string }[] } }
    expect(body.error.code).toBe('validation_failed')
    expect(body.error.details.map((detail) => detail.path)).toEqual([path])
  })

  it.each(['[]', '"text"', '7', 'null', 'true'])('answers 400 for the body %s', async (body) => {
    const test = await start()
    const response = await test.request('/v1/events', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body,
    })
    expect(await codeOf(response)).toBe('validation_failed')
  })

  it('runs the hook of a route before it reads the body or checks the key', async () => {
    const seen: string[] = []
    const test = await start({
      modules: [
        createProbeModule({
          before: (c) => {
            seen.push(c.get('clientAddress').limiterKey)
          },
        }),
      ],
    })
    const response = await test.request(
      '/v1/events',
      { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"broken":' },
      { socketAddress: '203.0.113.7' },
    )
    expect(await codeOf(response)).toBe('invalid_json')
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatch(/^address:[A-Za-z0-9_-]{43}$/)
  })

  it('does not accept a client key on the admin API or on server ingestion', async () => {
    const test = await start()
    expect(await codeOf(await test.client('ios').post('/v1/server/events'))).toBe('invalid_api_key')
    expect(await codeOf(await test.client('ios').post('/v1/admin/segments'))).toBe('csrf_failed')
  })
})
