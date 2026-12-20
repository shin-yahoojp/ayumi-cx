import { describe, expect, it } from 'vitest'
import { buildApplication, compose, createEnvironmentGate, gateModules } from '../../src/compose.js'
import { createMemoryStore } from '../../src/drivers/memory.js'
import type { ApiModule } from '../../src/kernel/http/routes.js'
import { TransientStoreError } from '../../src/kernel/ports/document-store.js'
import { bindAuthenticators, createModuleDeps } from '../../src/modules/deps.js'
import type { ModuleDeps } from '../../src/modules/deps.js'
import { keys } from '../../src/storage/keys.js'
import {
  createFakeAuthenticators,
  createFakeClock,
  createInstrumentedStore,
  createSeededRandom,
  createTestApplication,
  createTestEnvironment,
  testSecret,
} from '../support/index.js'
import { operatorId } from './fixtures.js'

function probeModule(): ApiModule {
  return {
    name: 'probe',
    routes: [
      { method: 'GET', path: '/v1/health', access: { kind: 'public' }, handler: (c) => c.json({ ok: true }) },
      { method: 'GET', path: '/v1/probe', access: { kind: 'public' }, handler: (c) => c.json({ ok: true }) },
    ],
  }
}

describe('module dependencies', () => {
  it('hands every module the repositories, the live set and the audit log over the given store', async () => {
    const test = await createTestApplication()
    const { deps } = test
    expect(deps.keys).toBe(keys)
    expect(deps.store).toBe(test.store)
    expect(Object.keys(deps.repositories).sort()).toEqual([
      'apiKeys',
      'campaigns',
      'credentialTokens',
      'environment',
      'eventNames',
      'events',
      'exports',
      'feed',
      'installation',
      'operators',
      'previewCodes',
      'profiles',
      'push',
      'segments',
      'sessions',
      'statistics',
      'throttles',
      'trustedDevices',
    ])
    expect(Object.isFrozen(deps)).toBe(true)
    expect(Object.isFrozen(deps.repositories)).toBe(true)
    test.store.resetCalls()
    expect((await deps.liveSet.get()).campaigns).toEqual([])
    expect(test.store.counts()).toMatchObject({ query: 2, get: 1 })
    const entry = await deps.auditLog.append({
      actor: { type: 'system', id: 'system', label: 'system' },
      action: 'system.start',
      outcome: 'success',
      requestId: 'req-1',
    })
    expect(entry.seq).toBe(1)
    expect(test.logs.some((line) => line.event === 'audit_checkpoint' && line.auditSeq === 1)).toBe(true)
    expect(deps.contentPolicy.assetOrigins).toContain(new URL(test.config.publicUrl).origin)
    expect(await deps.sanitizerStamp()).toEqual(await deps.sanitizerStamp())
    expect((await deps.sanitizerStamp()).configHash).toMatch(/^[0-9a-f]{64}$/)
    await test.close()
  })

  it('denies every credential until authenticators are bound, then forwards to them', async () => {
    const test = await createTestApplication()
    const parts = {
      config: test.config,
      secrets: test.secrets,
      clock: test.clock,
      random: test.random,
      logger: test.deps.logger,
      store: test.store,
      objectStore: null,
      webManifest: null,
      identityIssuer: null,
    }
    const deps = createModuleDeps(parts)
    expect(await deps.authenticators.session.authenticate('a'.repeat(43), { background: false })).toBeNull()
    expect(await deps.authenticators.apiKey.authenticate('anything')).toBeNull()
    const fakes = createFakeAuthenticators()
    const session = {
      sessionId: 'ses_x',
      operatorId: operatorId(1),
      role: 'owner' as const,
      state: 'full' as const,
      authenticatedAt: null,
    }
    const bound = {
      session: { authenticate: (token: string) => Promise.resolve(token === 'known' ? session : null) },
      apiKey: fakes.apiKey,
    }
    bindAuthenticators(deps, bound)
    expect(await deps.authenticators.session.authenticate('known', { background: false })).toEqual(session)
    expect(await deps.authenticators.session.authenticate('other', { background: false })).toBeNull()
    expect(() => {
      bindAuthenticators({ ...deps }, bound)
    }).toThrow(TypeError)
    const rebuilt = createModuleDeps(parts)
    buildApplication(rebuilt, { modules: [], authenticators: bound })
    expect(await rebuilt.authenticators.session.authenticate('known', { background: false })).toEqual(session)
    await test.close()
  })

  it('keeps one rate limiter per name and refuses the same name with other settings', async () => {
    const test = await createTestApplication()
    const { rateLimiter } = test.deps
    const first = rateLimiter.get('decide', { burst: 2, refillPerSecond: 1 })
    expect(rateLimiter.get('decide', { burst: 2, refillPerSecond: 1 })).toBe(first)
    expect(rateLimiter.get('events', { burst: 2, refillPerSecond: 1 })).not.toBe(first)
    expect(() => rateLimiter.get('decide', { burst: 3, refillPerSecond: 1 })).toThrow(TypeError)
    expect(first.take('k').allowed).toBe(true)
    expect(first.take('k').allowed).toBe(true)
    expect(first.take('k').allowed).toBe(false)
    test.clock.advance(1000)
    expect(rateLimiter.get('decide', { burst: 2, refillPerSecond: 1 }).take('k').allowed).toBe(true)
    await test.close()
  })
})

