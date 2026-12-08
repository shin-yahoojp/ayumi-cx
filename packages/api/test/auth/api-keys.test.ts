import { apiKeyCreateResponseSchema, apiKeysResponseSchema, sha256Hex } from '@ayumi-cx/core'
import type { ApiKeyScope, AuditEntry, Role } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { getPrincipal } from '../../src/kernel/http/context.js'
import { json } from '../../src/kernel/http/responses.js'
import type { ApiModule } from '../../src/kernel/http/routes.js'
import { requireApiKey, requireOperator } from '../../src/kernel/security/access.js'
import { createAuthTestApplication, seedOperator, signInOperator } from '../support/auth.js'
import type { AuthSession, AuthTestApplication, SeededOperator } from '../support/auth.js'

const KEYS = '/v1/admin/api-keys'
const OPERATORS = '/v1/admin/operators'
const READ_PROBE = '/v1/admin/probe/campaigns'
const SEGMENT_PROBE = '/v1/admin/probe/segments'
const WRITE_PROBE = '/v1/server/probe/events'
const DAY_MS = 86_400_000

const probeModule: ApiModule = {
  name: 'probe',
  routes: [
    {
      method: 'GET',
      path: READ_PROBE,
      access: requireOperator('campaign:read', { apiKey: true }),
      handler: (c) => json(c, getPrincipal(c)),
    },
    {
      method: 'GET',
      path: SEGMENT_PROBE,
      access: requireOperator('segment:read', { apiKey: true }),
      handler: (c) => json(c, getPrincipal(c)),
    },
    {
      method: 'POST',
      path: WRITE_PROBE,
      access: requireApiKey('events:write'),
      body: 'none',
      handler: (c) => json(c, getPrincipal(c)),
    },
  ],
}

interface Scene {
  readonly test: AuthTestApplication
  readonly admin: SeededOperator
  readonly session: AuthSession
}

async function scene(role: Role = 'admin'): Promise<Scene> {
  const test = await createAuthTestApplication({ extraModules: () => [probeModule] })
  const admin = await seedOperator(test, { role })
  return { test, admin, session: await signInOperator(test, admin) }
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.clone().json()) as { error: { code: string } }).error.code
}

async function auditEntries(test: AuthTestApplication, action: string): Promise<AuditEntry[]> {
  return (await test.deps.auditLog.list({ action }, { limit: 100 })).items
}

async function createKey(
  { test, session }: Scene,
  scopes: ApiKeyScope[] = ['campaign:read'],
  expiresInDays = 30,
  name = 'Reporting job',
): Promise<{ id: string; secret: string }> {
  const response = await test.operator(session).post(KEYS, { name, scopes, expiresInDays })
  if (response.status !== 201) throw new Error(`the key was not created (${String(response.status)})`)
  const body = apiKeyCreateResponseSchema.parse(await response.json())
  return { id: body.apiKey.id, secret: body.secret }
}

function withKey(test: AuthTestApplication, secret: string, method: string, path: string): Promise<Response> {
  return test.request(path, { method, headers: { Authorization: `Bearer ${secret}` } })
}

