import { describe, expect, it } from 'vitest'
import { resolveRoutes } from '../../src/kernel/http/routes.js'
import type { ApiModule, RouteDefinition } from '../../src/kernel/http/routes.js'
import {
  AccessPolicyError,
  publicAccess,
  requireApiKey,
  requireClientKey,
  requireOperator,
} from '../../src/kernel/security/access.js'
import {
  DEVICE_COOKIE_MAX_AGE_SECONDS,
  cookieName,
  expireCookie,
  readCookie,
  serializeCookie,
} from '../../src/kernel/security/cookies.js'
import {
  assertPermission,
  assertRecentAuthentication,
  matchesEdgeSecret,
} from '../../src/kernel/security/guards.js'
import type { OperatorPrincipal } from '../../src/kernel/security/principal.js'
import { createRateLimiter } from '../../src/kernel/security/rate-limiter.js'
import { isRecentlyAuthenticated } from '../../src/modules/campaigns/shared.js'
import { createFakeClock, createTestConfig } from '../support/index.js'

describe('rate limiter', () => {
  it('allows the burst, then refuses with the time until the next token', () => {
    const clock = createFakeClock()
    const limiter = createRateLimiter({ clock, burst: 3, refillPerSecond: 0.5 })
    expect([1, 2, 3].map(() => limiter.take('a'))).toEqual([
      { allowed: true },
      { allowed: true },
      { allowed: true },
    ])
    expect(limiter.take('a')).toEqual({ allowed: false, retryAfterSeconds: 2 })
    clock.advance(1_000)
    expect(limiter.take('a')).toEqual({ allowed: false, retryAfterSeconds: 1 })
    clock.advance(999)
    expect(limiter.take('a')).toEqual({ allowed: false, retryAfterSeconds: 1 })
    clock.advance(1)
    expect(limiter.take('a')).toEqual({ allowed: true })
    expect(limiter.take('a')).toEqual({ allowed: false, retryAfterSeconds: 2 })
  })

  it('refills at the configured rate and never beyond the burst', () => {
    const clock = createFakeClock()
    const limiter = createRateLimiter({ clock, burst: 240, refillPerSecond: 20 })
    for (let n = 0; n < 240; n += 1) expect(limiter.take('a').allowed).toBe(true)
    expect(limiter.take('a').allowed).toBe(false)
    clock.advance(500)
    const afterHalfSecond = Array.from({ length: 12 }, () => limiter.take('a').allowed)
    expect(afterHalfSecond.filter(Boolean)).toHaveLength(10)
    clock.advance(3_600_000)
    const afterAnHour = Array.from({ length: 300 }, () => limiter.take('a').allowed)
    expect(afterAnHour.filter(Boolean)).toHaveLength(240)
  })

  it('keeps separate buckets per key', () => {
    const limiter = createRateLimiter({ clock: createFakeClock(), burst: 1, refillPerSecond: 1 })
    expect(limiter.take('a').allowed).toBe(true)
    expect(limiter.take('b').allowed).toBe(true)
    expect(limiter.take('a').allowed).toBe(false)
    expect(limiter.take('b').allowed).toBe(false)
    expect(limiter.size).toBe(2)
  })

  it('charges a cost and reports the wait for that cost', () => {
    const clock = createFakeClock()
    const limiter = createRateLimiter({ clock, burst: 10, refillPerSecond: 2 })
    expect(limiter.take('a', 8)).toEqual({ allowed: true })
    expect(limiter.take('a', 5)).toEqual({ allowed: false, retryAfterSeconds: 2 })
    expect(limiter.take('a', 2)).toEqual({ allowed: true })
    expect(limiter.take('a', 0.5)).toEqual({ allowed: false, retryAfterSeconds: 1 })
  })

  it('does not charge a refused request', () => {
    const clock = createFakeClock()
    const limiter = createRateLimiter({ clock, burst: 2, refillPerSecond: 1 })
    limiter.take('a', 2)
    for (let n = 0; n < 50; n += 1) expect(limiter.take('a').allowed).toBe(false)
    clock.advance(1_000)
    expect(limiter.take('a').allowed).toBe(true)
  })

  it('does not hand out tokens when the clock moves backwards', () => {
    const clock = createFakeClock()
    const limiter = createRateLimiter({ clock, burst: 1, refillPerSecond: 1 })
    limiter.take('a')
    clock.advance(-60_000)
    expect(limiter.take('a').allowed).toBe(false)
    clock.advance(1_000)
    expect(limiter.take('a').allowed).toBe(true)
  })

  it('holds at most maxKeys buckets and drops the least recently used', () => {
    const limiter = createRateLimiter({
      clock: createFakeClock(),
      burst: 1,
      refillPerSecond: 0.001,
      maxKeys: 3,
    })
    for (const key of ['a', 'b', 'c']) limiter.take(key)
    expect(limiter.take('a').allowed).toBe(false)
    limiter.take('d')
    expect(limiter.size).toBe(3)
    expect(limiter.take('a').allowed).toBe(false)
    expect(limiter.take('c').allowed).toBe(false)
    expect(limiter.take('d').allowed).toBe(false)
    expect(limiter.take('b').allowed).toBe(true)
    expect(limiter.size).toBe(3)
  })

  it('stays within the default bound of 50,000 keys', () => {
    const limiter = createRateLimiter({ clock: createFakeClock(), burst: 1, refillPerSecond: 1 })
    for (let n = 0; n < 60_000; n += 1) limiter.take(`key-${n}`)
    expect(limiter.size).toBe(50_000)
    expect(limiter.take('key-59999').allowed).toBe(false)
    expect(limiter.take('key-0').allowed).toBe(true)
  })

  it.each([
    [{ burst: 0, refillPerSecond: 1 }],
    [{ burst: -1, refillPerSecond: 1 }],
    [{ burst: Number.NaN, refillPerSecond: 1 }],
    [{ burst: 1, refillPerSecond: 0 }],
    [{ burst: 1, refillPerSecond: Number.POSITIVE_INFINITY }],
    [{ burst: 1, refillPerSecond: 1, maxKeys: 0 }],
    [{ burst: 1, refillPerSecond: 1, maxKeys: 1.5 }],
  ])('refuses the options %j', (options) => {
    expect(() => createRateLimiter({ clock: createFakeClock(), ...options })).toThrow(RangeError)
  })

  it('refuses an empty or oversized key and a cost outside the bucket', () => {
    const limiter = createRateLimiter({ clock: createFakeClock(), burst: 2, refillPerSecond: 1 })
    expect(() => limiter.take('')).toThrow(RangeError)
    expect(() => limiter.take('k'.repeat(257))).toThrow(RangeError)
    expect(() => limiter.take('a', 0)).toThrow(RangeError)
    expect(() => limiter.take('a', 3)).toThrow(RangeError)
    expect(() => limiter.take('a', Number.NaN)).toThrow(RangeError)
    expect(limiter.size).toBe(0)
  })
})

