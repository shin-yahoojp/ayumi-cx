import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { compose } from '../../src/compose.js'
import { openStore } from '../../src/drivers/index.js'
import { MemoryStore } from '../../src/drivers/memory.js'
import { ConfigError } from '../../src/kernel/config/config.js'
import { ConditionFailedError, TransientStoreError } from '../../src/kernel/ports/document-store.js'
import { createAuthModule, createAuthenticators } from '../../src/modules/auth/index.js'
import { createCampaignsModule } from '../../src/modules/campaigns/index.js'
import { createEmailModule } from '../../src/modules/email/index.js'
import { MODULE_FACTORIES, createModules } from '../../src/modules/index.js'
import { createIngestionModule } from '../../src/modules/ingestion/index.js'
import { createInsightsModule } from '../../src/modules/insights/index.js'
import { createExportModule } from '../../src/modules/export/index.js'
import { createPushModule } from '../../src/modules/push/index.js'
import {
  createFakeClock,
  createInstrumentedStore,
  createSeededRandom,
  createTestApplication,
  createTestConfig,
  createTestEnvironment,
  testSecret,
} from '../support/index.js'

const directory = mkdtempSync(join(tmpdir(), 'ayumi-api-compose-'))

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})

describe('openStore', () => {
  it('opens the memory store with the given clock', async () => {
    const clock = createFakeClock()
    const store = await openStore(createTestConfig(), { clock })
    expect(store).toBeInstanceOf(MemoryStore)
    await store.put({ pk: 'p', sk: 'a', data: {}, expiresAt: Math.floor(clock.now() / 1000) + 1 })
    clock.advance(1_000)
    expect(await store.get('p', 'a')).toBeNull()
    await store.close()
  })

  it('opens the sqlite store at the configured path', async () => {
    const path = join(directory, 'open.sqlite')
    const config = createTestConfig({ AYUMI_STORAGE: 'sqlite', AYUMI_SQLITE_PATH: path })
    const first = await openStore(config)
    await first.put({ pk: 'p', sk: 'a', data: { n: 1 } })
    await first.close()
    const second = await openStore(config, { clock: createFakeClock() })
    expect((await second.get('p', 'a'))?.data).toEqual({ n: 1 })
    await second.close()
  })
})

describe('modules', () => {
  it('lists the module factories in a fixed order and each module registers its routes', async () => {
    const test = await createTestApplication()
    expect(MODULE_FACTORIES).toEqual([
      createIngestionModule,
      createAuthModule,
      createEmailModule,
      createCampaignsModule,
      createInsightsModule,
      createPushModule,
      createExportModule,
    ])
    const modules = createModules(test.deps)
    expect(modules.map((module) => module.name)).toEqual([
      'ingestion',
      'auth',
      'email',
      'campaigns',
      'insights',
      'push',
      'export',
    ])
    for (const module of modules) expect(module.routes.length).toBeGreaterThan(0)
    expect((await test.request('/v1/health')).status).toBe(200)
    expect((await test.request('/v1/admin/meta')).status).toBe(200)
  })

  it('denies every session and API key until the auth module provides its authenticators', async () => {
    const test = await createTestApplication()
    const authenticators = createAuthenticators(test.deps)
    expect(await authenticators.session.authenticate('a'.repeat(43), { background: false })).toBeNull()
    expect(await authenticators.apiKey.authenticate(`ayk_${'0'.repeat(26)}_${'a'.repeat(43)}`)).toBeNull()
  })
})

describe('compose', () => {
  it('builds the application from an environment and logs a start line without secrets', async () => {
    const lines: string[] = []
    const variables = createTestEnvironment({
      AYUMI_EDGE: 'required',
      AYUMI_EDGE_SECRET: testSecret(8),
      AYUMI_CLIENT_ADDRESS_HEADER: 'x-client',
    })
    const composition = await compose({
      variables,
      clock: createFakeClock(),
      random: createSeededRandom(),
      logSink: { write: (line) => lines.push(line) },
    })
    expect(composition.config.env).toBe('test')
    expect((await composition.app.request('/v1/health')).status).toBe(200)
    const guarded = await composition.app.request('/v1/admin/meta')
    expect(((await guarded.json()) as { error: { code: string } }).error.code).toBe('edge_required')
    const open = await composition.app.request('/v1/admin/meta', {
      headers: { 'X-Ayumi-Edge-Auth': testSecret(8) },
    })
    expect(open.status).toBe(200)
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
      event: 'started',
      env: 'test',
      storage: 'memory',
      edge: 'required',
    })
    const text = lines.join('\n')
    for (const name of [
      'AYUMI_MASTER_SECRET',
      'AYUMI_TOKEN_SECRET',
      'AYUMI_IDENTITY_SECRET',
      'AYUMI_EDGE_SECRET',
      'AYUMI_CLIENT_KEY_WEB',
    ]) {
      expect(text).not.toContain(variables[name])
    }
    await composition.close()
    await expect(composition.deps.store.get('p', 'a')).rejects.toThrow()
  })

  it('honours the configured log level', async () => {
    const lines: string[] = []
    const composition = await compose({
      variables: createTestEnvironment({ AYUMI_LOG_LEVEL: 'error' }),
      logSink: { write: (line) => lines.push(line) },
    })
    await composition.app.request('/v1/health')
    expect(lines).toEqual([])
    await composition.close()
  })

  it.each([
    ['an invalid variable', { AYUMI_ENV_KIND: 'prod' }, 'AYUMI_ENV_KIND'],
    ['an unknown variable', { AYUMI_FEATURE_X: '1' }, 'AYUMI_FEATURE_X'],
    ['a weak secret', { AYUMI_TOKEN_SECRET: testSecret(2, 31) }, 'AYUMI_TOKEN_SECRET'],
    ['a missing identity secret', { AYUMI_IDENTITY_SECRET: undefined }, 'AYUMI_IDENTITY_SECRET'],
    [
      'an edge without its secret',
      { AYUMI_EDGE: 'required', AYUMI_CLIENT_ADDRESS_HEADER: 'x-client' },
      'AYUMI_EDGE_SECRET',
    ],
    [
      'memory storage outside a local environment',
      { AYUMI_CLOUD: 'aws', AYUMI_PUBLIC_URL: 'https://ayumi.example.com', AYUMI_ALLOWED_ORIGINS: '' },
      'AYUMI_STORAGE',
    ],
    [
      'a manifest that cannot be read',
      { AYUMI_WEB_MANIFEST: join(directory, 'absent.json') },
      'AYUMI_WEB_MANIFEST',
    ],
  ])('refuses to start with %s', async (_label, overrides, variable) => {
    const lines: string[] = []
    const error: unknown = await compose({
      variables: createTestEnvironment(overrides),
      logSink: { write: (line) => lines.push(line) },
    }).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(ConfigError)
    expect((error as ConfigError).violations.map((violation) => violation.variable)).toContain(variable)
    expect(lines).toEqual([])
  })

  it('uses a store that is handed in', async () => {
    const store = createInstrumentedStore(new MemoryStore({ clock: createFakeClock() }))
    const composition = await compose({
      variables: createTestEnvironment(),
      store,
      logSink: { write: () => undefined },
    })
    expect(composition.deps.store).toBe(store)
    await composition.close()
  })
})

