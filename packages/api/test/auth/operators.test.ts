import {
  ROLES,
  invitationResponseSchema,
  operatorResponseSchema,
  operatorsResponseSchema,
  resetCredentialsResponseSchema,
} from '@ayumi-cx/core'
import type { AuditEntry, Role } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import type { DocumentStore } from '../../src/kernel/ports/document-store.js'
import {
  TEST_PASSWORD,
  createAuthTestApplication,
  seedOperator,
  signInOperator,
  submitPassword,
} from '../support/auth.js'
import type { AuthSession, AuthTestApplication, SeededOperator } from '../support/auth.js'

const OPERATORS = '/v1/admin/operators'
const INVITATIONS = '/v1/admin/operators/invitations'
const SESSION = '/v1/admin/auth/session'
const LOW: readonly Role[] = ['viewer', 'analyst', 'editor']

async function errorCode(response: Response): Promise<string> {
  return ((await response.clone().json()) as { error: { code: string } }).error.code
}

async function outcome(response: Response): Promise<string> {
  return response.status < 300
    ? String(response.status)
    : `${String(response.status)} ${await errorCode(response)}`
}

async function auditEntries(test: AuthTestApplication, action: string): Promise<AuditEntry[]> {
  return (await test.deps.auditLog.list({ action }, { limit: 100 })).items
}

interface Actor {
  readonly seeded: SeededOperator
  readonly session: AuthSession
}

async function actor(test: AuthTestApplication, role: Role): Promise<Actor> {
  const seeded = await seedOperator(test, { role })
  return { seeded, session: await signInOperator(test, seeded) }
}

function expected(actorRole: Role, targetRole: Role, newRole: Role = targetRole): string {
  if (actorRole === 'owner') return 'allowed'
  if (actorRole !== 'admin') return '403 forbidden'
  return LOW.includes(targetRole) && LOW.includes(newRole) ? 'allowed' : '403 forbidden'
}

