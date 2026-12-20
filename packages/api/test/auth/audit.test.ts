import {
  auditEntryPageSchema,
  auditVerificationSchema,
  invitationResponseSchema,
  resetCredentialsResponseSchema,
} from '@ayumi-cx/core'
import type { AuditEntry } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { AUDIT_ACTIONS } from '../../src/modules/auth/index.js'
import {
  TEST_PASSWORD,
  cookieValue,
  createAuthTestApplication,
  describeSession,
  enrollSecondFactor,
  nextTestAddress,
  nextTotpCode,
  seedOperator,
  sessionCookieName,
  signInOperator,
  submitPassword,
} from '../support/auth.js'
import type { AuthSession, AuthTestApplication, SeededOperator } from '../support/auth.js'

const LOGS = '/v1/admin/audit-logs'
const VERIFY = '/v1/admin/audit-logs/verify'
const OPERATORS = '/v1/admin/operators'
const NEW_PASSWORD = 'saffron-orbit-meadow-77'

interface Story {
  readonly test: AuthTestApplication
  readonly owner: SeededOperator
  readonly session: AuthSession
  readonly secrets: readonly string[]
}

async function tellStory(): Promise<Story> {
  const test = await createAuthTestApplication()
  const owner = await seedOperator(test, { role: 'owner' })
  const secrets: string[] = [TEST_PASSWORD, NEW_PASSWORD]
  await submitPassword(test, owner.email, 'wrong-password-value')
  let session = await signInOperator(test, owner)
  secrets.push(session.token)
  const enrolled = await enrollSecondFactor(test, session)
  session = enrolled.session
  secrets.push(enrolled.secret, ...enrolled.recoveryCodes, session.token)
  const regenerated = await test.operator(session).post('/v1/admin/auth/mfa/recovery-codes')
  secrets.push(...((await regenerated.json()) as { recoveryCodes: string[] }).recoveryCodes)
  const invited = invitationResponseSchema.parse(
    await (
      await test
        .operator(session)
        .post(`${OPERATORS}/invitations`, { email: 'new@example.com', role: 'editor' })
    ).json(),
  )
  secrets.push(invited.token)
  await test
    .anonymous()
    .post(
      '/v1/admin/auth/token/redeem',
      { token: invited.token, password: NEW_PASSWORD },
      { bindings: { socketAddress: nextTestAddress() } },
    )
  const version = (await test.deps.repositories.operators.get(invited.operator.id))?.operator.version
  await test.operator(session).patch(`${OPERATORS}/${invited.operator.id}`, { role: 'publisher', version })
  const reset = resetCredentialsResponseSchema.parse(
    await (await test.operator(session).post(`${OPERATORS}/${invited.operator.id}/reset-credentials`)).json(),
  )
  secrets.push(reset.token)
  const key = (await (
    await test.operator(session).post('/v1/admin/api-keys', {
      name: 'Reporting job',
      scopes: ['campaign:read'],
      expiresInDays: 30,
    })
  ).json()) as { apiKey: { id: string }; secret: string }
  secrets.push(key.secret, key.secret.slice(31))
  await test.operator(session).delete(`/v1/admin/api-keys/${key.apiKey.id}`)
  const code = await nextTotpCode(test, enrolled.secret)
  const reauth = await test.operator(session).post('/v1/admin/auth/reauth', { password: TEST_PASSWORD, code })
  if (reauth.status !== 200) throw new Error(`re-authentication failed (${String(reauth.status)})`)
  const rotated = cookieValue(reauth, sessionCookieName(test))
  if (rotated === null) throw new Error('re-authentication did not re-issue the session cookie')
  session = await describeSession(test, rotated, session.device)
  secrets.push(rotated)
  return { test, owner, session, secrets }
}

async function allEntries(test: AuthTestApplication): Promise<AuditEntry[]> {
  return (await test.deps.auditLog.list({}, { limit: 200 })).items
}

async function tamper(
  test: AuthTestApplication,
  seq: number,
  change: (entry: AuditEntry) => AuditEntry,
): Promise<void> {
  const key = test.deps.keys.auditEntry(seq)
  const doc = await test.store.inner.get<AuditEntry>(key.pk, key.sk)
  if (doc === null) throw new Error('the entry is not stored')
  await test.store.inner.put({ ...key, data: change(doc.data) }, { ifVersion: doc.version })
}

