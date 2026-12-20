import { PERMISSIONS, ROLES, hasPermission } from '@ayumi-cx/core'
import type { ApiKeyScope, Role } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { resolveRoutes } from '../../src/kernel/http/routes.js'
import type { ResolvedRoute } from '../../src/kernel/http/routes.js'
import { createModules } from '../../src/modules/index.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import { SPEC_ROUTES, concretePath, routeKey } from './spec-routes.js'
import type { SpecRoute } from './spec-routes.js'

const OPERATOR_ROUTES = SPEC_ROUTES.filter((route) => route.credential === 'operator')
const GUARDED_ROUTES = OPERATOR_ROUTES.filter((route) => route.permissions.length > 0)
const ALL_SCOPES: readonly ApiKeyScope[] = [
  'events:write',
  'email:write',
  'segment:match',
  'analytics:read',
  'campaign:read',
  'segment:read',
]

interface ErrorBody {
  error?: { code?: string }
}

async function codeOf(response: Response): Promise<string | null> {
  if (response.status < 400) return null
  const body = (await response.json()) as ErrorBody
  return body.error?.code ?? null
}

function registered(test: TestApplication): ResolvedRoute[] {
  return resolveRoutes(createModules(test.deps))
}

function lacking(role: Role, route: SpecRoute): boolean {
  return route.permissions.some((permission) => !hasPermission(role, permission))
}

function send(
  requests: ReturnType<TestApplication['operator']>,
  route: SpecRoute,
  body: unknown = {},
): Promise<Response> {
  const hasBody = route.method !== 'GET' && route.method !== 'DELETE'
  return requests.request(route.method, concretePath(route.path), hasBody ? body : undefined)
}

describe('the route list of the application against SPEC 12', () => {
  it('registers exactly the endpoints of 12.2 to 12.6: nothing missing, nothing extra', async () => {
    const test = await createTestApplication()
    const actual = registered(test).map(routeKey).sort()
    const expected = SPEC_ROUTES.map(routeKey).sort()
    expect(actual).toEqual(expected)
    expect(new Set(expected).size).toBe(100)
  })

  it('answers 404 for a path under /v1 that the tables do not list, whatever the method', async () => {
    const test = await createTestApplication()
    const owner = test.operator(await test.signIn({ role: 'owner' }))
    for (const [method, path] of [
      ['GET', '/v1/admin/campaigns/cmp_01JAYUM1TESTR0UTEPARAM0000/history'],
      ['DELETE', '/v1/admin/campaigns/cmp_01JAYUM1TESTR0UTEPARAM0000'],
      ['DELETE', '/v1/admin/audit-logs'],
      ['PUT', '/v1/admin/audit-logs/aud_01JAYUM1TESTR0UTEPARAM0000'],
      ['GET', '/v1/events'],
      ['GET', '/v1/admin'],
      ['GET', '/v1'],
      ['POST', '/v2/events'],
    ] as const) {
      const response = await owner.request(
        method,
        path,
        method === 'GET' || method === 'DELETE' ? undefined : {},
      )
      expect([method, path, response.status]).toEqual([method, path, 404])
    }
  })

  it.each(SPEC_ROUTES.map((route) => [routeKey(route), route] as const))(
    'declares the credential, permission, states and re-authentication of %s as the table says',
    async (_key, route) => {
      const test = await createTestApplication()
      const found = registered(test).find((candidate) => routeKey(candidate) === routeKey(route))
      const access = found?.access
      if (route.credential === 'api_key') {
        expect(access).toEqual({ kind: 'api_key', scope: route.scope })
        return
      }
      if (route.credential !== 'operator') {
        expect(access).toEqual({ kind: 'public' })
        return
      }
      expect(access).toEqual({
        kind: 'operator',
        permissions: route.permissions,
        states: route.states,
        reauth: route.reauth,
        apiKeyScope: route.scope,
      })
    },
  )

  it('uses every permission of the catalogue on at least one route, except none', () => {
    const used = new Set(OPERATOR_ROUTES.flatMap((route) => route.permissions))
    expect(PERMISSIONS.filter((permission) => !used.has(permission))).toEqual([])
  })
})

