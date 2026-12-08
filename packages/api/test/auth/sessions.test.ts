import {
  SANITIZER_POLICY_VERSION,
  operatorSessionsResponseSchema,
  reauthResponseSchema,
  sessionResponseSchema,
} from '@ayumi-cx/core'
import type { AuditEntry, SessionResponse } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import {
  ABSOLUTE_LIFETIME_MS,
  IDLE_TIMEOUT_MS,
  TOUCH_INTERVAL_MS,
} from '../../src/modules/auth/session-service.js'
import {
  TEST_PASSWORD,
  cookieLine,
  cookieValue,
  createAuthTestApplication,
  currentTotpCode,
  describeSession,
  holdSessionReservations,
  nextTotpCode,
  seedOperator,
  sessionCookieName,
  signInOperator,
  submitPassword,
} from '../support/auth.js'
import type { AuthSession, AuthTestApplication } from '../support/auth.js'

const SESSION = '/v1/admin/auth/session'
const SESSIONS = '/v1/admin/auth/sessions'
const REAUTH = '/v1/admin/auth/reauth'
const PASSWORD = '/v1/admin/auth/password'
const LOGOUT = '/v1/admin/auth/logout'
const NEW_PASSWORD = 'saffron-orbit-meadow-77'

async function errorCode(response: Response): Promise<string> {
  return ((await response.clone().json()) as { error: { code: string } }).error.code
}

async function auditEntries(test: AuthTestApplication, action: string): Promise<AuditEntry[]> {
  return (await test.deps.auditLog.list({ action }, { limit: 100 })).items
}

async function status(test: AuthTestApplication, session: AuthSession, background = false): Promise<number> {
  const headers: Record<string, string> = background ? { 'X-Ayumi-Background': '1' } : {}
  return (await test.operator(session).get(SESSION, { headers })).status
}

async function reissued(
  test: AuthTestApplication,
  response: Response,
  session: AuthSession,
): Promise<AuthSession> {
  const token = cookieValue(response, sessionCookieName(test))
  if (token === null) throw new Error('the response did not re-issue the session cookie')
  return describeSession(test, token, session.device)
}