describe('who may manage whom (SEC-23)', () => {
  for (const actorRole of ROLES) {
    it(`as ${actorRole}: every combination of target role, new role and action`, async () => {
      const test = await createAuthTestApplication()
      await seedOperator(test, { role: 'owner' })
      const { session } = await actor(test, actorRole)
      const client = test.operator(session)
      const observed: Record<string, string> = {}
      const wanted: Record<string, string> = {}
      const note = (label: string, result: string, wantedResult: string, success: string): void => {
        observed[label] = result
        wanted[label] = wantedResult === 'allowed' ? success : wantedResult
      }
      for (const targetRole of ROLES) {
        for (const newRole of ROLES) {
          const target = await seedOperator(test, { role: targetRole })
          const response = await client.patch(`${OPERATORS}/${target.operator.id}`, {
            role: newRole,
            version: target.operator.version,
          })
          note(
            `role ${targetRole} to ${newRole}`,
            await outcome(response),
            expected(actorRole, targetRole, newRole),
            '200',
          )
        }
        const active = await seedOperator(test, { role: targetRole })
        const disable = await client.patch(`${OPERATORS}/${active.operator.id}`, {
          status: 'disabled',
          version: active.operator.version,
        })
        note(`disable ${targetRole}`, await outcome(disable), expected(actorRole, targetRole), '200')
        const disabled = await seedOperator(test, { role: targetRole, status: 'disabled' })
        const enable = await client.patch(`${OPERATORS}/${disabled.operator.id}`, {
          status: 'active',
          version: disabled.operator.version,
        })
        note(`enable ${targetRole}`, await outcome(enable), expected(actorRole, targetRole), '200')
        const resettable = await seedOperator(test, { role: targetRole })
        const reset = await client.post(`${OPERATORS}/${resettable.operator.id}/reset-credentials`)
        note(`reset ${targetRole}`, await outcome(reset), expected(actorRole, targetRole), '200')
        const invite = await client.post(INVITATIONS, {
          email: `new-${targetRole}@example.com`,
          role: targetRole,
        })
        note(`invite ${targetRole}`, await outcome(invite), expected(actorRole, targetRole), '201')
        const invited = await seedOperator(test, { role: targetRole, status: 'invited', password: null })
        const withdraw = await client.delete(`${OPERATORS}/${invited.operator.id}/invitation`)
        note(`withdraw ${targetRole}`, await outcome(withdraw), expected(actorRole, targetRole), '204')
      }
      expect(observed).toEqual(wanted)
      expect(Object.keys(observed)).toHaveLength(66)
      const list = await client.get(OPERATORS)
      expect(await outcome(list)).toBe(
        actorRole === 'owner' || actorRole === 'admin' ? '200' : '403 forbidden',
      )
    })
  }

  it('nobody changes their own role, disables themselves or resets their own credentials', async () => {
    for (const role of ['owner', 'admin'] as const) {
      const test = await createAuthTestApplication()
      await seedOperator(test, { role: 'owner' })
      const { seeded, session } = await actor(test, role)
      const client = test.operator(session)
      const self = `${OPERATORS}/${seeded.operator.id}`
      const version = (await test.deps.repositories.operators.get(seeded.operator.id))?.operator.version
      expect(await outcome(await client.patch(self, { role: 'viewer', version }))).toBe('403 forbidden')
      expect(await outcome(await client.patch(self, { role, version }))).toBe('403 forbidden')
      expect(await outcome(await client.patch(self, { status: 'disabled', version }))).toBe('403 forbidden')
      expect(await outcome(await client.post(`${self}/reset-credentials`))).toBe('403 forbidden')
      expect((await client.get(SESSION)).status).toBe(200)
      const stored = await test.deps.repositories.operators.get(seeded.operator.id)
      expect(stored?.operator).toMatchObject({ role, status: 'active' })
    }
  })

  it('records a refused change once per operator, route and minute', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { role: 'owner' })
    const { seeded, session } = await actor(test, 'admin')
    const client = test.operator(session)
    const path = `${OPERATORS}/${owner.operator.id}`
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const refused = await client.patch(path, { status: 'disabled', version: owner.operator.version })
      expect(refused.status).toBe(403)
    }
    const entries = await auditEntries(test, 'operator.update')
    expect(entries.map((entry) => [entry.actor.id, entry.target?.id, entry.outcome])).toEqual([
      [seeded.operator.id, owner.operator.id, 'denied'],
    ])
    test.clock.advance(60_000)
    await client.patch(path, { status: 'disabled', version: owner.operator.version })
    expect(await auditEntries(test, 'operator.update')).toHaveLength(2)
  })
})

describe('GET /operators', () => {
  it('lists every operator without credentials', async () => {
    const test = await createAuthTestApplication()
    const { session } = await actor(test, 'admin')
    await seedOperator(test, { role: 'viewer', secondFactor: true })
    const response = await test.operator(session).get(OPERATORS)
    expect(response.status).toBe(200)
    const text = await response.clone().text()
    const { items } = operatorsResponseSchema.parse(await response.json())
    expect(items.map((item) => item.role)).toEqual(['admin', 'viewer'])
    for (const secret of ['passwordHash', 'fake.', 'sealed', 'recoveryCodeHashes', 'trustedDevices']) {
      expect(text).not.toContain(secret)
    }
  })
})