describe('environment gate', () => {
  it('passes every route through a gate except the health check', async () => {
    let open = false
    const test = await createTestApplication({ modules: gateModules([probeModule()], () => open) })
    expect((await test.request('/v1/health')).status).toBe(200)
    const closed = await test.request('/v1/probe')
    expect(closed.status).toBe(503)
    expect(await closed.json()).toMatchObject({ error: { code: 'unavailable' } })
    open = true
    expect((await test.request('/v1/probe')).status).toBe(200)
    await test.close()
  })

  it('verifies the marker once, keeps the verdict and repeats the check after a database failure', async () => {
    const test = await createTestApplication()
    const gate = createEnvironmentGate(test.deps)
    expect(gate.state()).toBe('unverified')
    test.store.failNext('get', { error: new TransientStoreError() })
    await expect(gate.open()).rejects.toBeInstanceOf(TransientStoreError)
    expect(gate.state()).toBe('unverified')
    expect(await Promise.all([gate.open(), gate.open()])).toEqual([true, true])
    expect(gate.state()).toBe('match')
    test.store.resetCalls()
    expect(await gate.open()).toBe(true)
    expect(test.store.calls).toHaveLength(0)
    await test.close()
  })

  it('closes for good when the marker cannot be understood', async () => {
    const test = await createTestApplication()
    await test.store.inner.put({ ...keys.environmentMarker(), data: { timezone: 7 } })
    const gate = createEnvironmentGate(test.deps)
    expect(await gate.open()).toBe(false)
    expect(gate.state()).toBe('unreadable')
    expect(test.logs.filter((line) => line.event === 'environment_unreadable')).toHaveLength(1)
    await test.close()
  })
})

describe('compose', () => {
  function composeOver(
    store: ReturnType<typeof createInstrumentedStore>,
    overrides: Record<string, string>,
    lines: string[],
  ): ReturnType<typeof compose> {
    return compose({
      variables: createTestEnvironment(overrides),
      clock: createFakeClock(),
      random: createSeededRandom(),
      logSink: { write: (line) => lines.push(line) },
      store,
      modules: () => [probeModule()],
      authenticators: () => createFakeAuthenticators(),
    })
  }

  it('writes the environment marker on first start and serves', async () => {
    const store = createInstrumentedStore(createMemoryStore({ clock: createFakeClock() }))
    const lines: string[] = []
    const composition = await composeOver(store, {}, lines)
    expect(composition.environment()).toBe('match')
    const marker = await store.inner.get(keys.environmentMarker().pk, keys.environmentMarker().sk)
    expect(marker?.data).toMatchObject({ timezone: 'UTC', bootstrapped: false, recoveryApplied: [] })
    expect((await composition.app.request('/v1/probe', undefined, {})).status).toBe(200)
    const deps: ModuleDeps = composition.deps
    expect(deps.store).toBe(store)
    expect(lines.some((line) => line.includes('"started"'))).toBe(true)
    await composition.close()
  })

  it('answers 503 to everything but the health check when the time zone or the keys changed', async () => {
    const store = createInstrumentedStore(createMemoryStore({ clock: createFakeClock() }))
    store.close = () => Promise.resolve()
    const lines: string[] = []
    await (await composeOver(store, {}, lines)).close()
    const moved = await composeOver(store, { AYUMI_TIMEZONE: 'Asia/Tokyo' }, lines)
    expect(moved.environment()).toBe('timezone_mismatch')
    expect((await moved.app.request('/v1/probe', undefined, {})).status).toBe(503)
    expect((await moved.app.request('/v1/health', undefined, {})).status).toBe(200)
    const rekeyed = await composeOver(store, { AYUMI_MASTER_SECRET: testSecret(99) }, lines)
    expect(rekeyed.environment()).toBe('key_mismatch')
    expect((await rekeyed.app.request('/v1/probe', undefined, {})).status).toBe(503)
    expect(lines.filter((line) => line.includes('environment_mismatch'))).toHaveLength(2)
    expect(lines.join('\n')).not.toContain(testSecret(99))
    const same = await composeOver(store, {}, lines)
    expect(same.environment()).toBe('match')
    expect((await same.app.request('/v1/probe', undefined, {})).status).toBe(200)
  })

  it('starts while the database is unreachable and verifies the marker on the first request that gets through', async () => {
    const store = createInstrumentedStore(createMemoryStore({ clock: createFakeClock() }))
    const lines: string[] = []
    store.failNext('get', { error: new TransientStoreError(), times: 2 })
    const composition = await composeOver(store, {}, lines)
    expect(composition.environment()).toBe('unverified')
    expect(lines.some((line) => line.includes('environment_unverified'))).toBe(true)
    expect((await composition.app.request('/v1/health', undefined, {})).status).toBe(200)
    expect((await composition.app.request('/v1/probe', undefined, {})).status).toBe(503)
    expect((await composition.app.request('/v1/probe', undefined, {})).status).toBe(200)
    expect(composition.environment()).toBe('match')
    await composition.close()
  })
})