describe('GET /auth/session', () => {
  it('describes the session, the operator and what the console needs', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { email: 'owner@example.com', displayName: 'Mika Owner' })
    const session = await signInOperator(test, owner)
    const response = await test.operator(session).get(SESSION)
    expect(response.status).toBe(200)
    const body: SessionResponse = sessionResponseSchema.parse(await response.json())
    expect(body).toMatchObject({
      state: 'full',
      csrfToken: session.csrf,
      expiresAt: '2026-12-01T00:30:00.000Z',
      operator: {
        id: owner.operator.id,
        email: 'owner@example.com',
        displayName: 'Mika Owner',
        role: 'owner',
        mfaEnrolled: false,
      },
      reauthUntil: '2026-12-01T00:10:00.000Z',
      approvalMode: 'solo',
      identityVerification: test.config.identityVerification,
      sanitizerPolicyVersion: SANITIZER_POLICY_VERSION,
    })
    expect(body.permissions).toContain('operator:manage')
    expect(body.permissions).toHaveLength(19)
    expect(body.contentPolicy).toEqual(test.deps.contentPolicy)
    expect(body.operator).not.toHaveProperty('credentialsIssuedBy')
    expect(JSON.stringify(body)).not.toContain('passwordHash')
  })

  it('reports two-person approval once two active operators can approve, and off when approval is off', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    await seedOperator(test, { role: 'publisher', status: 'disabled' })
    await seedOperator(test, { role: 'editor' })
    const session = await signInOperator(test, owner)
    const mode = async (): Promise<string> =>
      ((await (await test.operator(session).get(SESSION)).json()) as SessionResponse).approvalMode
    expect(await mode()).toBe('solo')
    await seedOperator(test, { role: 'publisher' })
    expect(await mode()).toBe('two_person')
    const off = await createAuthTestApplication({ environment: { AYUMI_PUBLISH_APPROVAL: 'off' } })
    const offSession = await signInOperator(off, await seedOperator(off))
    const body = (await (await off.operator(offSession).get(SESSION)).json()) as SessionResponse
    expect(body.approvalMode).toBe('off')
  })

  it('gives the permissions of the role and omits reauthUntil once the window has passed', async () => {
    const test = await createAuthTestApplication()
    const viewer = await seedOperator(test, { role: 'viewer' })
    const session = await signInOperator(test, viewer)
    test.clock.advance(600_000)
    const body = sessionResponseSchema.parse(await (await test.operator(session).get(SESSION)).json())
    expect(body.permissions).toEqual(['campaign:read', 'segment:read', 'analytics:read'])
    expect(body.reauthUntil).toBeUndefined()
  })

  it('agrees with the reauth guard at the edge of the ten-minute window', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    const createKey = (name: string): Promise<Response> =>
      test.operator(session).post('/v1/admin/api-keys', { name, scopes: ['events:write'], expiresInDays: 30 })
    test.clock.advance(599_999)
    const inside = sessionResponseSchema.parse(await (await test.operator(session).get(SESSION)).json())
    expect(inside.reauthUntil).toBe('2026-12-01T00:10:00.000Z')
    expect((await createKey('Inside window')).status).toBe(201)
    test.clock.advance(1)
    const edge = sessionResponseSchema.parse(await (await test.operator(session).get(SESSION)).json())
    expect(edge.reauthUntil).toBeUndefined()
    const refused = await createKey('At the edge')
    expect(refused.status).toBe(403)
    expect(await errorCode(refused)).toBe('reauth_required')
  })

  it('does not count an authentication time later than the clock', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    test.clock.set(test.clock.now() - 1)
    const early = sessionResponseSchema.parse(await (await test.operator(session).get(SESSION)).json())
    expect(early.reauthUntil).toBeUndefined()
    const refused = await test
      .operator(session)
      .post('/v1/admin/api-keys', { name: 'Early', scopes: ['events:write'], expiresInDays: 30 })
    expect(await errorCode(refused)).toBe('reauth_required')
  })

  it('refuses the session of an operator who is no longer active, even if the session was left in place', async () => {
    const test = await createAuthTestApplication()
    const admin = await seedOperator(test, { role: 'admin' })
    const session = await signInOperator(test, admin)
    expect((await test.operator(session).get('/v1/admin/audit-logs')).status).toBe(200)
    const stored = await test.deps.repositories.operators.get(admin.operator.id)
    if (stored === null) throw new Error('the operator is not stored')
    await test.deps.repositories.operators.update(
      { operator: { ...stored.operator, status: 'disabled' }, credentials: stored.credentials },
      stored.operator.version,
    )
    expect(await test.deps.repositories.sessions.listByOperator(admin.operator.id)).toHaveLength(1)
    expect((await test.operator(session).get('/v1/admin/audit-logs')).status).toBe(401)
    expect((await test.operator(session).get(SESSION)).status).toBe(401)
  })

  it('answers 401 without a cookie, with an unknown token and with a malformed one', async () => {
    const test = await createAuthTestApplication()
    const name = sessionCookieName(test)
    expect((await test.request(SESSION)).status).toBe(401)
    for (const value of ['A'.repeat(43), 'short', `${'A'.repeat(42)}=`]) {
      const response = await test.request(SESSION, { headers: { Cookie: `${name}=${value}` } })
      expect([response.status, await errorCode(response)]).toEqual([401, 'unauthenticated'])
    }
  })
})