describe('SEC-20: every admin endpoint is denied by default and sits behind its permission', () => {
  it.each(OPERATOR_ROUTES.map((route) => [routeKey(route), route] as const))(
    'SEC-20: %s answers 401 without a session',
    async (_key, route) => {
      const test = await createTestApplication()
      const response = await send(test.anonymous(), route)
      expect([response.status, await codeOf(response)]).toEqual([401, 'unauthenticated'])
      expect(test.store.writes()).toBe(0)
    },
  )

  it.each(GUARDED_ROUTES.map((route) => [routeKey(route), route] as const))(
    'SEC-20: %s answers 403 forbidden to every role that lacks one of its permissions, and to no role that holds them',
    async (_key, route) => {
      for (const role of ROLES) {
        const test = await createTestApplication()
        const response = await send(test.operator(await test.signIn({ role })), route)
        const code = await codeOf(response)
        if (lacking(role, route)) {
          expect([role, response.status, code]).toEqual([role, 403, 'forbidden'])
        } else {
          expect([role, code === 'forbidden']).toEqual([role, false])
        }
      }
    },
  )

  it.each(GUARDED_ROUTES.map((route) => [routeKey(route), route] as const))(
    'SEC-20: %s is refused for exactly its own permission when the session holds every other one',
    async (_key, route) => {
      for (const missing of route.permissions) {
        const role = ROLES.find(
          (candidate) =>
            !hasPermission(candidate, missing) &&
            route.permissions.every(
              (permission) => permission === missing || hasPermission(candidate, permission),
            ),
        )
        if (role === undefined) continue
        const test = await createTestApplication()
        const response = await send(test.operator(await test.signIn({ role })), route)
        expect([missing, response.status, await codeOf(response)]).toEqual([missing, 403, 'forbidden'])
        const audit = await test.deps.auditLog.list({ action: 'access.denied' }, { limit: 5 })
        expect(audit.items.map((entry) => entry.details)).toEqual([
          { route: routeKey(route), permission: missing },
        ])
      }
    },
  )

  it.each(OPERATOR_ROUTES.map((route) => [routeKey(route), route] as const))(
    'SEC-04: %s is reachable only in the session states the table lists',
    async (_key, route) => {
      for (const state of ['pending_enrollment', 'pending_mfa'] as const) {
        const test = await createTestApplication()
        const response = await send(test.operator(await test.signIn({ role: 'owner', state })), route)
        const code = await codeOf(response)
        const refusal = state === 'pending_mfa' ? 'mfa_required' : 'mfa_enrollment_required'
        if (route.states.includes(state)) expect([state, code === refusal]).toEqual([state, false])
        else expect([state, response.status, code]).toEqual([state, 403, refusal])
      }
    },
  )

  it.each(OPERATOR_ROUTES.filter((route) => route.reauth).map((route) => [routeKey(route), route] as const))(
    'SEC-06: %s answers 403 reauth_required when the authentication is older than ten minutes',
    async (_key, route) => {
      const test = await createTestApplication()
      const stale = await test.signIn({ role: 'owner', authenticatedAt: test.clock.now() - 600_001 })
      const response = await send(test.operator(stale), route)
      expect([response.status, await codeOf(response)]).toEqual([403, 'reauth_required'])
      const fresh = await test.signIn({ role: 'owner', authenticatedAt: test.clock.now() - 599_000 })
      expect(await codeOf(await send(test.operator(fresh), route))).not.toBe('reauth_required')
    },
  )

  it.each(OPERATOR_ROUTES.map((route) => [routeKey(route), route] as const))(
    'SEC-24: %s accepts an API key only where 10.3 allows it',
    async (_key, route) => {
      const test = await createTestApplication()
      const key = test.apiKey(test.addApiKey({ scopes: ALL_SCOPES }))
      const headers = { Origin: test.config.publicUrl }
      const hasBody = route.method !== 'GET' && route.method !== 'DELETE'
      const response = await key.request(route.method, concretePath(route.path), hasBody ? {} : undefined, {
        headers,
      })
      const code = await codeOf(response)
      if (route.scope === null) {
        expect([response.status, code]).toEqual([401, 'unauthenticated'])
        expect(test.store.writes()).toBe(0)
        return
      }
      expect(route.method).toBe('GET')
      expect(['unauthenticated', 'invalid_api_key', 'forbidden']).not.toContain(code)
      const others = ALL_SCOPES.filter((scope) => scope !== route.scope)
      const narrow = test.apiKey(test.addApiKey({ scopes: others }))
      const refused = await narrow.request('GET', concretePath(route.path))
      expect([refused.status, await codeOf(refused)]).toEqual([403, 'forbidden'])
    },
  )

  it('SEC-09: the server route accepts only an API key with events:write, never a session or a client key', async () => {
    const test = await createTestApplication()
    const body = { events: [] }
    const session = await test.operator(await test.signIn({ role: 'owner' })).post('/v1/server/events', body)
    expect([session.status, await codeOf(session)]).toEqual([401, 'invalid_api_key'])
    const client = await test.client('web').post('/v1/server/events', body)
    expect(client.status === 401 || client.status === 415).toBe(true)
    const narrow = test.apiKey(
      test.addApiKey({ scopes: ['analytics:read', 'campaign:read', 'segment:read'] }),
    )
    const refused = await narrow.post('/v1/server/events', body)
    expect([refused.status, await codeOf(refused)]).toEqual([403, 'forbidden'])
    const wide = await test
      .apiKey(test.addApiKey({ scopes: ['events:write'] }))
      .post('/v1/server/events', body)
    expect([wide.status, await codeOf(wide)]).toEqual([400, 'validation_failed'])
  })

  it('SEC-31: the two public write routes need a client key, and the public admin routes need none', async () => {
    const test = await createTestApplication()
    for (const path of ['/v1/events', '/v1/decide']) {
      const response = await test.request(path, {
        method: 'POST',
        headers: { 'content-type': 'text/plain;charset=UTF-8', origin: test.config.allowedOrigins[0] ?? '' },
        body: JSON.stringify({ clientKey: `ck_web_${'ff'.repeat(16)}`, platform: 'web' }),
      })
      expect([path, response.status, await codeOf(response)]).toEqual([path, 401, 'invalid_client_key'])
    }
    expect((await test.request('/v1/health')).status).toBe(200)
    expect((await test.request('/v1/admin/meta')).status).toBe(200)
    for (const path of [
      '/v1/admin/auth/login',
      '/v1/admin/auth/token/inspect',
      '/v1/admin/auth/token/redeem',
    ]) {
      const response = await test.anonymous().post(path, {})
      expect([path, response.status, await codeOf(response)]).toEqual([path, 400, 'validation_failed'])
    }
  })
})