describe('POST /operators/invitations', () => {
  it('creates an invited operator and returns the token once', async () => {
    const test = await createAuthTestApplication()
    const { seeded, session } = await actor(test, 'owner')
    const response = await test
      .operator(session)
      .post(INVITATIONS, { email: 'New.Editor@Example.com', role: 'editor', displayName: 'Noa Editor' })
    expect(response.status).toBe(201)
    const body = invitationResponseSchema.parse(await response.json())
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(body.expiresAt).toBe('2026-12-04T00:00:00.000Z')
    expect(body.operator).toMatchObject({
      email: 'new.editor@example.com',
      displayName: 'Noa Editor',
      role: 'editor',
      status: 'invited',
      mfaEnrolled: false,
      invitedBy: seeded.operator.id,
      version: 1,
    })
    expect(JSON.stringify(test.store.calls)).not.toContain(body.token)
    expect(JSON.stringify(test.logs)).not.toContain(body.token)
    const entries = await auditEntries(test, 'operator.invite')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      actor: { id: seeded.operator.id },
      target: { type: 'operator', id: body.operator.id, label: 'new.editor@example.com' },
      outcome: 'success',
      details: { role: 'editor' },
    })
    expect(JSON.stringify(entries)).not.toContain(body.token)
    expect((await submitPassword(test, 'new.editor@example.com', TEST_PASSWORD)).response.status).toBe(401)
  })

  it('names the operator after the local part when no display name is given', async () => {
    const test = await createAuthTestApplication()
    const { session } = await actor(test, 'owner')
    const response = await test
      .operator(session)
      .post(INVITATIONS, { email: 'kai@example.com', role: 'viewer' })
    expect(invitationResponseSchema.parse(await response.json()).operator.displayName).toBe('kai')
  })

  it('answers 409 for an address that is taken and leaves no token behind', async () => {
    const test = await createAuthTestApplication()
    const { seeded, session } = await actor(test, 'owner')
    test.store.resetCalls()
    const response = await test.operator(session).post(INVITATIONS, { email: seeded.email, role: 'viewer' })
    expect(await outcome(response)).toBe('409 already_exists')
    expect(test.store.calls.filter((call) => call.pk?.startsWith('CREDENTIAL') === true)).toEqual([])
    expect(await auditEntries(test, 'operator.invite')).toEqual([])
  })

  it('answers 409 at two hundred operators', async () => {
    const test = await createAuthTestApplication()
    const { session } = await actor(test, 'owner')
    for (let index = 1; index < 200; index += 1) await seedOperator(test, { role: 'viewer', password: null })
    const response = await test
      .operator(session)
      .post(INVITATIONS, { email: 'late@example.com', role: 'viewer' })
    expect(await outcome(response)).toBe('409 limit_exceeded')
    const entries = await auditEntries(test, 'operator.invite')
    expect(entries.map((entry) => entry.outcome)).toEqual(['failure', 'success'])
    const tokens = test.store.calls.filter((call) => call.pk?.startsWith('CREDENTIAL') === true)
    expect(tokens.map((call) => call.operation)).toEqual(['put', 'delete'])
  })

  it('validates the body and needs recent authentication', async () => {
    const test = await createAuthTestApplication()
    const { session } = await actor(test, 'owner')
    for (const body of [
      {},
      { email: 'x@example.com' },
      { email: 'not-an-address', role: 'viewer' },
      { email: 'x@example.com', role: 'root' },
      { email: 'x@example.com', role: 'viewer', displayName: '' },
      { email: 'x@example.com', role: 'viewer', status: 'active' },
    ]) {
      expect(await outcome(await test.operator(session).post(INVITATIONS, body))).toBe(
        '400 validation_failed',
      )
    }
    test.clock.advance(600_001)
    const late = await test.operator(session).post(INVITATIONS, { email: 'x@example.com', role: 'viewer' })
    expect(await outcome(late)).toBe('403 reauth_required')
    expect(await auditEntries(test, 'operator.invite')).toEqual([])
  })
})

