import type { AuditEntry } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { ensureOwners } from '../../src/modules/auth/index.js'
import type { DocumentStore } from '../../src/kernel/ports/document-store.js'
import {
  TEST_PASSWORD,
  cookieHeader,
  createAuthTestApplication,
  fakePasswordHash,
  seedOperator,
  signInOperator,
  submitPassword,
} from '../support/auth.js'
import type { AuthTestApplication, AuthTestOverrides } from '../support/auth.js'

const SESSION = '/v1/admin/auth/session'
const OPERATORS = '/v1/admin/operators'
const FIRST_EMAIL = 'founder@example.com'
const FIRST_PASSWORD = 'granite-willow-compass-19'
const RESCUE_EMAIL = 'rescue@example.com'
const RESCUE_PASSWORD = 'copper-meadow-signal-63'

let seeds = 1000

// Instances that share a store need their own random sequence, or they would issue identical tokens.
function nextSeed(): number {
  seeds += 1
  return seeds
}

async function auditEntries(test: AuthTestApplication, action: string): Promise<AuditEntry[]> {
  return (await test.deps.auditLog.list({ action }, { limit: 100 })).items
}

function withBootstrap(overrides: AuthTestOverrides = {}): Promise<AuthTestApplication> {
  return createAuthTestApplication({
    seed: nextSeed(),
    ...overrides,
    environment: { AYUMI_BOOTSTRAP_ADMIN_EMAIL: FIRST_EMAIL, ...overrides.environment },
    secrets: { bootstrapPasswordHash: fakePasswordHash(FIRST_PASSWORD), ...overrides.secrets },
  })
}

function withRecovery(
  store: DocumentStore,
  password = RESCUE_PASSWORD,
  email = RESCUE_EMAIL,
  overrides: AuthTestOverrides = {},
): Promise<AuthTestApplication> {
  return createAuthTestApplication({
    seed: nextSeed(),
    ...overrides,
    store,
    environment: { AYUMI_RECOVERY_OWNER_EMAIL: email, ...overrides.environment },
    secrets: { recoveryPasswordHash: fakePasswordHash(password) },
  })
}