describe('session lifetime (SEC-04)', () => {
  it('stores only the SHA-256 of the session token', async () => {
    const test = await createAuthTestApplication()
    const session = await signInOperator(test, await seedOperator(test))
    const dump = JSON.stringify(test.store.calls)
    expect(dump).not.toContain(session.token)
    const documents = await test.store.query('OPERATOR_SESSIONS#' + session.operatorId, {})
    expect(JSON.stringify(documents)).not.toContain(session.token)
  })

  it('ends after thirty idle minutes and extends on activity', async () => {
    const test = await createAuthTestApplication()
    const session = await signInOperator(test, await seedOperator(test))
    test.clock.advance(IDLE_TIMEOUT_MS - 1)
    expect(await status(test, session)).toBe(200)
    test.clock.advance(IDLE_TIMEOUT_MS - 1)
    expect(await status(test, session)).toBe(200)
    test.clock.advance(IDLE_TIMEOUT_MS)
    expect(await status(test, session)).toBe(401)
    expect(await status(test, session)).toBe(401)
  })

  it('authenticates background requests without extending the idle timer', async () => {
    const test = await createAuthTestApplication()
    const session = await signInOperator(test, await seedOperator(test))
    for (let minute = 0; minute < 29; minute += 1) {
      test.clock.advance(60_000)
      test.store.resetCalls()
      expect(await status(test, session, true)).toBe(200)
      expect(test.store.writes()).toBe(0)
    }
    test.clock.advance(60_000)
    expect(await status(test, session, true)).toBe(401)
  })

  it('writes the last activity at most once a minute', async () => {
    const test = await createAuthTestApplication()
    const session = await signInOperator(test, await seedOperator(test))
    test.clock.advance(TOUCH_INTERVAL_MS - 1)
    test.store.resetCalls()
    expect(await status(test, session)).toBe(200)
    expect(test.store.writes()).toBe(0)
    test.clock.advance(1)
    expect(await status(test, session)).toBe(200)
    expect(test.store.count('put')).toBe(2)
    test.store.resetCalls()
    expect(await status(test, session)).toBe(200)
    expect(test.store.writes()).toBe(0)
  })

  it('ends twelve hours after the sign-in whatever the activity', async () => {
    const test = await createAuthTestApplication()
    const session = await signInOperator(test, await seedOperator(test))
    const started = test.clock.now()
    while (test.clock.now() - started < ABSOLUTE_LIFETIME_MS - 600_000) {
      test.clock.advance(600_000)
      expect(await status(test, session)).toBe(200)
    }
    const body = sessionResponseSchema.parse(await (await test.operator(session).get(SESSION)).json())
    expect(body.expiresAt).toBe('2026-12-01T12:00:00.000Z')
    test.clock.set(started + ABSOLUTE_LIFETIME_MS - 1)
    expect(await status(test, session)).toBe(200)
    test.clock.advance(1)
    expect(await status(test, session)).toBe(401)
  })

  it('counts the twelve hours from the password step of a two-step sign-in', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const started = test.clock.now()
    const step = await submitPassword(test, owner.email, TEST_PASSWORD)
    const pending = await describeSession(test, step.token ?? '')
    test.clock.advance(300_000)
    const verified = await test
      .operator(pending)
      .post('/v1/admin/auth/mfa/verify', { code: await currentTotpCode(test, owner.totpSecret ?? '') })
    const full = await reissued(test, verified, pending)
    const record = await test.deps.repositories.sessions.listByOperator(owner.operator.id)
    expect(record[0]?.createdAt).toBe(started)
    while (test.clock.now() + 600_000 < started + ABSOLUTE_LIFETIME_MS) {
      test.clock.advance(600_000)
      expect(await status(test, full)).toBe(200)
    }
    test.clock.set(started + ABSOLUTE_LIFETIME_MS - 1)
    expect(await status(test, full)).toBe(200)
    test.clock.advance(1)
    expect(await status(test, full)).toBe(401)
  })

  it('keeps at most ten full sessions and revokes the oldest', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const sessions: AuthSession[] = []
    for (let index = 0; index < 10; index += 1) {
      test.clock.advance(1000)
      sessions.push(await signInOperator(test, owner))
    }
    for (const session of sessions) expect(await status(test, session)).toBe(200)
    test.clock.advance(1000)
    const eleventh = await signInOperator(test, owner)
    expect(await status(test, sessions[0] as AuthSession)).toBe(401)
    expect(await status(test, sessions[1] as AuthSession)).toBe(200)
    expect(await status(test, eleventh)).toBe(200)
    expect(await test.deps.repositories.sessions.listByOperator(owner.operator.id)).toHaveLength(10)
  })

  it('keeps at most three pending sessions, and a pending session never displaces a full one', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const full: AuthSession[] = []
    for (let index = 0; index < 10; index += 1) {
      test.clock.advance(1000)
      full.push(await signInOperator(test, owner))
    }
    const pending: AuthSession[] = []
    for (let index = 0; index < 4; index += 1) {
      test.clock.advance(1000)
      const step = await submitPassword(test, owner.email, TEST_PASSWORD)
      pending.push(await describeSession(test, step.token ?? ''))
    }
    expect(await status(test, pending[0] as AuthSession)).toBe(401)
    for (const session of pending.slice(1)) expect(await status(test, session)).toBe(200)
    for (const session of full) expect(await status(test, session)).toBe(200)
    const code = await nextTotpCode(test, owner.totpSecret ?? '')
    const promoted = await test
      .operator(pending[3] as AuthSession)
      .post('/v1/admin/auth/mfa/verify', { code })
    expect(promoted.status).toBe(200)
    expect(await status(test, full[0] as AuthSession)).toBe(401)
    expect(await status(test, full[1] as AuthSession)).toBe(200)
    const live = await test.deps.repositories.sessions.listByOperator(owner.operator.id)
    expect(live.filter((entry) => entry.state === 'full')).toHaveLength(10)
    expect(live.filter((entry) => entry.state !== 'full')).toHaveLength(2)
  })

  it('ends the sessions of an operator that is disabled or removed', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    const { operators } = test.deps.repositories
    await seedOperator(test)
    const stored = await operators.get(owner.operator.id)
    if (stored === null) throw new Error('missing operator')
    await operators.update(
      { operator: { ...stored.operator, status: 'disabled' }, credentials: stored.credentials },
      stored.operator.version,
    )
    expect(await status(test, session)).toBe(401)
  })

  it('refuses a token that was issued at or before the cut-off of the operator', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    const { operators } = test.deps.repositories
    const stored = await operators.get(owner.operator.id)
    if (stored === null) throw new Error('missing operator')
    await operators.update(
      {
        operator: stored.operator,
        credentials: { ...stored.credentials, sessionsValidAfter: test.clock.now() },
      },
      stored.operator.version,
    )
    expect(await status(test, session)).toBe(401)
    const after = await signInOperator(test, owner)
    expect(await status(test, after)).toBe(200)
  })

  it('does not let a sign-in that verified an older password survive a change made meanwhile', async () => {
    const releases: (() => void)[] = []
    const test = await createAuthTestApplication()
    const fake = test.hasher
    const slow = await createAuthTestApplication({
      store: test.store.inner,
      hasher: {
        hash: (password) => fake.hash(password),
        verify: (password, hash) =>
          new Promise<boolean>((resolve) => {
            releases.push(() => {
              void fake.verify(password, hash).then(resolve)
            })
          }),
        verifyDummy: (password) => fake.verifyDummy(password),
      },
    })
    const owner = await seedOperator(test)
    const acting = await signInOperator(test, owner)
    const racing = submitPassword(slow, owner.email, TEST_PASSWORD)
    while (releases.length === 0) await new Promise((resolve) => setImmediate(resolve))
    const changed = await test.operator(acting).post(PASSWORD, { newPassword: NEW_PASSWORD })
    expect(changed.status).toBe(204)
    releases[0]?.()
    const step = await racing
    expect(step.response.status).toBe(401)
    expect(await slow.deps.repositories.sessions.listByOperator(owner.operator.id)).toHaveLength(1)
  })

  it('does not complete a sign-in when the sessions of the operator were ended while the password was checked', async () => {
    const releases: (() => void)[] = []
    const test = await createAuthTestApplication()
    const fake = test.hasher
    const slow = await createAuthTestApplication({
      seed: 77,
      store: test.store.inner,
      hasher: {
        hash: (password) => fake.hash(password),
        verify: (password, hash) =>
          new Promise<boolean>((resolve) => {
            releases.push(() => {
              void fake.verify(password, hash).then(resolve)
            })
          }),
        verifyDummy: (password) => fake.verifyDummy(password),
      },
    })
    const owner = await seedOperator(test, { role: 'owner' })
    const target = await seedOperator(test, { role: 'editor' })
    const acting = await signInOperator(test, owner)
    const racing = submitPassword(slow, target.email, TEST_PASSWORD)
    while (releases.length === 0) await new Promise((resolve) => setImmediate(resolve))
    const changed = await test.operator(acting).patch(`/v1/admin/operators/${target.operator.id}`, {
      role: 'viewer',
      version: target.operator.version,
    })
    expect(changed.status).toBe(200)
    releases[0]?.()
    const step = await racing
    expect(step.response.status).toBe(401)
    expect(step.response.headers.getSetCookie()).toEqual([])
    expect(await slow.deps.repositories.sessions.listByOperator(target.operator.id)).toEqual([])
  })
})