describe('DELETE /operators/:id/invitation', () => {
  it('removes an invited operator, frees the address and kills the token', async () => {
    const test = await createAuthTestApplication()
    const { session } = await actor(test, 'owner')
    const invited = invitationResponseSchema.parse(
      await (
        await test.operator(session).post(INVITATIONS, { email: 'gone@example.com', role: 'viewer' })
      ).json(),
    )
    test.clock.advance(600_001)
    const response = await test.operator(session).delete(`${OPERATORS}/${invited.operator.id}/invitation`)
    expect(response.status).toBe(204)
    expect(await test.deps.repositories.operators.get(invited.operator.id)).toBeNull()
    const inspect = await test.anonymous().post('/v1/admin/auth/token/inspect', { token: invited.token })
    expect(inspect.status).toBe(404)
    expect(
      (await auditEntries(test, 'operator.invitation.withdraw')).map((entry) => entry.target?.id),
    ).toEqual([invited.operator.id])
    const again = await test.operator(session).delete(`${OPERATORS}/${invited.operator.id}/invitation`)
    expect(await outcome(again)).toBe('404 not_found')
  })

  it('answers 409 for an operator that is not invited, 404 for an unknown one and 400 for a malformed id', async () => {
    const test = await createAuthTestApplication()
    const { session } = await actor(test, 'owner')
    const active = await seedOperator(test, { role: 'viewer' })
    const client = test.operator(session)
    expect(await outcome(await client.delete(`${OPERATORS}/${active.operator.id}/invitation`))).toBe(
      '409 invalid_state',
    )
    expect(await outcome(await client.delete(`${OPERATORS}/opr_${'7'.repeat(26)}/invitation`))).toBe(
      '404 not_found',
    )
    expect(await outcome(await client.delete(`${OPERATORS}/someone/invitation`))).toBe(
      '400 validation_failed',
    )
    expect(await test.deps.repositories.operators.get(active.operator.id)).not.toBeNull()
  })
})

describe('PATCH /operators/:id', () => {
  it('changes the role, ends the sessions of the target and records both roles', async () => {
    const test = await createAuthTestApplication()
    const { seeded: owner, session } = await actor(test, 'owner')
    const target = await seedOperator(test, { role: 'viewer' })
    const targetSession = await signInOperator(test, target)
    const version = (await test.deps.repositories.operators.get(target.operator.id))?.operator.version ?? 0
    test.clock.advance(1000)
    const response = await test.operator(session).patch(`${OPERATORS}/${target.operator.id}`, {
      role: 'publisher',
      version,
    })
    expect(response.status).toBe(200)
    const { operator } = operatorResponseSchema.parse(await response.json())
    expect(operator).toMatchObject({ role: 'publisher', status: 'active', version: version + 1 })
    expect(operator.updatedAt).toBe('2026-12-01T00:00:01.000Z')
    expect((await test.operator(targetSession).get(SESSION)).status).toBe(401)
    expect(await test.deps.repositories.sessions.listByOperator(target.operator.id)).toEqual([])
    const stored = await test.deps.repositories.operators.get(target.operator.id)
    expect(stored?.credentials.sessionsValidAfter).toBe(test.clock.now())
    const again = await signInOperator(test, target)
    const body = (await (await test.operator(again).get(SESSION)).json()) as { operator: { role: Role } }
    expect(body.operator.role).toBe('publisher')
    const entries = await auditEntries(test, 'operator.update')
    expect(entries.map((entry) => [entry.actor.id, entry.target?.id, entry.details])).toEqual([
      [owner.operator.id, target.operator.id, { role: 'publisher', previousRole: 'viewer' }],
    ])
    expect((await test.operator(session).get(SESSION)).status).toBe(200)
  })

  it('disables and enables: a disabled operator cannot sign in and old sessions stay dead', async () => {
    const test = await createAuthTestApplication()
    const { session } = await actor(test, 'owner')
    const target = await seedOperator(test, { role: 'editor' })
    const targetSession = await signInOperator(test, target)
    const path = `${OPERATORS}/${target.operator.id}`
    const read = async (): Promise<number> =>
      (await test.deps.repositories.operators.get(target.operator.id))?.operator.version ?? 0
    const disabled = await test.operator(session).patch(path, { status: 'disabled', version: await read() })
    expect(disabled.status).toBe(200)
    expect((await test.operator(targetSession).get(SESSION)).status).toBe(401)
    expect((await submitPassword(test, target.email, TEST_PASSWORD)).response.status).toBe(401)
    const twice = await test.operator(session).patch(path, { status: 'disabled', version: await read() })
    expect(await outcome(twice)).toBe('409 invalid_state')
    const enabled = await test.operator(session).patch(path, { status: 'active', version: await read() })
    expect(enabled.status).toBe(200)
    expect((await test.operator(targetSession).get(SESSION)).status).toBe(401)
    expect((await submitPassword(test, target.email, TEST_PASSWORD)).response.status).toBe(200)
    const enabledTwice = await test.operator(session).patch(path, { status: 'active', version: await read() })
    expect(await outcome(enabledTwice)).toBe('409 invalid_state')
    expect((await auditEntries(test, 'operator.update')).map((entry) => entry.details)).toEqual([
      { status: 'active' },
      { status: 'disabled' },
    ])
  })

  it('cannot activate an invitation', async () => {
    const test = await createAuthTestApplication()
    const { session } = await actor(test, 'owner')
    const invited = await seedOperator(test, { role: 'viewer', status: 'invited', password: null })
    const response = await test.operator(session).patch(`${OPERATORS}/${invited.operator.id}`, {
      status: 'active',
      version: invited.operator.version,
    })
    expect(await outcome(response)).toBe('409 invalid_state')
  })

  it('detects a concurrent edit by version', async () => {
    const test = await createAuthTestApplication()
    const { session } = await actor(test, 'owner')
    const target = await seedOperator(test, { role: 'viewer' })
    const path = `${OPERATORS}/${target.operator.id}`
    const stale = await test.operator(session).patch(path, { role: 'editor', version: 7 })
    expect(await outcome(stale)).toBe('409 version_conflict')
    expect(await auditEntries(test, 'operator.update')).toEqual([])
    const stored = await test.deps.repositories.operators.get(target.operator.id)
    expect(stored?.operator.role).toBe('viewer')
  })

  it('validates the body, the id and recent authentication', async () => {
    const test = await createAuthTestApplication()
    const { session } = await actor(test, 'owner')
    const target = await seedOperator(test, { role: 'viewer' })
    const path = `${OPERATORS}/${target.operator.id}`
    const client = test.operator(session)
    for (const body of [
      {},
      { version: 1 },
      { role: 'editor' },
      { role: 'root', version: 1 },
      { status: 'invited', version: 1 },
      { role: 'editor', version: 1, email: 'x@example.com' },
    ]) {
      expect(await outcome(await client.patch(path, body))).toBe('400 validation_failed')
    }
    expect(await outcome(await client.patch(`${OPERATORS}/nobody`, { role: 'editor', version: 1 }))).toBe(
      '400 validation_failed',
    )
    const missing = await client.patch(`${OPERATORS}/opr_${'7'.repeat(26)}`, { role: 'editor', version: 1 })
    expect(await outcome(missing)).toBe('404 not_found')
    test.clock.advance(600_001)
    expect(await outcome(await client.patch(path, { role: 'editor', version: 1 }))).toBe(
      '403 reauth_required',
    )
  })
})