describe('POST /api-keys (SEC-24)', () => {
  it('shows the secret once, stores only its digest and writes the audit entry', async () => {
    const stage = await scene()
    const { test, admin, session } = stage
    const response = await test
      .operator(session)
      .post(KEYS, { name: 'Reporting job', scopes: ['campaign:read', 'events:write'], expiresInDays: 30 })
    expect(response.status).toBe(201)
    const body = apiKeyCreateResponseSchema.parse(await response.json())
    expect(body.secret).toMatch(/^ayk_[0-9a-z]{26}_[A-Za-z0-9_-]{43}$/)
    expect(body.apiKey).toEqual({
      id: `key_${body.secret.slice(4, 30)}`,
      name: 'Reporting job',
      scopes: ['campaign:read', 'events:write'],
      createdBy: admin.operator.id,
      createdAt: '2026-12-01T00:00:00.000Z',
      expiresAt: '2026-12-31T00:00:00.000Z',
    })
    const record = await test.deps.repositories.apiKeys.get(body.apiKey.id)
    expect(record?.value.secretHash).toBe(await sha256Hex(body.secret))
    const everything = JSON.stringify([...test.store.calls, ...test.logs])
    expect(everything).not.toContain(body.secret)
    expect(everything).not.toContain(body.secret.slice(31))
    const listed = apiKeysResponseSchema.parse(await (await test.operator(session).get(KEYS)).json())
    expect(listed.items).toEqual([body.apiKey])
    expect(JSON.stringify(listed)).not.toContain(record?.value.secretHash)
    const entries = await auditEntries(test, 'apikey.create')
    expect(entries.map((entry) => [entry.actor.id, entry.target, entry.outcome, entry.details])).toEqual([
      [
        admin.operator.id,
        { type: 'api_key', id: body.apiKey.id, label: 'Reporting job' },
        'success',
        { scopes: 'campaign:read events:write', expiresAt: '2026-12-31T00:00:00.000Z' },
      ],
    ])
    expect(JSON.stringify(entries)).not.toContain(body.secret.slice(31))
  })

  it('requires an expiry of 1 to 365 days, known scopes and a recent authentication', async () => {
    const stage = await scene()
    const { test, session } = stage
    const valid = { name: 'Job', scopes: ['campaign:read'], expiresInDays: 365 }
    for (const body of [
      { name: 'Job', scopes: ['campaign:read'] },
      { ...valid, expiresInDays: 0 },
      { ...valid, expiresInDays: 366 },
      { ...valid, expiresInDays: 1.5 },
      { ...valid, scopes: [] },
      { ...valid, scopes: ['campaign:write'] },
      { ...valid, scopes: ['campaign:read', 'campaign:read'] },
      { ...valid, name: '' },
      { ...valid, createdBy: 'opr_other' },
    ]) {
      const response = await test.operator(session).post(KEYS, body)
      expect([response.status, await errorCode(response)]).toEqual([400, 'validation_failed'])
    }
    expect((await test.operator(session).post(KEYS, valid)).status).toBe(201)
    test.clock.advance(599_999)
    expect((await test.operator(session).post(KEYS, valid)).status).toBe(201)
    test.clock.advance(1)
    const stale = await test.operator(session).post(KEYS, valid)
    expect([stale.status, await errorCode(stale)]).toEqual([403, 'reauth_required'])
  })

  it('is open to the roles that manage keys only', async () => {
    const test = await createAuthTestApplication()
    for (const role of ['viewer', 'analyst', 'editor', 'publisher'] as const) {
      const session = await signInOperator(test, await seedOperator(test, { role }))
      const body = { name: 'Job', scopes: ['campaign:read'], expiresInDays: 1 }
      expect((await test.operator(session).post(KEYS, body)).status).toBe(403)
      expect((await test.operator(session).get(KEYS)).status).toBe(403)
      expect((await test.operator(session).delete(`${KEYS}/key_${'0'.repeat(26)}`)).status).toBe(403)
    }
    expect(await test.deps.repositories.apiKeys.list()).toEqual([])
  })

  it('answers 409 limit_exceeded at 50 usable keys and counts neither revoked nor expired ones', async () => {
    const stage = await scene()
    const { test, session } = stage
    const first = await createKey(stage, ['campaign:read'], 1)
    const second = await createKey(stage)
    for (let index = 2; index < 50; index += 1) await createKey(stage)
    const body = { name: 'One more', scopes: ['campaign:read'], expiresInDays: 30 }
    const refused = await test.operator(session).post(KEYS, body)
    expect([refused.status, await errorCode(refused)]).toEqual([409, 'limit_exceeded'])
    const entries = await auditEntries(test, 'apikey.create')
    expect(entries.filter((entry) => entry.outcome === 'failure')).toHaveLength(1)
    expect((await test.operator(session).delete(`${KEYS}/${second.id}`)).status).toBe(204)
    expect((await test.operator(session).post(KEYS, body)).status).toBe(201)
    expect((await test.operator(session).post(KEYS, body)).status).toBe(409)
    test.clock.advance(DAY_MS)
    const later = await signInOperator(test, stage.admin)
    expect((await test.operator(later).post(KEYS, body)).status).toBe(201)
    expect((await withKey(test, first.secret, 'GET', READ_PROBE)).status).toBe(401)
  })
})