describe('GET /auth/sessions and DELETE /auth/sessions/:id', () => {
  it('lists the own live sessions, newest first, and marks the current one', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const other = await seedOperator(test)
    const first = await signInOperator(test, owner)
    test.clock.advance(5000)
    const second = await signInOperator(test, owner)
    await signInOperator(test, other)
    const response = await test.operator(second).get(SESSIONS)
    expect(response.status).toBe(200)
    const { items } = operatorSessionsResponseSchema.parse(await response.json())
    expect(items).toEqual([
      {
        id: second.sessionId,
        createdAt: '2026-12-01T00:00:05.000Z',
        lastSeenAt: '2026-12-01T00:00:05.000Z',
        expiresAt: '2026-12-01T00:30:05.000Z',
        current: true,
      },
      {
        id: first.sessionId,
        createdAt: '2026-12-01T00:00:00.000Z',
        lastSeenAt: '2026-12-01T00:00:00.000Z',
        expiresAt: '2026-12-01T00:30:00.000Z',
        current: false,
      },
    ])
    expect(JSON.stringify(items)).not.toContain(first.token)
  })

  it('revokes one of the own sessions and records it', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const first = await signInOperator(test, owner)
    const second = await signInOperator(test, owner)
    const response = await test.operator(second).delete(`${SESSIONS}/${first.sessionId}`)
    expect(response.status).toBe(204)
    expect(response.headers.getSetCookie()).toEqual([])
    expect(await status(test, first)).toBe(401)
    expect(await status(test, second)).toBe(200)
    const entries = await auditEntries(test, 'auth.session.revoke')
    expect(entries.map((entry) => [entry.actor.id, entry.target, entry.outcome])).toEqual([
      [owner.operator.id, { type: 'session', id: first.sessionId }, 'success'],
    ])
    const again = await test.operator(second).delete(`${SESSIONS}/${first.sessionId}`)
    expect([again.status, await errorCode(again)]).toEqual([404, 'not_found'])
  })

  it('never touches the session of another operator', async () => {
    const test = await createAuthTestApplication()
    const mine = await signInOperator(test, await seedOperator(test))
    const theirs = await signInOperator(test, await seedOperator(test))
    const response = await test.operator(mine).delete(`${SESSIONS}/${theirs.sessionId}`)
    expect([response.status, await errorCode(response)]).toEqual([404, 'not_found'])
    expect(await status(test, theirs)).toBe(200)
    const malformed = await test.operator(mine).delete(`${SESSIONS}/not-a-session`)
    expect(malformed.status).toBe(400)
    expect(await auditEntries(test, 'auth.session.revoke')).toEqual([])
  })

  it('revoking the current session clears the cookie', async () => {
    const test = await createAuthTestApplication()
    const session = await signInOperator(test, await seedOperator(test))
    const response = await test.operator(session).delete(`${SESSIONS}/${session.sessionId}`)
    expect(response.status).toBe(204)
    expect(cookieLine(response, sessionCookieName(test))).toBe(
      'ayumi_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0',
    )
    expect(await status(test, session)).toBe(401)
  })
})

