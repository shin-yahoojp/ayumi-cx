import {
  hashSecretToken,
  invitationResponseSchema,
  resetCredentialsResponseSchema,
  sessionResponseSchema,
  tokenInspectResponseSchema,
  tokenRedeemResponseSchema,
} from '@ayumi-cx/core'
import type { AuditEntry, Role } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import type { PasswordHasher } from '../../src/modules/auth/hashing.js'
import {
  TEST_PASSWORD,
  cookieLine,
  cookieValue,
  createAuthTestApplication,
  describeSession,
  deviceCookieName,
  nextTestAddress,
  seedOperator,
  signInOperator,
  submitPassword,
} from '../support/auth.js'
import type { AuthSession, AuthTestApplication, SeededOperator } from '../support/auth.js'

const INSPECT = '/v1/admin/auth/token/inspect'
const REDEEM = '/v1/admin/auth/token/redeem'
const OPERATORS = '/v1/admin/operators'
const SESSION = '/v1/admin/auth/session'
const NEW_PASSWORD = 'saffron-orbit-meadow-77'
const TTL_MS = 259_200_000

async function errorCode(response: Response): Promise<string> {
  return ((await response.clone().json()) as { error: { code: string } }).error.code
}

async function auditEntries(test: AuthTestApplication, action: string): Promise<AuditEntry[]> {
  return (await test.deps.auditLog.list({ action }, { limit: 100 })).items
}

function publicPost(
  test: AuthTestApplication,
  path: string,
  body: unknown,
  cookie?: string,
): Promise<Response> {
  return test.anonymous().post(path, body, {
    bindings: { socketAddress: nextTestAddress() },
    ...(cookie === undefined ? {} : { headers: { Cookie: cookie } }),
  })
}

interface Scene {
  readonly test: AuthTestApplication
  readonly owner: SeededOperator
  readonly session: AuthSession
}

async function scene(mfa: 'required' | 'optional' = 'optional'): Promise<Scene> {
  const test = await createAuthTestApplication({ mfa })
  const owner = await seedOperator(test, { role: 'owner', secondFactor: mfa === 'required' })
  return { test, owner, session: await signInOperator(test, owner) }
}

async function invite(
  { test, session }: Scene,
  email: string,
  role: Role = 'editor',
): Promise<{ token: string; operatorId: string }> {
  const response = await test.operator(session).post(`${OPERATORS}/invitations`, { email, role })
  const body = invitationResponseSchema.parse(await response.json())
  return { token: body.token, operatorId: body.operator.id }
}

async function reset({ test, session }: Scene, operatorId: string): Promise<string> {
  const response = await test.operator(session).post(`${OPERATORS}/${operatorId}/reset-credentials`)
  return resetCredentialsResponseSchema.parse(await response.json()).token
}