describe('cookies', () => {
  const local = createTestConfig()
  const deployed = createTestConfig({ AYUMI_PUBLIC_URL: 'https://ayumi.example.com', AYUMI_CLOUD: 'aws' })
  const token = 'a'.repeat(43)

  it('names the cookies by the kind of public URL', () => {
    expect([cookieName(local, 'session'), cookieName(local, 'device')]).toEqual([
      'ayumi_session',
      'ayumi_device',
    ])
    expect([cookieName(deployed, 'session'), cookieName(deployed, 'device')]).toEqual([
      '__Host-ayumi_session',
      '__Host-ayumi_device',
    ])
  })

  it('serializes with the attributes of SEC-04 and omits Secure only on a loopback address', () => {
    expect(serializeCookie(deployed, 'session', token)).toBe(
      `__Host-ayumi_session=${token}; Path=/; HttpOnly; SameSite=Strict; Secure`,
    )
    expect(serializeCookie(local, 'session', token)).toBe(
      `ayumi_session=${token}; Path=/; HttpOnly; SameSite=Strict`,
    )
    expect(serializeCookie(deployed, 'device', token, { maxAgeSeconds: DEVICE_COOKIE_MAX_AGE_SECONDS })).toBe(
      `__Host-ayumi_device=${token}; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=7776000`,
    )
    expect(expireCookie(deployed, 'session')).toBe(
      '__Host-ayumi_session=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0',
    )
  })

  it('refuses values that could add attributes or cookies', () => {
    for (const value of ['', 'a;b', 'a b', 'a=b', 'a\r\nSet-Cookie: x=y', 'a'.repeat(257)]) {
      expect(() => serializeCookie(deployed, 'session', value)).toThrow(RangeError)
    }
    expect(() => serializeCookie(deployed, 'device', token, { maxAgeSeconds: 0 })).toThrow(RangeError)
    expect(() => serializeCookie(deployed, 'device', token, { maxAgeSeconds: 1.5 })).toThrow(RangeError)
  })

  it('reads one cookie by exact name', () => {
    expect(readCookie(`a=1; ayumi_session=${token}; b=2`, 'ayumi_session')).toBe(token)
    expect(readCookie(`ayumi_session=${token}`, 'ayumi_session')).toBe(token)
    expect(readCookie(`  ayumi_session = ${token} `, 'ayumi_session')).toBe(token)
    expect(readCookie(`xayumi_session=${token}`, 'ayumi_session')).toBeNull()
    expect(readCookie(`ayumi_session_old=${token}`, 'ayumi_session')).toBeNull()
    expect(readCookie(`AYUMI_SESSION=${token}`, 'ayumi_session')).toBeNull()
  })

  it('reads nothing from a missing, oversized, repeated or malformed header', () => {
    expect(readCookie(null, 'ayumi_session')).toBeNull()
    expect(readCookie(undefined, 'ayumi_session')).toBeNull()
    expect(readCookie('', 'ayumi_session')).toBeNull()
    expect(readCookie('ayumi_session', 'ayumi_session')).toBeNull()
    expect(readCookie('ayumi_session="quoted"', 'ayumi_session')).toBeNull()
    expect(readCookie(`ayumi_session=${token}; ayumi_session=${token}`, 'ayumi_session')).toBeNull()
    expect(readCookie(`ayumi_session=${token}; pad=${'p'.repeat(8192)}`, 'ayumi_session')).toBeNull()
  })
})