describe('DELETE /api-keys/:id', () => {
  it('revokes the key at once, keeps it listed and is idempotent', async () => {
    const stage = await scene()
    const { test, session } = stage
    const key = await createKey(stage)
    expect((await withKey(test, key.secret, 'GET', READ_PROBE)).status).toBe(200)
    test.clock.advance(1000)
    expect((await test.operator(session).delete(`${KEYS}/${key.id}`)).status).toBe(204)
    const refused = await withKey(test, key.secret, 'GET', READ_PROBE)
    expect([refused.status, await errorCode(refused)]).toEqual([401, 'invalid_api_key'])
    const listed = apiKeysResponseSchema.parse(await (await test.operator(session).get(KEYS)).json())
    expect(listed.items[0]?.revokedAt).toBe('2026-12-01T00:00:01.000Z')
    expect((await test.operator(session).delete(`${KEYS}/${key.id}`)).status).toBe(204)
    const entries = await auditEntries(test, 'apikey.revoke')
    expect(entries.map((entry) => [entry.target, entry.outcome])).toEqual([
      [{ type: 'api_key', id: key.id, label: 'Reporting job' }, 'success'],
    ])
  })

  it('answers 404 for an unknown key and 400 for a malformed identifier', async () => {
    const { test, session } = await scene()
    const unknown = await test.operator(session).delete(`${KEYS}/key_${'0'.repeat(26)}`)
    expect([unknown.status, await errorCode(unknown)]).toEqual([404, 'not_found'])
    expect((await test.operator(session).delete(`${KEYS}/not-a-key`)).status).toBe(400)
  })

  it('needs the CSRF token', async () => {
    const stage = await scene()
    const { test, session } = stage
    const key = await createKey(stage)
    const response = await test.request(`${KEYS}/${key.id}`, {
      method: 'DELETE',
      headers: { Cookie: session.cookie, Origin: test.config.publicUrl, 'Sec-Fetch-Site': 'same-origin' },
    })
    expect(response.status).toBe(403)
    expect((await withKey(test, key.secret, 'GET', READ_PROBE)).status).toBe(200)
  })
})