describe('what the audit log holds (SEC-70)', () => {
  it('has an entry for every operation of a typical administration session and no secret in any of them', async () => {
    const { test, secrets } = await tellStory()
    const entries = await allEntries(test)
    const actions = new Set(entries.map((entry) => entry.action))
    expect([...actions].sort()).toEqual(
      [
        'apikey.create',
        'apikey.revoke',
        'auth.mfa.enroll',
        'auth.reauth',
        'auth.recovery_codes.regenerate',
        'auth.sign_in',
        'operator.credentials.reset',
        'operator.invitation.redeem',
        'operator.invite',
        'operator.update',
      ].sort(),
    )
    for (const action of actions) expect(Object.values(AUDIT_ACTIONS)).toContain(action)
    expect(entries.filter((entry) => entry.outcome !== 'success')).toEqual([])
    expect(test.logs.filter((line) => line.event === 'sign_in_failures')).toHaveLength(1)
    const text = JSON.stringify(entries)
    for (const secret of secrets) expect(text).not.toContain(secret)
    expect(text).not.toMatch(/198\.51\.\d+\.\d+/)
    expect(entries.map((entry) => entry.seq)).toEqual(
      Array.from({ length: entries.length }, (_, index) => entries.length - index),
    )
    for (const entry of entries) expect(entry.requestId).toMatch(/^req_/)
  })
})

describe('GET /audit-logs', () => {
  it('lists newest first in pages and filters by action and by actor', async () => {
    const { test, owner, session } = await tellStory()
    const total = (await allEntries(test)).length
    const collected: AuditEntry[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const query: Record<string, string> = { limit: '4' }
      if (cursor !== null) query.cursor = cursor
      const response = await test.operator(session).get(LOGS, { query })
      expect(response.status).toBe(200)
      const page = auditEntryPageSchema.parse(await response.json())
      expect(page.items.length).toBeLessThanOrEqual(4)
      collected.push(...page.items)
      cursor = page.nextCursor
      pages += 1
    } while (cursor !== null && pages < 50)
    expect(pages).toBe(Math.ceil(total / 4))
    expect(collected).toHaveLength(total)
    expect(collected.map((entry) => entry.seq)).toEqual(
      Array.from({ length: total }, (_, index) => total - index),
    )

    const byAction = auditEntryPageSchema.parse(
      await (await test.operator(session).get(LOGS, { query: { action: 'operator.invite' } })).json(),
    )
    expect(byAction.items.map((entry) => [entry.action, entry.target?.label])).toEqual([
      ['operator.invite', 'new@example.com'],
    ])
    const invitee = await test.deps.repositories.operators.findByEmail('new@example.com')
    const byActor = auditEntryPageSchema.parse(
      await (await test.operator(session).get(LOGS, { query: { actor: invitee?.operator.id ?? '' } })).json(),
    )
    expect(byActor.items.map((entry) => entry.action)).toEqual(['operator.invitation.redeem'])
    const both = auditEntryPageSchema.parse(
      await (
        await test
          .operator(session)
          .get(LOGS, { query: { actor: owner.operator.id, action: 'apikey.revoke' } })
      ).json(),
    )
    expect(both.items).toHaveLength(1)
  })

  it('answers 400 for an invalid query and an invalid cursor', async () => {
    const { test, session } = await tellStory()
    const queries: Record<string, string>[] = [
      { limit: '0' },
      { limit: 'ten' },
      { action: 'Not An Action' },
      { actor: 'a b' },
      { cursor: 'nonsense' },
      { unknown: '1' },
    ]
    for (const query of queries) {
      const response = await test.operator(session).get(LOGS, { query })
      expect(response.status).toBe(400)
    }
  })

  it('is open to the roles that read the audit log only, and never to an API key', async () => {
    const test = await createAuthTestApplication()
    for (const role of ['viewer', 'analyst', 'editor', 'publisher'] as const) {
      const session = await signInOperator(test, await seedOperator(test, { role }))
      expect((await test.operator(session).get(LOGS)).status).toBe(403)
      expect((await test.operator(session).get(VERIFY)).status).toBe(403)
    }
    for (const role of ['admin', 'owner'] as const) {
      const session = await signInOperator(test, await seedOperator(test, { role }))
      expect((await test.operator(session).get(LOGS)).status).toBe(200)
      expect((await test.operator(session).get(VERIFY)).status).toBe(200)
    }
    expect((await test.request(LOGS)).status).toBe(401)
    expect((await test.request(VERIFY)).status).toBe(401)
  })
})