describe('the last active owner', () => {
  it('lets an owner disable or demote another owner while one remains', async () => {
    const test = await createAuthTestApplication()
    const { session } = await actor(test, 'owner')
    const second = await seedOperator(test, { role: 'owner' })
    const third = await seedOperator(test, { role: 'owner' })
    const client = test.operator(session)
    const demoted = await client.patch(`${OPERATORS}/${second.operator.id}`, {
      role: 'admin',
      version: second.operator.version,
    })
    expect(demoted.status).toBe(200)
    const disabled = await client.patch(`${OPERATORS}/${third.operator.id}`, {
      status: 'disabled',
      version: third.operator.version,
    })
    expect(disabled.status).toBe(200)
    expect((await test.deps.repositories.operators.counts()).activeOwners).toBe(1)
  })

  it('answers 409 last_owner when the acting owner stopped being one while the request ran', async () => {
    const base = await createAuthTestApplication()
    const inner = base.store.inner
    const guard = base.deps.keys.ownerGuard()
    let onGuardRead: (() => Promise<void>) | null = null
    const racing: DocumentStore = {
      get: async (pk: string, sk: string) => {
        const hook = onGuardRead
        if (hook !== null && pk === guard.pk && sk === guard.sk) {
          onGuardRead = null
          await hook()
        }
        return inner.get(pk, sk)
      },
      put: (...args: Parameters<DocumentStore['put']>) => inner.put(...args),
      delete: (...args: Parameters<DocumentStore['delete']>) => inner.delete(...args),
      query: (...args: Parameters<DocumentStore['query']>) => inner.query(...args),
      increment: (...args: Parameters<DocumentStore['increment']>) => inner.increment(...args),
      batchPut: (...args: Parameters<DocumentStore['batchPut']>) => inner.batchPut(...args),
      batchDelete: (...args: Parameters<DocumentStore['batchDelete']>) => inner.batchDelete(...args),
      close: () => inner.close(),
    } as DocumentStore
    const test = await createAuthTestApplication({ store: racing })
    const acting = await actor(test, 'owner')
    const target = await seedOperator(test, { role: 'owner' })
    onGuardRead = async () => {
      const { operators } = base.deps.repositories
      const stored = await operators.get(acting.seeded.operator.id)
      if (stored === null) throw new Error('missing operator')
      await inner.put(
        {
          ...base.deps.keys.operator(stored.operator.id),
          data: {
            operator: { ...stored.operator, version: undefined, status: 'disabled' },
            credentials: stored.credentials,
          },
        },
        { ifVersion: stored.operator.version },
      )
    }
    const response = await test.operator(acting.session).patch(`${OPERATORS}/${target.operator.id}`, {
      status: 'disabled',
      version: target.operator.version,
    })
    expect(await outcome(response)).toBe('409 last_owner')
    const stored = await base.deps.repositories.operators.get(target.operator.id)
    expect(stored?.operator.status).toBe('active')
    const entries = await auditEntries(test, 'operator.update')
    expect(entries.map((entry) => entry.outcome)).toEqual(['failure', 'success'])
  })
})

