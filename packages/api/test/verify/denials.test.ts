import type { AuditEntry } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { TransientStoreError } from '../../src/kernel/ports/document-store.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication } from '../support/index.js'

const CAMPAIGN = '/v1/admin/campaigns/cmp_01JAYUM1TESTR0UTEPARAM0000'
const OTHER_CAMPAIGN = '/v1/admin/campaigns/cmp_01JAYUM1TESTR0UTEPARAM0001'

async function denials(test: TestApplication): Promise<AuditEntry[]> {
  return (await test.deps.auditLog.list({ action: 'access.denied' }, { limit: 100 })).items
}

describe('SEC-70: a signed-in operator refused for a missing permission leaves an audit entry', () => {
  it('SEC-70: records who was refused, the route template and the permission, and nothing of the request', async () => {
    const test = await createTestApplication()
    const session = await test.signIn({ role: 'viewer' })
    const response = await test
      .operator(session)
      .post(
        `${CAMPAIGN}/publish`,
        { version: 1, note: 'private note text' },
        { query: { q: 'secret-query' } },
      )
    expect(response.status).toBe(403)
    const [entry, ...rest] = await denials(test)
    expect(rest).toEqual([])
    expect(entry).toMatchObject({
      actor: { type: 'operator', id: session.operatorId, label: session.operatorId },
      action: 'access.denied',
      outcome: 'denied',
      requestId: response.headers.get('x-request-id'),
      details: { route: 'POST /v1/admin/campaigns/:id/publish', permission: 'campaign:publish' },
    })
    expect(entry?.target).toBeUndefined()
    const text = JSON.stringify(entry)
    for (const absent of ['TESTR0UTEPARAM', 'private note', 'secret-query', session.token, session.csrf]) {
      expect(text).not.toContain(absent)
    }
  })

  it('SEC-70: writes at most one entry per operator, route and minute', async () => {
    const test = await createTestApplication()
    const viewer = test.operator(await test.signIn({ role: 'viewer' }))
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await viewer.post(`${CAMPAIGN}/publish`, { version: 1 })).status).toBe(403)
      expect((await viewer.post(`${OTHER_CAMPAIGN}/publish`, { version: 1 })).status).toBe(403)
    }
    expect(await denials(test)).toHaveLength(1)
    const before = test.store.writes()
    for (let attempt = 0; attempt < 20; attempt += 1) await viewer.post(`${CAMPAIGN}/publish`, { version: 1 })
    expect(test.store.writes()).toBe(before)
    test.clock.advance(59_000)
    await viewer.post(`${CAMPAIGN}/publish`, { version: 1 })
    expect(await denials(test)).toHaveLength(1)
    test.clock.advance(1_001)
    await viewer.post(`${CAMPAIGN}/publish`, { version: 1 })
    expect(await denials(test)).toHaveLength(2)
  })

  it('SEC-70: counts another route and another operator separately', async () => {
    const test = await createTestApplication()
    const first = test.operator(await test.signIn({ role: 'viewer' }))
    const second = test.operator(await test.signIn({ role: 'viewer' }))
    await first.post(`${CAMPAIGN}/publish`, { version: 1 })
    await first.post(`${CAMPAIGN}/archive`, { version: 1 })
    await first.get('/v1/admin/audit-logs')
    await second.post(`${CAMPAIGN}/publish`, { version: 1 })
    const entries = await denials(test)
    expect(entries.map((entry) => entry.details?.route).sort()).toEqual([
      'GET /v1/admin/audit-logs',
      'POST /v1/admin/campaigns/:id/archive',
      'POST /v1/admin/campaigns/:id/publish',
      'POST /v1/admin/campaigns/:id/publish',
    ])
    expect(new Set(entries.map((entry) => entry.actor.id)).size).toBe(2)
  })

  it('SEC-70: keeps the bound of one entry a minute across two instances over one database', async () => {
    const first = await createTestApplication({ seed: 11 })
    const second = await createTestApplication({ seed: 12, store: first.store })
    const operatorId = 'opr_01JAYUM1TESTR0UTEPARAM0009'
    const onFirst = first.operator(await first.signIn({ role: 'viewer', operatorId }))
    const onSecond = second.operator(await second.signIn({ role: 'viewer', operatorId }))
    expect((await onFirst.post(`${CAMPAIGN}/publish`, { version: 1 })).status).toBe(403)
    expect((await onSecond.post(`${CAMPAIGN}/publish`, { version: 1 })).status).toBe(403)
    expect(await denials(first)).toHaveLength(1)
  })

  it('SEC-70: records nothing for a refusal that is not about a permission', async () => {
    const test = await createTestApplication()
    const owner = await test.signIn({ role: 'owner', authenticatedAt: test.clock.now() - 700_000 })
    expect((await test.operator(owner).post('/v1/admin/api-keys', {})).status).toBe(403)
    const pending = await test.signIn({ role: 'viewer', state: 'pending_mfa' })
    expect((await test.operator(pending).post(`${CAMPAIGN}/publish`, { version: 1 })).status).toBe(403)
    const withoutCsrf = await test.signIn({ role: 'viewer' })
    const forged = await test
      .operator(withoutCsrf)
      .post(`${CAMPAIGN}/publish`, { version: 1 }, { headers: { 'X-Ayumi-Csrf': 'A'.repeat(43) } })
    expect(forged.status).toBe(403)
    expect((await test.anonymous().post(`${CAMPAIGN}/publish`, { version: 1 })).status).toBe(401)
    const key = test.apiKey(test.addApiKey({ scopes: ['segment:read'] }))
    expect((await key.get('/v1/admin/campaigns')).status).toBe(403)
    expect(await denials(test)).toEqual([])
    expect(test.store.writes()).toBe(0)
  })

  it('SEC-70: the refusal stands when its entry cannot be written, and the failure is logged', async () => {
    const test = await createTestApplication()
    const viewer = test.operator(await test.signIn({ role: 'viewer' }))
    test.store.failNext('any', { times: 100, error: new TransientStoreError() })
    const response = await viewer.post(`${CAMPAIGN}/publish`, { version: 1 })
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('forbidden')
    test.store.clearFailures()
    expect(test.logs.map((line) => line.event)).toContain('permission_denial_unrecorded')
    expect(await denials(test)).toEqual([])
  })

  it('SEC-70: the entry is part of the verified chain', async () => {
    const test = await createTestApplication()
    const viewer = test.operator(await test.signIn({ role: 'viewer' }))
    await viewer.post(`${CAMPAIGN}/publish`, { version: 1 })
    await viewer.get('/v1/admin/operators')
    const verification = await test.deps.auditLog.verify({})
    expect(verification).toMatchObject({ valid: true, checked: 2, headSeq: 2 })
  })
})