describe('POST /auth/token/inspect', () => {
  it('describes an invitation and a reset without consuming them', async () => {
    const stage = await scene()
    const { test } = stage
    const invitation = await invite(stage, 'new@example.com')
    const target = await seedOperator(test, { role: 'viewer', email: 'old@example.com' })
    const resetToken = await reset(stage, target.operator.id)
    for (let round = 0; round < 2; round += 1) {
      const first = await publicPost(test, INSPECT, { token: invitation.token })
      expect(first.status).toBe(200)
      expect(tokenInspectResponseSchema.parse(await first.json())).toEqual({
        kind: 'invitation',
        email: 'new@example.com',
        expiresAt: '2026-12-04T00:00:00.000Z',
      })
      const second = await publicPost(test, INSPECT, { token: resetToken })
      expect(tokenInspectResponseSchema.parse(await second.json())).toEqual({
        kind: 'reset',
        email: 'old@example.com',
        expiresAt: '2026-12-04T00:00:00.000Z',
      })
    }
  })

  it('answers 404 for an unknown, malformed-but-plausible or expired token and 400 for an invalid body', async () => {
    const stage = await scene()
    const { test } = stage
    const invitation = await invite(stage, 'new@example.com')
    for (const token of ['A'.repeat(43), 'B'.repeat(64), `${invitation.token.slice(0, 42)}_`]) {
      const response = await publicPost(test, INSPECT, { token })
      expect([response.status, await errorCode(response)]).toEqual([404, 'not_found'])
    }
    for (const body of [
      {},
      { token: 'short' },
      { token: invitation.token, extra: 1 },
      { token: 'x y'.repeat(20) },
    ]) {
      const response = await publicPost(test, INSPECT, body)
      expect([response.status, await errorCode(response)]).toEqual([400, 'validation_failed'])
    }
    test.clock.advance(TTL_MS - 1)
    expect((await publicPost(test, INSPECT, { token: invitation.token })).status).toBe(200)
    test.clock.advance(1)
    expect((await publicPost(test, INSPECT, { token: invitation.token })).status).toBe(404)
    expect((await publicPost(test, REDEEM, { token: invitation.token, password: NEW_PASSWORD })).status).toBe(
      404,
    )
  })

  it('is limited per address in memory', async () => {
    const stage = await scene()
    const { test } = stage
    const address = '203.0.113.90'
    const bindings = { socketAddress: address }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await test.anonymous().post(INSPECT, { token: 'A'.repeat(43) }, { bindings })
      expect(response.status).toBe(404)
    }
    const limited = await test.anonymous().post(INSPECT, { token: 'A'.repeat(43) }, { bindings })
    expect([limited.status, limited.headers.get('Retry-After')]).toEqual([429, '6'])
  })
})

async function keepStoredToken(test: AuthTestApplication, token: string): Promise<() => Promise<void>> {
  const key = test.deps.keys.credentialToken((await hashSecretToken(token)) ?? '')
  const doc = await test.store.inner.get<unknown>(key.pk, key.sk)
  if (doc === null) throw new Error('the token is not stored')
  return async () => {
    await test.store.inner.put({ ...key, data: doc.data })
  }
}

describe('a store that has not removed a token document yet', () => {
  it('does not extend the 72 hours', async () => {
    const stage = await scene()
    const { test } = stage
    const invitation = await invite(stage, 'new@example.com')
    await (
      await keepStoredToken(test, invitation.token)
    )()
    test.clock.advance(TTL_MS - 1)
    expect((await publicPost(test, INSPECT, { token: invitation.token })).status).toBe(200)
    test.clock.advance(1)
    expect((await publicPost(test, INSPECT, { token: invitation.token })).status).toBe(404)
    expect((await publicPost(test, REDEEM, { token: invitation.token, password: NEW_PASSWORD })).status).toBe(
      404,
    )
    expect((await test.deps.repositories.operators.get(invitation.operatorId))?.operator.status).toBe(
      'invited',
    )
  })

  it('does not bring a replaced or a used token back', async () => {
    const stage = await scene()
    const { test } = stage
    const target = await seedOperator(test, { role: 'editor' })
    const first = await reset(stage, target.operator.id)
    const restoreFirst = await keepStoredToken(test, first)
    const second = await reset(stage, target.operator.id)
    const restoreSecond = await keepStoredToken(test, second)
    await restoreFirst()
    expect((await publicPost(test, INSPECT, { token: first })).status).toBe(404)
    expect((await publicPost(test, REDEEM, { token: first, password: NEW_PASSWORD })).status).toBe(404)
    expect((await publicPost(test, REDEEM, { token: second, password: NEW_PASSWORD })).status).toBe(200)
    await restoreSecond()
    expect((await publicPost(test, INSPECT, { token: second })).status).toBe(404)
    const again = await publicPost(test, REDEEM, { token: second, password: 'another-long-secret-9' })
    expect(again.status).toBe(404)
    expect((await submitPassword(test, target.email, NEW_PASSWORD)).response.status).toBe(200)
  })
})