describe('the first owner (SEC-05)', () => {
  it('exists before the first sign-in is checked and is recorded once', async () => {
    const test = await withBootstrap()
    expect(await test.deps.repositories.operators.list()).toEqual([])
    const step = await submitPassword(test, FIRST_EMAIL, FIRST_PASSWORD)
    expect(step.response.status).toBe(200)
    expect(step.state).toBe('full')
    const stored = await test.deps.repositories.operators.findByEmail(FIRST_EMAIL)
    expect(stored?.operator).toMatchObject({
      email: FIRST_EMAIL,
      displayName: 'founder',
      role: 'owner',
      status: 'active',
      mfaEnrolled: false,
    })
    expect(stored?.credentials.passwordHash).toBe(fakePasswordHash(FIRST_PASSWORD))
    expect((await test.deps.repositories.environment.read())?.value.bootstrapped).toBe(true)
    const entries = await auditEntries(test, 'system.bootstrap')
    expect(entries.map((entry) => [entry.actor, entry.target, entry.outcome, entry.requestId])).toEqual([
      [
        { type: 'system', id: 'system', label: 'system' },
        { type: 'operator', id: stored?.operator.id, label: FIRST_EMAIL },
        'success',
        'system',
      ],
    ])
    await submitPassword(test, FIRST_EMAIL, FIRST_PASSWORD)
    await ensureOwners(test.deps)
    expect(await auditEntries(test, 'system.bootstrap')).toHaveLength(1)
    expect(await test.deps.repositories.operators.list()).toHaveLength(1)
  })

  it('lower-cases the configured address and sends the owner to enrollment where a second factor is required', async () => {
    const test = await withBootstrap({
      mfa: 'required',
      environment: { AYUMI_BOOTSTRAP_ADMIN_EMAIL: 'Founder@Example.com' },
    })
    const step = await submitPassword(test, FIRST_EMAIL, FIRST_PASSWORD)
    expect(await step.response.json()).toEqual({ state: 'pending_enrollment' })
  })

  it('is created by the first authenticated request too', async () => {
    const test = await withBootstrap()
    const response = await test.request(SESSION, {
      headers: { Cookie: cookieHeader(test, 'A'.repeat(43), null) },
    })
    expect(response.status).toBe(401)
    expect(await test.deps.repositories.operators.findByEmail(FIRST_EMAIL)).not.toBeNull()
  })

  it('needs both the address and the hash', async () => {
    const onlyEmail = await createAuthTestApplication({
      environment: { AYUMI_BOOTSTRAP_ADMIN_EMAIL: FIRST_EMAIL },
    })
    const onlyHash = await createAuthTestApplication({
      secrets: { bootstrapPasswordHash: fakePasswordHash(FIRST_PASSWORD) },
    })
    for (const test of [onlyEmail, onlyHash]) {
      expect((await submitPassword(test, FIRST_EMAIL, FIRST_PASSWORD)).response.status).toBe(401)
      expect(await test.deps.repositories.operators.list()).toEqual([])
      expect((await test.deps.repositories.environment.read())?.value.bootstrapped).toBe(false)
      expect(await auditEntries(test, 'system.bootstrap')).toEqual([])
    }
  })

  it('ignores the variables after the first application, whatever they name later', async () => {
    const first = await withBootstrap()
    await ensureOwners(first.deps)
    const second = await createAuthTestApplication({
      seed: nextSeed(),
      store: first.store.inner,
      environment: { AYUMI_BOOTSTRAP_ADMIN_EMAIL: 'other@example.com' },
      secrets: { bootstrapPasswordHash: fakePasswordHash('another-secret-value-5') },
    })
    await ensureOwners(second.deps)
    expect(
      (await submitPassword(second, 'other@example.com', 'another-secret-value-5')).response.status,
    ).toBe(401)
    expect((await submitPassword(second, FIRST_EMAIL, FIRST_PASSWORD)).response.status).toBe(200)
    expect(await second.deps.repositories.operators.list()).toHaveLength(1)
    expect(await auditEntries(second, 'system.bootstrap')).toHaveLength(1)
  })

  it('does not replace the password of an operator who already holds the address', async () => {
    const base = await createAuthTestApplication()
    const existing = await seedOperator(base, { email: FIRST_EMAIL, role: 'viewer' })
    const test = await withBootstrap({ store: base.store.inner })
    expect((await submitPassword(test, FIRST_EMAIL, FIRST_PASSWORD)).response.status).toBe(401)
    expect((await submitPassword(test, FIRST_EMAIL, existing.password)).response.status).toBe(200)
    const stored = await test.deps.repositories.operators.findByEmail(FIRST_EMAIL)
    expect(stored?.operator.role).toBe('viewer')
    expect(await auditEntries(test, 'system.bootstrap')).toEqual([])
    expect((await test.deps.repositories.environment.read())?.value.bootstrapped).toBe(true)
  })

  it('creates one owner when several instances start together', async () => {
    const base = await createAuthTestApplication()
    const instances = await Promise.all([1, 2, 3].map(() => withBootstrap({ store: base.store.inner })))
    await Promise.all(instances.map((test) => ensureOwners(test.deps)))
    expect(await base.deps.repositories.operators.list()).toHaveLength(1)
    expect((await submitPassword(base, FIRST_EMAIL, FIRST_PASSWORD)).response.status).toBe(200)
  })

  it('records a failure and tries again on the next request when the owner cannot be stored', async () => {
    const test = await withBootstrap()
    test.store.failNext('put', { times: 1, when: (call) => call.pk === 'OPERATOR' })
    const failed = await submitPassword(test, FIRST_EMAIL, FIRST_PASSWORD)
    expect(failed.response.status).toBe(503)
    expect((await test.deps.repositories.environment.read())?.value.bootstrapped).toBe(false)
    expect((await submitPassword(test, FIRST_EMAIL, FIRST_PASSWORD)).response.status).toBe(200)
    const entries = await auditEntries(test, 'system.bootstrap')
    expect(entries.map((entry) => entry.outcome).sort()).toEqual(['failure', 'success', 'success'])
  })
})

