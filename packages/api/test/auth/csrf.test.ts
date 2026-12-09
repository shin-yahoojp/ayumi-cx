import { describe, expect, it } from 'vitest'
import { createAuthModule } from '../../src/modules/auth/index.js'
import {
  createAuthTestApplication,
  createFakePasswordHasher,
  seedOperator,
  signInOperator,
} from '../support/auth.js'
import type { AuthSession, AuthTestApplication } from '../support/auth.js'

const ID = `opr_${'0'.repeat(25)}1`
const KEY = `key_${'0'.repeat(25)}1`
const SES = `ses_${'0'.repeat(25)}1`

function concrete(path: string): string {
  if (path.includes('/api-keys/')) return path.replace(':id', KEY)
  if (path.includes('/auth/sessions/')) return path.replace(':id', SES)
  return path.replace(':id', ID)
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.clone().json()) as { error: { code: string } }).error.code
}

function send(
  test: AuthTestApplication,
  session: AuthSession | null,
  method: string,
  path: string,
  headers: Record<string, string | null>,
): Promise<Response> {
  const merged: Record<string, string | null> = {
    'Content-Type': 'application/json',
    Origin: test.config.publicUrl,
    'Sec-Fetch-Site': 'same-origin',
    ...(session === null ? {} : { Cookie: session.cookie, 'X-Ayumi-Csrf': session.csrf }),
    ...headers,
  }
  const sent: Record<string, string> = {}
  for (const [name, value] of Object.entries(merged)) if (value !== null) sent[name] = value
  const init: RequestInit =
    method === 'GET' ? { method, headers: sent } : { method, headers: sent, body: '{}' }
  return test.request(concrete(path), init)
}

describe('request forgery protection on every state-changing admin route (SEC-05)', () => {
  it('covers each route of the module', async () => {
    const test = await createAuthTestApplication()
    const module = createAuthModule(test.deps, { hasher: createFakePasswordHasher() })
    const writes = module.routes.filter((route) => route.method !== 'GET')
    expect(writes.map((route) => `${route.method} ${route.path}`).sort()).toEqual([
      'DELETE /v1/admin/api-keys/:id',
      'DELETE /v1/admin/auth/mfa/totp',
      'DELETE /v1/admin/auth/passkeys/:id',
      'DELETE /v1/admin/auth/sessions/:id',
      'DELETE /v1/admin/operators/:id/invitation',
      'PATCH /v1/admin/operators/:id',
      'POST /v1/admin/api-keys',
      'POST /v1/admin/auth/login',
      'POST /v1/admin/auth/logout',
      'POST /v1/admin/auth/mfa/confirm',
      'POST /v1/admin/auth/mfa/disable',
      'POST /v1/admin/auth/mfa/enroll',
      'POST /v1/admin/auth/mfa/recovery-codes',
      'POST /v1/admin/auth/mfa/verify',
      'POST /v1/admin/auth/passkeys',
      'POST /v1/admin/auth/passkeys/authentication-options',
      'POST /v1/admin/auth/passkeys/registration-options',
      'POST /v1/admin/auth/password',
      'POST /v1/admin/auth/reauth',
      'POST /v1/admin/auth/sso/callback',
      'POST /v1/admin/auth/sso/start',
      'POST /v1/admin/auth/token/inspect',
      'POST /v1/admin/auth/token/redeem',
      'POST /v1/admin/operators/:id/reset-credentials',
      'POST /v1/admin/operators/invitations',
    ])
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    const other = await signInOperator(test, await seedOperator(test))
    const sameOperator = await signInOperator(test, owner)
    const before = JSON.stringify(await test.deps.repositories.operators.list())
    const sessionsBefore = await test.deps.repositories.sessions.listByOperator(owner.operator.id)
    test.store.resetCalls()
    for (const route of writes) {
      const label = `${route.method} ${route.path}`
      const cookie = route.access.kind === 'operator' ? session : null
      const cases: [string, Record<string, string | null>][] = [
        ['no origin', { Origin: null }],
        ['foreign origin', { Origin: 'https://attacker.example.org' }],
        ['cross-site fetch', { 'Sec-Fetch-Site': 'cross-site' }],
        ['same-site fetch', { 'Sec-Fetch-Site': 'same-site' }],
        ['form content type', { 'Content-Type': 'application/x-www-form-urlencoded' }],
        ['no content type', { 'Content-Type': null }],
      ]
      if (cookie !== null) {
        cases.push(
          ['missing token', { 'X-Ayumi-Csrf': null }],
          ['wrong token', { 'X-Ayumi-Csrf': 'A'.repeat(43) }],
          ['token of another operator', { 'X-Ayumi-Csrf': other.csrf }],
          ['token of another session of the same operator', { 'X-Ayumi-Csrf': sameOperator.csrf }],
          ['empty token', { 'X-Ayumi-Csrf': '' }],
        )
      }
      for (const [name, headers] of cases) {
        const response = await send(test, cookie, route.method, route.path, headers)
        expect([label, name, response.status, await errorCode(response)]).toEqual([
          label,
          name,
          403,
          'csrf_failed',
        ])
        expect(response.headers.getSetCookie()).toEqual([])
      }
    }
    expect(test.store.writes()).toBe(0)
    expect(JSON.stringify(await test.deps.repositories.operators.list())).toBe(before)
    expect(await test.deps.repositories.sessions.listByOperator(owner.operator.id)).toEqual(sessionsBefore)
    expect((await test.deps.auditLog.list({ action: 'auth.sign_out' }, { limit: 10 })).items).toEqual([])
  })

  it('answers 401 without a session on every route that needs one', async () => {
    const test = await createAuthTestApplication()
    const module = createAuthModule(test.deps, { hasher: createFakePasswordHasher() })
    const guarded = module.routes.filter((route) => route.access.kind === 'operator')
    expect(guarded).toHaveLength(27)
    for (const route of guarded) {
      const response = await send(test, null, route.method, route.path, {})
      expect([route.path, response.status, await errorCode(response)]).toEqual([
        route.path,
        401,
        'unauthenticated',
      ])
    }
    expect(test.store.calls).toEqual([])
  })

  it('sends no CORS headers from the admin API', async () => {
    const test = await createAuthTestApplication()
    const response = await test.request('/v1/admin/meta', {
      headers: { Origin: test.config.allowedOrigins[0] ?? '' },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_/)
  })
})