describe('redeeming an invitation (SEC-07)', () => {
  it('sets the password, activates the operator, names the issuer and issues a trusted-device cookie', async () => {
    const stage = await scene()
    const { test, owner } = stage
    const invitation = await invite(stage, 'new@example.com')
    test.clock.advance(3_600_000)
    const response = await publicPost(test, REDEEM, {
      token: invitation.token,
      password: NEW_PASSWORD,
      displayName: 'Rin Newcomer',
    })
    expect(response.status).toBe(200)
    expect(tokenRedeemResponseSchema.parse(await response.json())).toEqual({ email: 'new@example.com' })
    expect(cookieLine(response, deviceCookieName(test))).toMatch(/Max-Age=7776000$/)
    expect(response.headers.getSetCookie()).toHaveLength(1)
    const stored = await test.deps.repositories.operators.get(invitation.operatorId)
    expect(stored?.operator).toMatchObject({
      status: 'active',
      displayName: 'Rin Newcomer',
      credentialsIssuedBy: owner.operator.id,
      credentialsIssuedAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T01:00:00.000Z',
    })
    expect(stored?.credentials.pendingTokenHash).toBeUndefined()
    expect(stored?.credentials.trustedDevices).toHaveLength(1)
    expect(stored?.credentials.sessionsValidAfter).toBeUndefined()
    const entries = await auditEntries(test, 'operator.invitation.redeem')
    expect(entries.map((entry) => [entry.actor, entry.outcome, entry.details])).toEqual([
      [
        { type: 'operator', id: invitation.operatorId, label: 'new@example.com' },
        'success',
        { issuedBy: owner.operator.id },
      ],
    ])
    const device = cookieValue(response, deviceCookieName(test))
    const step = await submitPassword(test, 'new@example.com', NEW_PASSWORD, { device })
    expect(step.response.status).toBe(200)
    expect(cookieLine(step.response, deviceCookieName(test))).toBeNull()
    const session = sessionResponseSchema.parse(
      await (await test.operator(await describeSession(test, step.token ?? '')).get(SESSION)).json(),
    )
    expect(session.operator).toMatchObject({
      credentialsIssuedBy: owner.operator.id,
      credentialsIssuedAt: '2026-12-01T00:00:00.000Z',
    })
  })

  it('is single use: a second redemption and a later inspection answer 404', async () => {
    const stage = await scene()
    const { test } = stage
    const invitation = await invite(stage, 'new@example.com')
    expect((await publicPost(test, REDEEM, { token: invitation.token, password: NEW_PASSWORD })).status).toBe(
      200,
    )
    const again = await publicPost(test, REDEEM, {
      token: invitation.token,
      password: 'another-long-secret-9',
    })
    expect([again.status, await errorCode(again)]).toEqual([404, 'not_found'])
    expect((await publicPost(test, INSPECT, { token: invitation.token })).status).toBe(404)
    expect((await submitPassword(test, 'new@example.com', 'another-long-secret-9')).response.status).toBe(401)
    expect((await submitPassword(test, 'new@example.com', NEW_PASSWORD)).response.status).toBe(200)
  })

  it('lets exactly one of two concurrent redemptions succeed', async () => {
    const stage = await scene()
    const { test } = stage
    const invitation = await invite(stage, 'new@example.com')
    const responses = await Promise.all([
      publicPost(test, REDEEM, { token: invitation.token, password: NEW_PASSWORD }),
      publicPost(test, REDEEM, { token: invitation.token, password: 'another-long-secret-9' }),
    ])
    expect(responses.map((response) => response.status).sort()).toEqual([200, 404])
    const winner = responses[0].status === 200 ? NEW_PASSWORD : 'another-long-secret-9'
    expect((await submitPassword(test, 'new@example.com', winner)).response.status).toBe(200)
    const entries = await auditEntries(test, 'operator.invitation.redeem')
    expect(entries.map((entry) => entry.outcome).sort()).toEqual(['failure', 'success', 'success'])
  })

  it('applies the password rules and keeps the token usable after a refusal', async () => {
    const stage = await scene()
    const { test } = stage
    const invitation = await invite(stage, 'marigold@example.com')
    for (const password of [
      'short-pass1',
      'prefix-marigold-suffix',
      'my-ayumi-secret-123',
      'aaaaaaaaaaaaaaaa',
    ]) {
      const response = await publicPost(test, REDEEM, { token: invitation.token, password })
      expect([response.status, await errorCode(response)]).toEqual([400, 'validation_failed'])
      expect(response.headers.getSetCookie()).toEqual([])
    }
    const extra = await publicPost(test, REDEEM, {
      token: invitation.token,
      password: NEW_PASSWORD,
      role: 'owner',
    })
    expect(extra.status).toBe(400)
    expect((await publicPost(test, REDEEM, { token: invitation.token, password: NEW_PASSWORD })).status).toBe(
      200,
    )
  })

  it('looks the token up before it hashes the password', async () => {
    const stage = await scene()
    const { test } = stage
    const hasher = test.hasher as PasswordHasher & { calls: string[] }
    hasher.calls.length = 0
    const response = await publicPost(test, REDEEM, { token: 'A'.repeat(43), password: NEW_PASSWORD })
    expect(response.status).toBe(404)
    expect(hasher.calls).toEqual([])
    const invitation = await invite(stage, 'new@example.com')
    await publicPost(test, REDEEM, { token: invitation.token, password: NEW_PASSWORD })
    expect(hasher.calls).toEqual(['hash'])
  })

  it('a withdrawn invitation cannot be redeemed', async () => {
    const stage = await scene()
    const { test, session } = stage
    const invitation = await invite(stage, 'new@example.com')
    await test.operator(session).delete(`${OPERATORS}/${invitation.operatorId}/invitation`)
    const response = await publicPost(test, REDEEM, { token: invitation.token, password: NEW_PASSWORD })
    expect(response.status).toBe(404)
    expect(await auditEntries(test, 'operator.invitation.redeem')).toEqual([])
  })

  it('writes a failure entry and leaves the invitation open when the operator cannot be stored', async () => {
    const stage = await scene()
    const { test } = stage
    const invitation = await invite(stage, 'new@example.com')
    test.store.failNext('put', { times: 1, when: (call) => call.pk === 'OPERATOR' })
    const failed = await publicPost(test, REDEEM, { token: invitation.token, password: NEW_PASSWORD })
    expect(failed.status).toBe(503)
    expect(failed.headers.getSetCookie()).toEqual([])
    const entries = await auditEntries(test, 'operator.invitation.redeem')
    expect(entries.map((entry) => entry.outcome)).toEqual(['failure', 'success'])
    expect((await publicPost(test, REDEEM, { token: invitation.token, password: NEW_PASSWORD })).status).toBe(
      200,
    )
  })
})