describe('POST /auth/logout', () => {
  it('revokes the session, clears the cookie and records the sign-out', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    const other = await signInOperator(test, owner)
    const response = await test.operator(session).post(LOGOUT)
    expect(response.status).toBe(204)
    expect(cookieLine(response, sessionCookieName(test))).toBe(
      'ayumi_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0',
    )
    expect(await status(test, session)).toBe(401)
    expect(await status(test, other)).toBe(200)
    expect((await auditEntries(test, 'auth.sign_out')).map((entry) => entry.actor.id)).toEqual([
      owner.operator.id,
    ])
    expect((await test.operator(session).post(LOGOUT)).status).toBe(401)
  })

  it('is reachable from both pending states', async () => {
    for (const secondFactor of [true, false]) {
      const test = await createAuthTestApplication({ mfa: 'required' })
      const owner = await seedOperator(test, { secondFactor })
      const step = await submitPassword(test, owner.email, TEST_PASSWORD)
      const pending = await describeSession(test, step.token ?? '')
      expect(pending.state).toBe(secondFactor ? 'pending_mfa' : 'pending_enrollment')
      expect((await test.operator(pending).post(LOGOUT)).status).toBe(204)
      expect(await status(test, pending)).toBe(401)
      expect(await auditEntries(test, 'auth.sign_out')).toEqual([])
    }
  })

  it('refuses the sign-out when the audit entry cannot be written (SEC-73)', async () => {
    const test = await createAuthTestApplication()
    const session = await signInOperator(test, await seedOperator(test))
    test.store.failNext('put', { times: 10, when: (call) => call.pk?.startsWith('AUDIT') === true })
    const response = await test.operator(session).post(LOGOUT)
    expect([response.status, await errorCode(response)]).toEqual([503, 'unavailable'])
    test.store.clearFailures()
    expect(await status(test, session)).toBe(200)
  })
})