describe('guard helpers', () => {
  const operator: OperatorPrincipal = {
    kind: 'operator',
    operatorId: 'opr_1',
    role: 'analyst',
    permissions: [],
    sessionId: 'ses_1',
    state: 'full',
    authenticatedAt: 1_000,
  }

  it('assertPermission follows the catalogue and needs a full session', () => {
    expect(() => assertPermission(operator, 'analytics:read')).not.toThrow()
    expect(() => assertPermission(operator, 'campaign:write')).toThrow(
      expect.objectContaining({ code: 'forbidden' }),
    )
    expect(() =>
      assertPermission({ ...operator, role: 'owner', state: 'pending_mfa' }, 'analytics:read'),
    ).toThrow(expect.objectContaining({ code: 'forbidden' }))
    expect(() => assertPermission({ ...operator, role: '__proto__' as never }, 'analytics:read')).toThrow(
      expect.objectContaining({ code: 'forbidden' }),
    )
  })

  it('assertRecentAuthentication allows less than ten minutes', () => {
    const at = (now: number) => () => assertRecentAuthentication(operator, { now: () => now })
    expect(at(1_000)).not.toThrow()
    expect(at(600_999)).not.toThrow()
    expect(at(601_000)).toThrow(expect.objectContaining({ code: 'reauth_required' }))
    expect(at(999)).toThrow(expect.objectContaining({ code: 'reauth_required' }))
    expect(isRecentlyAuthenticated(operator, 600_999)).toBe(true)
    expect(isRecentlyAuthenticated(operator, 601_000)).toBe(false)
    expect(isRecentlyAuthenticated(operator, 999)).toBe(false)
    expect(() =>
      assertRecentAuthentication({ ...operator, authenticatedAt: null }, { now: () => 1_000 }),
    ).toThrow()
    expect(() =>
      assertRecentAuthentication({ ...operator, state: 'pending_mfa' }, { now: () => 1_000 }),
    ).toThrow()
  })

  it('matchesEdgeSecret accepts any configured secret and nothing else', () => {
    expect(matchesEdgeSecret(['one', 'two'], 'one')).toBe(true)
    expect(matchesEdgeSecret(['one', 'two'], 'two')).toBe(true)
    expect(matchesEdgeSecret(['one', 'two'], 'three')).toBe(false)
    expect(matchesEdgeSecret(['one'], null)).toBe(false)
    expect(matchesEdgeSecret(['one'], '')).toBe(false)
    expect(matchesEdgeSecret([''], '')).toBe(false)
    expect(matchesEdgeSecret([], '')).toBe(false)
    expect(matchesEdgeSecret([], 'one')).toBe(false)
  })
})