describe('owner recovery (SEC-06)', () => {
  it('turns an existing operator into an active owner with the new password and nothing else left', async () => {
    const base = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(base, { role: 'owner', secondFactor: true })
    const target = await seedOperator(base, {
      email: RESCUE_EMAIL,
      role: 'viewer',
      status: 'disabled',
      secondFactor: true,
    })
    const ownerSession = await signInOperator(base, owner)
    const version = (await base.deps.repositories.operators.get(target.operator.id))?.operator.version
    await base
      .operator(ownerSession)
      .patch(`${OPERATORS}/${target.operator.id}`, { status: 'active', version })
    const before = await signInOperator(base, target)
    const reset = await base
      .operator(ownerSession)
      .post(`${OPERATORS}/${target.operator.id}/reset-credentials`)
    expect(reset.status).toBe(200)
    const again = await signInOperator(base, target, { device: before.device })
    base.clock.advance(60_000)

    const test = await withRecovery(base.store.inner, RESCUE_PASSWORD, 'Rescue@Example.com', {
      mfa: 'required',
      startMs: base.clock.now(),
    })
    await ensureOwners(test.deps)
    expect(await test.deps.repositories.sessions.listByOperator(target.operator.id)).toEqual([])
    const step = await submitPassword(test, RESCUE_EMAIL, RESCUE_PASSWORD, { device: before.device })
    expect(step.response.status).toBe(200)
    expect(await step.response.json()).toEqual({ state: 'pending_enrollment' })
    const stored = await test.deps.repositories.operators.get(target.operator.id)
    expect(stored?.operator).toMatchObject({ role: 'owner', status: 'active', mfaEnrolled: false })
    expect(stored?.operator.credentialsIssuedBy).toBeUndefined()
    expect(stored?.operator.credentialsIssuedAt).toBeUndefined()
    expect(stored?.credentials.totp).toBeUndefined()
    expect(stored?.credentials.totpCandidate).toBeUndefined()
    expect(stored?.credentials.recoveryCodeHashes).toEqual([])
    expect(stored?.credentials.pendingTokenHash).toBeUndefined()
    expect(stored?.credentials.sessionsValidAfter).toBe(test.clock.now())
    expect(stored?.credentials.passwordHash).toBe(fakePasswordHash(RESCUE_PASSWORD))
    expect(stored?.credentials.trustedDevices).toEqual([])
    expect((await test.operator(again).get(SESSION)).status).toBe(401)
    expect((await test.operator(ownerSession).get(SESSION)).status).toBe(200)
    expect((await submitPassword(test, RESCUE_EMAIL, TEST_PASSWORD)).response.status).toBe(401)
    const { token } = (await reset.json()) as { token: string }
    const inspect = await test.anonymous().post('/v1/admin/auth/token/inspect', { token })
    expect(inspect.status).toBe(404)
    const entries = await auditEntries(test, 'system.recovery')
    expect(entries.map((entry) => [entry.actor.type, entry.target, entry.outcome])).toEqual([
      ['system', { type: 'operator', id: target.operator.id, label: RESCUE_EMAIL }, 'success'],
    ])
  })

  it('creates the owner when nobody holds the address', async () => {
    const base = await createAuthTestApplication()
    const test = await withRecovery(base.store.inner)
    const step = await submitPassword(test, RESCUE_EMAIL, RESCUE_PASSWORD)
    expect(step.state).toBe('full')
    const stored = await test.deps.repositories.operators.findByEmail(RESCUE_EMAIL)
    expect(stored?.operator).toMatchObject({ role: 'owner', status: 'active', displayName: 'rescue' })
    const entries = await auditEntries(test, 'system.recovery')
    expect(entries).toHaveLength(1)
    expect(entries[0]?.target).toBeUndefined()
  })

  it('is applied once per pair of address and hash, across restarts', async () => {
    const base = await createAuthTestApplication()
    const first = await withRecovery(base.store.inner)
    await ensureOwners(first.deps)
    const created = await first.deps.repositories.operators.findByEmail(RESCUE_EMAIL)
    if (created === null) throw new Error('the recovery did not create the owner')
    const session = await signInOperator(first, {
      operator: created.operator,
      email: RESCUE_EMAIL,
      password: RESCUE_PASSWORD,
      totpSecret: null,
      recoveryCodes: [],
    })
    const changed = await first.operator(session).post('/v1/admin/auth/password', {
      newPassword: 'meadow-lantern-orbit-88',
    })
    expect(changed.status).toBe(204)

    const restarted = await withRecovery(base.store.inner, RESCUE_PASSWORD, RESCUE_EMAIL, {
      startMs: first.clock.now() + 1000,
    })
    expect((await submitPassword(restarted, RESCUE_EMAIL, RESCUE_PASSWORD)).response.status).toBe(401)
    expect((await submitPassword(restarted, RESCUE_EMAIL, 'meadow-lantern-orbit-88')).response.status).toBe(
      200,
    )
    expect(await auditEntries(restarted, 'system.recovery')).toHaveLength(1)

    const rotated = await withRecovery(base.store.inner, 'harbor-violet-engine-27', RESCUE_EMAIL, {
      startMs: first.clock.now() + 2000,
    })
    expect((await submitPassword(rotated, RESCUE_EMAIL, 'harbor-violet-engine-27')).response.status).toBe(200)
    expect((await submitPassword(rotated, RESCUE_EMAIL, 'meadow-lantern-orbit-88')).response.status).toBe(401)
    expect(await auditEntries(rotated, 'system.recovery')).toHaveLength(2)
    expect((await rotated.deps.repositories.environment.read())?.value.recoveryApplied).toHaveLength(2)
  })

  it('needs both the address and the hash', async () => {
    const base = await createAuthTestApplication()
    const target = await seedOperator(base, { email: RESCUE_EMAIL, role: 'viewer' })
    const onlyEmail = await createAuthTestApplication({
      seed: nextSeed(),
      store: base.store.inner,
      environment: { AYUMI_RECOVERY_OWNER_EMAIL: RESCUE_EMAIL },
    })
    const onlyHash = await createAuthTestApplication({
      seed: nextSeed(),
      store: base.store.inner,
      secrets: { recoveryPasswordHash: fakePasswordHash(RESCUE_PASSWORD) },
    })
    for (const test of [onlyEmail, onlyHash]) {
      expect((await submitPassword(test, RESCUE_EMAIL, RESCUE_PASSWORD)).response.status).toBe(401)
      expect((await submitPassword(test, RESCUE_EMAIL, target.password)).response.status).toBe(200)
    }
    expect((await base.deps.repositories.operators.get(target.operator.id))?.operator.role).toBe('viewer')
    expect(await auditEntries(base, 'system.recovery')).toEqual([])
  })

  it('applies the first owner and the recovery together on an empty store', async () => {
    const base = await createAuthTestApplication()
    const test = await createAuthTestApplication({
      seed: nextSeed(),
      store: base.store.inner,
      environment: { AYUMI_BOOTSTRAP_ADMIN_EMAIL: FIRST_EMAIL, AYUMI_RECOVERY_OWNER_EMAIL: FIRST_EMAIL },
      secrets: {
        bootstrapPasswordHash: fakePasswordHash(FIRST_PASSWORD),
        recoveryPasswordHash: fakePasswordHash(RESCUE_PASSWORD),
      },
    })
    expect((await submitPassword(test, FIRST_EMAIL, RESCUE_PASSWORD)).response.status).toBe(200)
    expect((await submitPassword(test, FIRST_EMAIL, FIRST_PASSWORD)).response.status).toBe(401)
    expect(await test.deps.repositories.operators.list()).toHaveLength(1)
  })

  it('records a failure and applies the recovery on the next request when the write fails', async () => {
    const base = await createAuthTestApplication()
    const target = await seedOperator(base, { email: RESCUE_EMAIL, role: 'viewer' })
    const test = await withRecovery(base.store.inner)
    test.store.failNext('put', { times: 1, when: (call) => call.pk === 'OPERATOR' })
    expect((await submitPassword(test, RESCUE_EMAIL, RESCUE_PASSWORD)).response.status).toBe(503)
    expect((await test.deps.repositories.operators.get(target.operator.id))?.operator.role).toBe('viewer')
    expect((await submitPassword(test, RESCUE_EMAIL, RESCUE_PASSWORD)).response.status).toBe(200)
    const entries = await auditEntries(test, 'system.recovery')
    expect(entries.map((entry) => entry.outcome).sort()).toEqual(['failure', 'success', 'success'])
  })
})