describe('POST /auth/reauth (SEC-06)', () => {
  it('opens a ten-minute window, re-issues the token and keeps the session id', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    test.clock.advance(600_001)
    const gated = await test.operator(session).post('/v1/admin/auth/mfa/enroll')
    expect([gated.status, await errorCode(gated)]).toEqual([403, 'reauth_required'])
    const response = await test.operator(session).post(REAUTH, { password: TEST_PASSWORD })
    expect(response.status).toBe(200)
    expect(reauthResponseSchema.parse(await response.json())).toEqual({
      reauthUntil: '2026-12-01T00:20:00.001Z',
    })
    expect(await status(test, session)).toBe(401)
    const fresh = await reissued(test, response, session)
    expect(fresh.sessionId).toBe(session.sessionId)
    expect(fresh.csrf).toBe(session.csrf)
    expect((await test.operator(fresh).post('/v1/admin/auth/mfa/enroll')).status).toBe(200)
    test.clock.advance(599_999)
    expect((await test.operator(fresh).post('/v1/admin/auth/mfa/enroll')).status).toBe(200)
    test.clock.advance(1)
    expect((await test.operator(fresh).post('/v1/admin/auth/mfa/enroll')).status).toBe(403)
    expect((await auditEntries(test, 'auth.reauth')).map((entry) => entry.outcome)).toEqual(['success'])
  })

  it('needs the second factor as well once one is enrolled', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await signInOperator(test, owner)
    const missing = await test.operator(session).post(REAUTH, { password: TEST_PASSWORD })
    expect([missing.status, await errorCode(missing)]).toEqual([400, 'validation_failed'])
    const replayed = await test
      .operator(session)
      .post(REAUTH, { password: TEST_PASSWORD, code: await currentTotpCode(test, owner.totpSecret ?? '') })
    expect(replayed.status).toBe(401)
    const code = await nextTotpCode(test, owner.totpSecret ?? '')
    const wrongPassword = await test
      .operator(session)
      .post(REAUTH, { password: 'wrong-password-value', code })
    expect(wrongPassword.status).toBe(401)
    const accepted = await test.operator(session).post(REAUTH, { password: TEST_PASSWORD, code })
    expect(accepted.status).toBe(200)
    const fresh = await reissued(test, accepted, session)
    const again = await test.operator(fresh).post(REAUTH, { password: TEST_PASSWORD, code })
    expect(again.status).toBe(401)
    expect((await auditEntries(test, 'auth.reauth')).map((entry) => entry.details)).toEqual([
      { method: 'totp' },
    ])
  })

  it('accepts a recovery code once', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await signInOperator(test, owner)
    const code = owner.recoveryCodes[0]
    const accepted = await test.operator(session).post(REAUTH, { password: TEST_PASSWORD, code })
    expect(accepted.status).toBe(200)
    const fresh = await reissued(test, accepted, session)
    expect((await test.operator(fresh).post(REAUTH, { password: TEST_PASSWORD, code })).status).toBe(401)
  })

  it('revokes the session after five failures and records the block', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    const other = await signInOperator(test, owner)
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const refused = await test.operator(session).post(REAUTH, { password: 'wrong-password-value' })
      expect([refused.status, await errorCode(refused)]).toEqual([401, 'unauthenticated'])
      expect(await status(test, session)).toBe(200)
    }
    expect((await test.operator(session).post(REAUTH, { password: 'wrong-password-value' })).status).toBe(401)
    expect(await status(test, session)).toBe(401)
    expect(await status(test, other)).toBe(200)
    const blocks = await auditEntries(test, 'auth.block')
    expect(blocks.map((entry) => [entry.details, entry.target])).toEqual([
      [{ counter: 'reauth_session' }, { type: 'operator', id: owner.operator.id }],
    ])
    expect(await auditEntries(test, 'auth.reauth')).toEqual([])
  })

  it('SEC-02: parallel re-authentication guesses on one session check at most five passwords', async () => {
    const test = await createAuthTestApplication()
    const hasher = test.hasher as typeof test.hasher & { calls: string[] }
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    hasher.calls.length = 0
    const held = holdSessionReservations(test, 5)
    const guesses = Promise.all(
      Array.from({ length: 12 }, () =>
        test.operator(session).post(REAUTH, { password: 'wrong-password-value' }),
      ),
    )
    await held.reached
    const right = await test.operator(session).post(REAUTH, { password: TEST_PASSWORD })
    held.release()
    const responses = [...(await guesses), right]
    held.restore()
    expect(held.count()).toBe(5)
    expect(right.status).toBe(401)
    expect(hasher.calls.length).toBeLessThanOrEqual(5)
    expect(responses.map((response) => response.status)).not.toContain(200)
    expect(await status(test, session)).toBe(401)
    expect(await auditEntries(test, 'auth.reauth')).toEqual([])
  })

  it('a success resets the failure count', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    let session = await signInOperator(test, owner)
    for (let round = 0; round < 2; round += 1) {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await test.operator(session).post(REAUTH, { password: 'wrong-password-value' })
      }
      const accepted = await test.operator(session).post(REAUTH, { password: TEST_PASSWORD })
      expect(accepted.status).toBe(200)
      session = await reissued(test, accepted, session)
    }
  })

  it('validates the body and needs a full session', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    expect((await test.anonymous().post(REAUTH, { password: TEST_PASSWORD })).status).toBe(401)
    const step = await submitPassword(test, owner.email, TEST_PASSWORD)
    const pending = await describeSession(test, step.token ?? '')
    const refused = await test.operator(pending).post(REAUTH, { password: TEST_PASSWORD })
    expect([refused.status, await errorCode(refused)]).toEqual([403, 'mfa_required'])
    const session = await signInOperator(test, owner)
    for (const body of [
      {},
      { password: '' },
      { password: TEST_PASSWORD, code: '1' },
      { password: 'x', y: 1 },
    ]) {
      const response = await test.operator(session).post(REAUTH, body)
      expect([response.status, await errorCode(response)]).toEqual([400, 'validation_failed'])
    }
  })
})