describe('test support', () => {
  it('builds a complete application with deterministic time and randomness', async () => {
    const one = await createTestApplication()
    const two = await createTestApplication()
    expect(one.clock.now()).toBe(Date.UTC(2026, 11, 1))
    expect((await one.signIn()).token).toBe((await two.signIn()).token)
    expect((await createTestApplication({ seed: 5 })).addApiKey().secret).not.toBe(one.addApiKey().secret)
    expect(one.config.localRelaxations).toBe(true)
    expect(Object.keys(one.config.clientKeys)).toEqual(['web', 'ios', 'android'])
  })

  it('counts store operations per kind', async () => {
    const { store } = await createTestApplication()
    await store.put({ pk: 'p', sk: 'a', data: { n: 1 } })
    await store.get('p', 'a')
    await store.get('p', 'missing')
    await store.query('p')
    await store.increment('p', 'c', { n: 1 })
    await store.batchPut([
      { pk: 'p', sk: 'b', data: {} },
      { pk: 'p', sk: 'd', data: {} },
    ])
    await store.batchDelete([{ pk: 'p', sk: 'b' }])
    await store.delete('p', 'a')
    expect(store.counts()).toEqual({
      get: 2,
      put: 1,
      delete: 1,
      query: 1,
      increment: 1,
      batchPut: 1,
      batchDelete: 1,
    })
    expect([store.reads(), store.writes(), store.count('get')]).toEqual([3, 5, 2])
    expect(store.calls[0]).toEqual({ operation: 'put', pk: 'p', sk: 'a', items: 1, failed: false })
    expect(store.calls[5]).toEqual({ operation: 'batchPut', pk: null, sk: null, items: 2, failed: false })
    store.resetCalls()
    expect(store.reads() + store.writes()).toBe(0)
  })

  it('injects failures before or after an operation, a number of times, after skipping some', async () => {
    const { store } = await createTestApplication()
    store.failNext('put')
    await expect(store.put({ pk: 'p', sk: 'a', data: {} })).rejects.toBeInstanceOf(TransientStoreError)
    expect(await store.get('p', 'a')).toBeNull()
    await store.put({ pk: 'p', sk: 'a', data: {} })

    store.failNext('put', { timing: 'after' })
    await expect(store.put({ pk: 'p', sk: 'lost-answer', data: {} })).rejects.toBeInstanceOf(
      TransientStoreError,
    )
    expect(await store.get('p', 'lost-answer')).not.toBeNull()

    store.failNext('get', { skip: 1, times: 2, error: new ConditionFailedError() })
    await store.get('p', 'a')
    await expect(store.get('p', 'a')).rejects.toBeInstanceOf(ConditionFailedError)
    await expect(store.get('p', 'a')).rejects.toBeInstanceOf(ConditionFailedError)
    await store.get('p', 'a')

    store.failNext('any', { when: (call) => call.sk === 'target' })
    await store.put({ pk: 'p', sk: 'other', data: {} })
    await expect(store.increment('p', 'target', { n: 1 })).rejects.toBeInstanceOf(TransientStoreError)

    store.failNext('query', { times: 5 })
    store.clearFailures()
    await expect(store.query('p')).resolves.toMatchObject({ cursor: null })
    expect(store.calls.filter((call) => call.failed)).toHaveLength(5)
  })

  it('records a real failure of the wrapped store as a failed call', async () => {
    const { store } = await createTestApplication()
    await store.put({ pk: 'p', sk: 'a', data: {} })
    await expect(store.put({ pk: 'p', sk: 'a', data: {} }, { ifAbsent: true })).rejects.toBeInstanceOf(
      ConditionFailedError,
    )
    expect(store.calls.map((call) => call.failed)).toEqual([false, true])
  })
})