describe('access policies', () => {
  it('builds frozen policies', () => {
    expect(publicAccess()).toEqual({ kind: 'public' })
    expect(requireClientKey()).toEqual({ kind: 'client' })
    expect(requireApiKey('events:write')).toEqual({ kind: 'api_key', scope: 'events:write' })
    expect(requireOperator('any')).toEqual({
      kind: 'operator',
      permissions: [],
      states: ['full'],
      reauth: false,
      apiKeyScope: null,
    })
    expect(requireOperator('operator:manage', { reauth: true })).toEqual({
      kind: 'operator',
      permissions: ['operator:manage'],
      states: ['full'],
      reauth: true,
      apiKeyScope: null,
    })
    expect(requireOperator(['campaign:read', 'segment:read', 'campaign:read']).permissions).toEqual([
      'campaign:read',
      'segment:read',
    ])
    expect(requireOperator('segment:read', { apiKey: true }).apiKeyScope).toBe('segment:read')
    expect(requireOperator('any', { states: ['full', 'pending_mfa', 'full'] }).states).toEqual([
      'pending_mfa',
      'full',
    ])
    expect(Object.isFrozen(requireOperator('any'))).toBe(true)
    expect(Object.isFrozen(requireOperator('any').states)).toBe(true)
  })

  it.each([
    ['an unknown scope', () => requireApiKey('campaign:write' as never)],
    ['an unknown permission', () => requireOperator('campaign:delete' as never)],
    ['an empty permission list', () => requireOperator([])],
    ['an empty state list', () => requireOperator('any', { states: [] })],
    ['an unknown state', () => requireOperator('any', { states: ['expired' as never] })],
    [
      'a permission for a pending session',
      () => requireOperator('campaign:read', { states: ['pending_mfa', 'full'] }),
    ],
    ['an API key for a write permission', () => requireOperator('campaign:write', { apiKey: true })],
    [
      'an API key for a permission that is no scope',
      () => requireOperator('settings:read', { apiKey: true }),
    ],
    ['an API key without a permission', () => requireOperator('any', { apiKey: true })],
    [
      'an API key for two permissions',
      () => requireOperator(['campaign:read', 'segment:read'], { apiKey: true }),
    ],
    [
      'an API key with recent authentication',
      () => requireOperator('campaign:read', { apiKey: true, reauth: true }),
    ],
  ])('refuses %s', (_label, build) => {
    expect(build).toThrow(AccessPolicyError)
  })
})