describe('redeeming a reset (SEC-07)', () => {
  it('replaces the password, removes the second factor and the stored cookies and ends every session', async () => {
    const stage = await scene('required')
    const { test, owner } = stage
    const target = await seedOperator(test, {
      role: 'publisher',
      secondFactor: true,
      email: 'old@example.com',
    })
    const before = await signInOperator(test, target)
    expect(before.device).not.toBeNull()
    const token = await reset(stage, target.operator.id)
    const issued = await test.deps.repositories.operators.get(target.operator.id)
    expect(issued?.credentials.sessionsValidAfter).toBe(test.clock.now())
    expect(await test.deps.repositories.sessions.listByOperator(target.operator.id)).toEqual([])
    const during = await signInOperator(test, target, { device: before.device })
    test.clock.advance(60_000)
    const response = await publicPost(test, REDEEM, { token, password: NEW_PASSWORD })
    expect(response.status).toBe(200)
    expect(await test.deps.repositories.sessions.listByOperator(target.operator.id)).toEqual([])
    expect(await response.json()).toEqual({ email: 'old@example.com' })
    const newDevice = cookieValue(response, deviceCookieName(test))
    expect(newDevice).not.toBeNull()
    expect((await test.operator(during).get(SESSION)).status).toBe(401)
    const stored = await test.deps.repositories.operators.get(target.operator.id)
    expect(stored?.operator).toMatchObject({
      mfaEnrolled: false,
      status: 'active',
      role: 'publisher',
      displayName: target.operator.displayName,
      credentialsIssuedBy: owner.operator.id,
    })
    expect(stored?.credentials.totp).toBeUndefined()
    expect(stored?.credentials.recoveryCodeHashes).toEqual([])
    expect(stored?.credentials.trustedDevices).toHaveLength(1)
    expect(stored?.credentials.pendingTokenHash).toBeUndefined()
    expect(stored?.credentials.sessionsValidAfter).toBe(test.clock.now())
    expect((await submitPassword(test, target.email, TEST_PASSWORD)).response.status).toBe(401)
    const step = await submitPassword(test, target.email, NEW_PASSWORD)
    expect(await step.response.json()).toEqual({ state: 'pending_enrollment' })
    const entries = await auditEntries(test, 'operator.credentials.redeem')
    expect(entries.map((entry) => [entry.actor.id, entry.outcome, entry.details])).toEqual([
      [target.operator.id, 'success', { issuedBy: owner.operator.id }],
    ])
    expect((await publicPost(test, REDEEM, { token, password: NEW_PASSWORD })).status).toBe(404)
  })

  it('names the issuer to the pending session after the password step', async () => {
    const stage = await scene('required')
    const { test, owner } = stage
    const target = await seedOperator(test, { role: 'editor', secondFactor: true })
    const token = await reset(stage, target.operator.id)
    expect((await publicPost(test, REDEEM, { token, password: NEW_PASSWORD })).status).toBe(200)
    const pendingOperator = async (): Promise<Record<string, unknown>> => {
      const step = await submitPassword(test, target.email, NEW_PASSWORD)
      const pending = await describeSession(test, step.token ?? '')
      const body = sessionResponseSchema.parse(await (await test.operator(pending).get(SESSION)).json())
      expect(body.state).toBe('pending_enrollment')
      return body.operator
    }
    expect(await pendingOperator()).toMatchObject({
      credentialsIssuedBy: owner.operator.id,
      credentialsIssuedByName: owner.operator.displayName,
    })
    const issuer = await test.deps.repositories.operators.get(owner.operator.id)
    if (issuer === null) throw new Error('the issuer is not stored')
    await test.deps.repositories.operators.update(
      { operator: { ...issuer.operator, displayName: 'Mika Renamed' }, credentials: issuer.credentials },
      issuer.operator.version,
    )
    expect(await pendingOperator()).toMatchObject({ credentialsIssuedByName: 'Mika Renamed' })
    const self = await seedOperator(test, { role: 'editor' })
    const plain = sessionResponseSchema.parse(
      await (await test.operator(await signInOperator(test, self)).get(SESSION)).json(),
    )
    expect(plain.operator).not.toHaveProperty('credentialsIssuedByName')
  })

  it('stops counting the earlier trusted-device cookie', async () => {
    const stage = await scene()
    const { test } = stage
    const target = await seedOperator(test, { role: 'editor' })
    const before = await signInOperator(test, target)
    const token = await reset(stage, target.operator.id)
    const redeemed = await publicPost(test, REDEEM, { token, password: NEW_PASSWORD })
    const fresh = cookieValue(redeemed, deviceCookieName(test))
    for (let attempt = 0; attempt < 30; attempt += 1) {
      test.clock.advance(6000)
      const address = `203.0.${String(150 + Math.floor(attempt / 4))}.9`
      await submitPassword(test, target.email, 'wrong-password-value', { address })
    }
    test.clock.advance(6000)
    const old = await submitPassword(test, target.email, NEW_PASSWORD, { device: before.device })
    expect(old.response.status).toBe(429)
    expect((await submitPassword(test, target.email, NEW_PASSWORD, { device: fresh })).response.status).toBe(
      200,
    )
  })

  it('refuses a display name, which belongs to invitations', async () => {
    const stage = await scene()
    const { test } = stage
    const target = await seedOperator(test, { role: 'editor' })
    const token = await reset(stage, target.operator.id)
    const response = await publicPost(test, REDEEM, {
      token,
      password: NEW_PASSWORD,
      displayName: 'Other Name',
    })
    expect([response.status, await errorCode(response)]).toEqual([400, 'validation_failed'])
    expect((await publicPost(test, REDEEM, { token, password: NEW_PASSWORD })).status).toBe(200)
  })

  it('a newer reset invalidates the earlier token', async () => {
    const stage = await scene()
    const { test } = stage
    const target = await seedOperator(test, { role: 'editor' })
    const first = await reset(stage, target.operator.id)
    const second = await reset(stage, target.operator.id)
    expect(second).not.toBe(first)
    expect((await publicPost(test, INSPECT, { token: first })).status).toBe(404)
    expect((await publicPost(test, REDEEM, { token: first, password: NEW_PASSWORD })).status).toBe(404)
    expect((await publicPost(test, REDEEM, { token: second, password: NEW_PASSWORD })).status).toBe(200)
  })

  it('cannot be redeemed once the operator was disabled, and expires after 72 hours', async () => {
    const stage = await scene()
    const { test, session } = stage
    const target = await seedOperator(test, { role: 'editor' })
    const token = await reset(stage, target.operator.id)
    const version = (await test.deps.repositories.operators.get(target.operator.id))?.operator.version
    await test.operator(session).patch(`${OPERATORS}/${target.operator.id}`, { status: 'disabled', version })
    expect((await publicPost(test, REDEEM, { token, password: NEW_PASSWORD })).status).toBe(404)
    const other = await seedOperator(test, { role: 'editor' })
    const late = await reset(stage, other.operator.id)
    test.clock.advance(TTL_MS)
    expect((await publicPost(test, REDEEM, { token: late, password: NEW_PASSWORD })).status).toBe(404)
    expect((await submitPassword(test, other.email, TEST_PASSWORD)).response.status).toBe(200)
  })

  it('shares the hashing queue with sign-in', async () => {
    const releases: (() => void)[] = []
    const base = await createAuthTestApplication()
    const fake = base.hasher
    const gated: PasswordHasher = {
      hash: (password) =>
        new Promise<string>((resolve) => {
          releases.push(() => {
            void fake.hash(password).then(resolve)
          })
        }),
      verify: (password, hash) =>
        new Promise<boolean>((resolve) => {
          releases.push(() => {
            void fake.verify(password, hash).then(resolve)
          })
        }),
      verifyDummy: () => new Promise<false>(() => undefined),
    }
    const test = await createAuthTestApplication({
      store: base.store.inner,
      hasher: gated,
      hashingLimits: { maxWaiting: 1 },
    })
    const owner = await seedOperator(base, { role: 'owner' })
    const target = await seedOperator(base, { role: 'editor' })
    const stage: Scene = { test: base, owner, session: await signInOperator(base, owner) }
    const token = await reset(stage, target.operator.id)
    const running = submitPassword(test, target.email, TEST_PASSWORD)
    const queued = submitPassword(test, owner.email, TEST_PASSWORD)
    for (let turn = 0; turn < 50; turn += 1) await new Promise((resolve) => setImmediate(resolve))
    expect(releases).toHaveLength(1)
    const refused = await publicPost(test, REDEEM, { token, password: NEW_PASSWORD })
    expect([refused.status, await errorCode(refused)]).toEqual([429, 'rate_limited'])
    releases[0]?.()
    while (releases.length < 2) await new Promise((resolve) => setImmediate(resolve))
    releases[1]?.()
    expect((await running).response.status).toBe(200)
    expect((await queued).response.status).toBe(200)
    const accepted = publicPost(test, REDEEM, { token, password: NEW_PASSWORD })
    while (releases.length < 3) await new Promise((resolve) => setImmediate(resolve))
    releases[2]?.()
    expect((await accepted).status).toBe(200)
  })
})