describe('POST /auth/password', () => {
  it('removes the records of the other sessions and keeps the acting one', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const acting = await signInOperator(test, owner)
    await signInOperator(test, owner)
    await signInOperator(test, owner)
    expect(await test.deps.repositories.sessions.listByOperator(owner.operator.id)).toHaveLength(3)
    expect((await test.operator(acting).post(PASSWORD, { newPassword: NEW_PASSWORD })).status).toBe(204)
    const left = await test.deps.repositories.sessions.listByOperator(owner.operator.id)
    expect(left.map((record) => record.sessionId)).toEqual([acting.sessionId])
  })

  it('changes the password, re-issues this session and ends the others', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { email: 'owner@example.com' })
    const acting = await signInOperator(test, owner)
    const other = await signInOperator(test, owner)
    const before = await test.deps.repositories.operators.get(owner.operator.id)
    test.clock.advance(1000)
    const response = await test.operator(acting).post(PASSWORD, { newPassword: NEW_PASSWORD })
    expect(response.status).toBe(204)
    expect(await response.text()).toBe('')
    const fresh = await reissued(test, response, acting)
    expect(fresh.sessionId).toBe(acting.sessionId)
    expect(fresh.csrf).toBe(acting.csrf)
    expect(await status(test, acting)).toBe(401)
    expect(await status(test, other)).toBe(401)
    expect(await status(test, fresh)).toBe(200)
    const stored = await test.deps.repositories.operators.get(owner.operator.id)
    expect(stored?.credentials.sessionsValidAfter).toBe(test.clock.now())
    expect(stored?.credentials.passwordHash).not.toBe(before?.credentials.passwordHash)
    expect(stored?.operator.credentialsIssuedBy).toBeUndefined()
    expect(stored?.credentials.trustedDevices).toEqual(before?.credentials.trustedDevices)
    expect((await submitPassword(test, owner.email, TEST_PASSWORD)).response.status).toBe(401)
    expect((await submitPassword(test, owner.email, NEW_PASSWORD)).response.status).toBe(200)
    const entries = await auditEntries(test, 'auth.password.change')
    expect(entries.map((entry) => [entry.actor.id, entry.outcome, entry.details])).toEqual([
      [owner.operator.id, 'success', undefined],
    ])
    expect(JSON.stringify(test.logs)).not.toContain(NEW_PASSWORD)
  })

  it('applies the password rules of SEC-01', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { email: 'marigold@example.com' })
    const session = await signInOperator(test, owner)
    for (const newPassword of [
      'short-pass1',
      'x'.repeat(129),
      'my-Ayumi-secret-123',
      'the-PASSWORD-is-long',
      'prefix-marigold-suffix',
      'aabbaabbaabbaabb',
    ]) {
      const response = await test.operator(session).post(PASSWORD, { newPassword })
      expect([newPassword, response.status, await errorCode(response)]).toEqual([
        newPassword,
        400,
        'validation_failed',
      ])
      const body = (await response.json()) as { error: { details?: { path: string }[] } }
      expect(body.error.details?.[0]?.path).toBe('newPassword')
      expect(JSON.stringify(body)).not.toContain(newPassword)
    }
    expect(await status(test, session)).toBe(200)
    expect(await auditEntries(test, 'auth.password.change')).toEqual([])
  })

  it('needs recent authentication', async () => {
    const test = await createAuthTestApplication()
    const session = await signInOperator(test, await seedOperator(test))
    test.clock.advance(600_001)
    const response = await test.operator(session).post(PASSWORD, { newPassword: NEW_PASSWORD })
    expect([response.status, await errorCode(response)]).toEqual([403, 'reauth_required'])
  })

  it('writes a failure entry and keeps the password when the change cannot be stored', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    test.store.failNext('put', { times: 1, when: (call) => call.pk === 'OPERATOR' })
    const response = await test.operator(session).post(PASSWORD, { newPassword: NEW_PASSWORD })
    expect(response.status).toBe(503)
    const entries = await auditEntries(test, 'auth.password.change')
    expect(entries.map((entry) => entry.outcome)).toEqual(['failure', 'success'])
    expect(new Set(entries.map((entry) => entry.requestId)).size).toBe(1)
    expect((await submitPassword(test, owner.email, TEST_PASSWORD)).response.status).toBe(200)
  })
})