describe('GET /audit-logs/verify (SEC-71)', () => {
  it('SEC-75: confirms the chain after a mix of actions, in one call and in ranges', async () => {
    const { test, session } = await tellStory()
    const total = (await allEntries(test)).length
    const whole = auditVerificationSchema.parse(await (await test.operator(session).get(VERIFY)).json())
    expect(whole).toEqual({ valid: true, checked: total, headSeq: total, nextSeq: null })
    let fromSeq: number | null = 1
    let checked = 0
    while (fromSeq !== null) {
      const response = await test
        .operator(session)
        .get(VERIFY, { query: { fromSeq: String(fromSeq), limit: '5' } })
      const part = auditVerificationSchema.parse(await response.json())
      expect(part.valid).toBe(true)
      checked += part.checked
      fromSeq = part.nextSeq
    }
    expect(checked).toBe(total)
  })

  it('SEC-70: keeps verifying and listing sign-ins whichever name of the method they carry', async () => {
    const { test, owner, session } = await tellStory()
    for (const method of ['recovery_code', 'recovery', 'totp']) {
      await test.deps.auditLog.append({
        actor: { type: 'operator', id: owner.operator.id, label: owner.email },
        action: AUDIT_ACTIONS.signIn,
        outcome: 'success',
        requestId: 'req_methods',
        details: { method },
      })
    }
    const total = (await allEntries(test)).length
    const whole = auditVerificationSchema.parse(await (await test.operator(session).get(VERIFY)).json())
    expect(whole).toEqual({ valid: true, checked: total, headSeq: total, nextSeq: null })
    const listed = auditEntryPageSchema.parse(
      await (await test.operator(session).get(LOGS, { query: { action: AUDIT_ACTIONS.signIn } })).json(),
    )
    const methods = listed.items.map((entry) => entry.details?.['method'])
    expect(methods).toEqual(expect.arrayContaining(['recovery_code', 'recovery', 'totp']))
  })

  it('names the first altered entry, whichever field was changed', async () => {
    const changes: ((entry: AuditEntry) => AuditEntry)[] = [
      (entry) => ({ ...entry, outcome: entry.outcome === 'success' ? 'failure' : 'success' }),
      (entry) => ({ ...entry, actor: { ...entry.actor, id: 'opr_someoneelse' } }),
      (entry) => ({ ...entry, at: '2020-01-01T00:00:00.000Z' }),
      (entry) => ({ ...entry, details: { counter: 'forged' } }),
      (entry) => ({ ...entry, hash: 'f'.repeat(64) }),
      (entry) => ({ ...entry, prevHash: 'e'.repeat(64) }),
    ]
    for (const change of changes) {
      const { test, session } = await tellStory()
      const total = (await allEntries(test)).length
      await tamper(test, 5, change)
      const result = auditVerificationSchema.parse(await (await test.operator(session).get(VERIFY)).json())
      expect(result.valid).toBe(false)
      expect(result.firstInvalidSeq).toBe(5)
      expect(result.headSeq).toBe(total)
      const before = auditVerificationSchema.parse(
        await (await test.operator(session).get(VERIFY, { query: { fromSeq: '1', limit: '4' } })).json(),
      )
      expect(before).toMatchObject({ valid: true, checked: 4 })
    }
  })

  it('notices a removed entry', async () => {
    const { test, session } = await tellStory()
    const key = test.deps.keys.auditEntry(3)
    await test.store.inner.delete(key.pk, key.sk)
    const result = auditVerificationSchema.parse(await (await test.operator(session).get(VERIFY)).json())
    expect(result).toMatchObject({ valid: false, firstInvalidSeq: 3 })
  })

  it('answers 400 for an invalid range', async () => {
    const { test, session } = await tellStory()
    const queries: Record<string, string>[] = [
      { fromSeq: '-1' },
      { limit: '0' },
      { limit: '1001' },
      { fromSeq: 'x' },
      { extra: '1' },
    ]
    for (const query of queries) {
      expect((await test.operator(session).get(VERIFY, { query })).status).toBe(400)
    }
  })
})

describe('when the audit log cannot be written (SEC-73)', () => {
  it('refuses the change instead of making it unrecorded', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { role: 'owner' })
    const session = await signInOperator(test, owner)
    const before = await test.deps.repositories.operators.list()
    test.store.failNext('put', { times: 1, when: (call) => call.pk?.startsWith('AUDIT#') === true })
    const response = await test
      .operator(session)
      .post(`${OPERATORS}/invitations`, { email: 'new@example.com', role: 'editor' })
    expect(response.status).toBe(503)
    expect(await test.deps.repositories.operators.list()).toEqual(before)
    expect(test.logs.some((line) => line.event === 'audit_append_failed')).toBe(true)
    test.store.failNext('put', { times: 1, when: (call) => call.pk?.startsWith('AUDIT#') === true })
    const refused = await submitPassword(test, owner.email, TEST_PASSWORD)
    expect(refused.response.status).toBe(503)
    expect(refused.response.headers.getSetCookie()).toEqual([])
  })
})