describe('authenticating with an API key', () => {
  it('admits the key on routes of its scopes and nowhere else', async () => {
    const stage = await scene()
    const { test, admin } = stage
    const key = await createKey(stage, ['campaign:read', 'events:write'])
    const read = await withKey(test, key.secret, 'GET', READ_PROBE)
    expect(read.status).toBe(200)
    expect(await read.json()).toEqual({
      kind: 'api_key',
      keyId: key.id,
      createdBy: admin.operator.id,
      scopes: ['campaign:read', 'events:write'],
    })
    expect((await withKey(test, key.secret, 'POST', WRITE_PROBE)).status).toBe(200)
    const outside = await withKey(test, key.secret, 'GET', SEGMENT_PROBE)
    expect([outside.status, await errorCode(outside)]).toEqual([403, 'forbidden'])
    for (const path of [KEYS, '/v1/admin/auth/session', '/v1/admin/audit-logs', OPERATORS]) {
      expect((await withKey(test, key.secret, 'GET', path)).status).toBe(401)
    }
    const readOnly = await createKey(stage, ['campaign:read'])
    expect((await withKey(test, readOnly.secret, 'POST', WRITE_PROBE)).status).toBe(403)
  })

  it('refuses a wrong secret, a secret for another key and a malformed one in the same way', async () => {
    const stage = await scene()
    const { test } = stage
    const key = await createKey(stage)
    const other = await createKey(stage)
    const flipped = `${key.secret.slice(0, -1)}${key.secret.endsWith('A') ? 'B' : 'A'}`
    const swapped = `${key.secret.slice(0, 31)}${other.secret.slice(31)}`
    const unknown = `ayk_${'0'.repeat(26)}_${'A'.repeat(43)}`
    for (const secret of [flipped, swapped, unknown, 'ayk_short', key.secret.toUpperCase()]) {
      const response = await withKey(test, secret, 'GET', READ_PROBE)
      expect([response.status, await errorCode(response)]).toEqual([401, 'invalid_api_key'])
    }
    const basic = await test.request(READ_PROBE, { headers: { Authorization: `Basic ${key.secret}` } })
    expect(basic.status).toBe(401)
    expect((await test.request(WRITE_PROBE, { method: 'POST' })).status).toBe(401)
  })

  it('stops at the expiry', async () => {
    const stage = await scene()
    const { test } = stage
    const key = await createKey(stage, ['campaign:read'], 2)
    test.clock.advance(2 * DAY_MS - 1)
    expect((await withKey(test, key.secret, 'GET', READ_PROBE)).status).toBe(200)
    test.clock.advance(1)
    expect((await withKey(test, key.secret, 'GET', READ_PROBE)).status).toBe(401)
  })

  it('stops when its creator is disabled or loses the role that manages keys, and works again afterwards', async () => {
    const stage = await scene()
    const { test, admin } = stage
    const key = await createKey(stage, ['campaign:read', 'events:write'])
    const owner = await seedOperator(test, { role: 'owner' })
    const ownerSession = await signInOperator(test, owner)
    async function patch(change: Record<string, string>): Promise<void> {
      const version = (await test.deps.repositories.operators.get(admin.operator.id))?.operator.version
      const response = await test
        .operator(ownerSession)
        .patch(`${OPERATORS}/${admin.operator.id}`, { ...change, version })
      expect(response.status).toBe(200)
    }
    await patch({ status: 'disabled' })
    expect((await withKey(test, key.secret, 'GET', READ_PROBE)).status).toBe(401)
    expect((await withKey(test, key.secret, 'POST', WRITE_PROBE)).status).toBe(401)
    await patch({ status: 'active' })
    expect((await withKey(test, key.secret, 'GET', READ_PROBE)).status).toBe(200)
    await patch({ role: 'publisher' })
    expect((await withKey(test, key.secret, 'GET', READ_PROBE)).status).toBe(401)
    expect((await withKey(test, key.secret, 'POST', WRITE_PROBE)).status).toBe(401)
    await patch({ role: 'owner' })
    expect((await withKey(test, key.secret, 'POST', WRITE_PROBE)).status).toBe(200)
  })

  it('writes the day of use at most once per key and day', async () => {
    const stage = await scene()
    const { test, session } = stage
    const key = await createKey(stage)
    test.store.resetCalls()
    await withKey(test, key.secret, 'GET', READ_PROBE)
    expect(test.store.writes()).toBe(1)
    for (let use = 0; use < 5; use += 1) await withKey(test, key.secret, 'GET', READ_PROBE)
    expect(test.store.writes()).toBe(1)
    const listed = apiKeysResponseSchema.parse(await (await test.operator(session).get(KEYS)).json())
    expect(listed.items[0]?.lastUsedDay).toBe('20261201')
    test.clock.advance(DAY_MS)
    test.store.resetCalls()
    await withKey(test, key.secret, 'GET', READ_PROBE)
    await withKey(test, key.secret, 'GET', READ_PROBE)
    expect(test.store.writes()).toBe(1)
    expect((await test.deps.repositories.apiKeys.get(key.id))?.value.key.lastUsedDay).toBe('20261202')
  })

  it('still admits the key when the day of use cannot be written', async () => {
    const stage = await scene()
    const { test } = stage
    const key = await createKey(stage)
    test.store.failNext('put', { times: 1 })
    expect((await withKey(test, key.secret, 'GET', READ_PROBE)).status).toBe(200)
    expect(test.logs.some((line) => line.event === 'api_key_usage_not_recorded')).toBe(true)
    expect(JSON.stringify(test.logs)).not.toContain(key.secret.slice(31))
  })

  it('does not accept an unknown secret without looking, nor write anything for it', async () => {
    const { test } = await scene()
    test.store.resetCalls()
    const response = await withKey(test, `ayk_${'0'.repeat(26)}_${'A'.repeat(43)}`, 'GET', READ_PROBE)
    expect(response.status).toBe(401)
    expect(test.store.writes()).toBe(0)
  })
})