describe('route definitions', () => {
  const handler = (): Response => new Response(null, { status: 204 })
  const base: RouteDefinition = {
    method: 'GET',
    path: '/v1/admin/things',
    access: requireOperator('any'),
    handler,
  }
  const moduleOf = (...routes: RouteDefinition[]): ApiModule => ({ name: 'things', routes })

  it('derives the class and the body limit of each route', () => {
    const routes = resolveRoutes([
      moduleOf(
        { method: 'GET', path: '/v1/health', access: publicAccess(), handler },
        { method: 'POST', path: '/v1/events', access: requireClientKey(), body: 'json', handler },
        {
          method: 'POST',
          path: '/v1/server/events',
          access: requireApiKey('events:write'),
          body: 'json',
          handler,
        },
        {
          method: 'POST',
          path: '/v1/admin/segments',
          access: requireOperator('segment:write'),
          body: 'json',
          handler,
        },
        {
          method: 'PUT',
          path: '/v1/admin/campaigns/:id',
          access: requireOperator('campaign:write'),
          body: 'large-json',
          handler,
        },
        {
          method: 'DELETE',
          path: '/v1/admin/api-keys/:id',
          access: requireOperator('apikey:manage'),
          handler,
        },
      ),
    ])
    expect(
      routes.map((route) => [
        route.method,
        route.path,
        route.routeClass,
        route.body,
        route.bodyLimit,
        route.module,
      ]),
    ).toEqual([
      ['GET', '/v1/health', 'public', 'none', 0, 'things'],
      ['POST', '/v1/events', 'public', 'json', 262_144, 'things'],
      ['POST', '/v1/server/events', 'server', 'json', 262_144, 'things'],
      ['POST', '/v1/admin/segments', 'admin', 'json', 1_048_576, 'things'],
      ['PUT', '/v1/admin/campaigns/:id', 'admin', 'large-json', 4_194_304, 'things'],
      ['DELETE', '/v1/admin/api-keys/:id', 'admin', 'none', 0, 'things'],
    ])
  })

  it.each([
    ['a path outside /v1', { path: '/admin/things' }],
    ['a path under /v2', { path: '/v2/admin/things' }],
    ['a trailing slash', { path: '/v1/admin/things/' }],
    ['a wildcard', { path: '/v1/admin/*' }],
    ['a pattern in a parameter', { path: '/v1/admin/things/:id{[0-9]+}' }],
    ['an optional parameter', { path: '/v1/admin/things/:id?' }],
    ['an upper-case segment', { path: '/v1/admin/Things' }],
    ['a dot segment', { path: '/v1/admin/../health' }],
    ['the bare admin prefix', { path: '/v1/admin' }],
    ['a path of more than 200 characters', { path: `/v1/admin/${'a'.repeat(200)}` }],
    ['an unsupported method', { method: 'OPTIONS' as never }],
    ['a body on GET', { body: 'json' as const }],
    ['a public route with operator access', { path: '/v1/things' }],
    ['a public route with an API key', { path: '/v1/things', access: requireApiKey('events:write') }],
    [
      'a public route with the large limit',
      {
        method: 'POST' as const,
        path: '/v1/things',
        access: requireClientKey(),
        body: 'large-json' as const,
      },
    ],
    [
      'a client key route without a body',
      { method: 'POST' as const, path: '/v1/things', access: requireClientKey() },
    ],
    ['a server route without an API key', { path: '/v1/server/things', access: publicAccess() }],
    ['a server route with operator access', { path: '/v1/server/things' }],
    [
      'an admin route with a client key',
      { method: 'POST' as const, access: requireClientKey(), body: 'json' as const },
    ],
    ['an admin route with a bare API key', { access: requireApiKey('campaign:read') }],
    [
      'an API key on a write',
      { method: 'POST' as const, access: requireOperator('campaign:read', { apiKey: true }) },
    ],
  ])('refuses %s', (_label, change) => {
    expect(() => resolveRoutes([moduleOf({ ...base, ...change })])).toThrow(/^route /)
  })

  it('refuses the same method and path twice, also across modules and parameter names', () => {
    expect(() => resolveRoutes([moduleOf(base, base)])).toThrow(/defined twice/)
    expect(() =>
      resolveRoutes([
        { name: 'one', routes: [{ ...base, path: '/v1/admin/things/:id' }] },
        { name: 'two', routes: [{ ...base, path: '/v1/admin/things/:thingId' }] },
      ]),
    ).toThrow(/defined twice/)
    expect(() => resolveRoutes([moduleOf(base, { ...base, method: 'DELETE' })])).not.toThrow()
    expect(() => resolveRoutes([moduleOf(base), moduleOf()])).toThrow(/listed twice/)
  })
})