describe('POST /operators/:id/reset-credentials', () => {
  it('returns a reset token once, ends the sessions of the target and records it', async () => {
    const test = await createAuthTestApplication()
    const { seeded: owner, session } = await actor(test, 'owner')
    const target = await seedOperator(test, { role: 'editor' })
    const targetSession = await signInOperator(test, target)
    const response = await test.operator(session).post(`${OPERATORS}/${target.operator.id}/reset-credentials`)
    expect(response.status).toBe(200)
    const body = resetCredentialsResponseSchema.parse(await response.json())
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(body.expiresAt).toBe('2026-12-04T00:00:00.000Z')
    expect((await test.operator(targetSession).get(SESSION)).status).toBe(401)
    expect(JSON.stringify(test.store.calls)).not.toContain(body.token)
    const entries = await auditEntries(test, 'operator.credentials.reset')
    expect(entries.map((entry) => [entry.actor.id, entry.target?.id, entry.outcome, entry.details])).toEqual([
      [owner.operator.id, target.operator.id, 'success', undefined],
    ])
    expect(JSON.stringify(entries)).not.toContain(body.token)
    expect((await submitPassword(test, target.email, TEST_PASSWORD)).response.status).toBe(200)
  })

  it('answers 409 for an operator that is not active and 404 for an unknown one', async () => {
    const test = await createAuthTestApplication()
    const { session } = await actor(test, 'owner')
    const client = test.operator(session)
    for (const status of ['invited', 'disabled'] as const) {
      const target = await seedOperator(test, { role: 'viewer', status, password: null })
      const response = await client.post(`${OPERATORS}/${target.operator.id}/reset-credentials`)
      expect(await outcome(response)).toBe('409 invalid_state')
    }
    const missing = await client.post(`${OPERATORS}/opr_${'7'.repeat(26)}/reset-credentials`)
    expect(await outcome(missing)).toBe('404 not_found')
    test.clock.advance(600_001)
    const target = await seedOperator(test, { role: 'viewer' })
    const late = await client.post(`${OPERATORS}/${target.operator.id}/reset-credentials`)
    expect(await outcome(late)).toBe('403 reauth_required')
    expect(await auditEntries(test, 'operator.credentials.reset')).toEqual([])
  })
})
