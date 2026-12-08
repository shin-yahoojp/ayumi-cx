import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { compose } from '../../src/compose.js'
import { MemoryStore } from '../../src/drivers/memory.js'
import { describeStartupFailure } from '../../src/entry/startup.js'
import { parseConfig } from '../../src/kernel/config/index.js'
import {
  createFakeClock,
  createInstrumentedStore,
  createSeededRandom,
  createTestEnvironment,
  testPasswordHash,
  testSecret,
} from '../support/index.js'

const directory = mkdtempSync(join(tmpdir(), 'ayumi-api-startup-'))

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})

const OWNER_EMAIL = 'first.owner@example.com'

function bootstrapEnvironment(overrides: Record<string, string | undefined> = {}): Record<string, string> {
  return createTestEnvironment({
    AYUMI_BOOTSTRAP_ADMIN_EMAIL: OWNER_EMAIL,
    AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH: testPasswordHash(),
    ...overrides,
  }) as Record<string, string>
}

function quietSink(lines: string[] = []): { write(line: string): void } {
  return { write: (line) => lines.push(line) }
}

function events(lines: readonly string[]): string[] {
  return lines.map((line) => (JSON.parse(line) as { event: string }).event)
}

describe('variables the deployment passes that are not settings of Ayumi', () => {
  const foreign = {
    SECRETS_REVISION:
      'admin_password1.edge1.identity1.recovery_password1.token1.token_parameter4.identity_parameter2',
    AZURE_CLIENT_ID: '6f1c2f0e-3c55-4d0f-9a35-0c1d2e3f4a5b',
    PORT: '8080',
    AWS_REGION: 'eu-west-1',
    K_SERVICE: 'ayumi-api',
  }

  it('SEC-58: start-up accepts SECRETS_REVISION, AZURE_CLIENT_ID and PORT next to the AYUMI_ variables', async () => {
    const parsed = parseConfig(createTestEnvironment(foreign))
    expect(parsed.ok && parsed.config.port).toBe(8080)
    const composition = await compose({ variables: createTestEnvironment(foreign), logSink: quietSink() })
    expect((await composition.app.request('/v1/health')).status).toBe(200)
    await composition.close()
  })

  it('SEC-58: an AYUMI_ variable that is not a setting still stops the start', async () => {
    const error: unknown = await compose({
      variables: createTestEnvironment({ ...foreign, AYUMI_CLIENT_ID: 'x' }),
      logSink: quietSink(),
    }).catch((thrown: unknown) => thrown)
    expect(describeStartupFailure(error)).toContain('- AYUMI_CLIENT_ID: is not a setting of Ayumi (unknown)')
  })

  it('keeps the values of those variables out of the start line', async () => {
    const lines: string[] = []
    const composition = await compose({
      variables: createTestEnvironment(foreign),
      logSink: quietSink(lines),
    })
    await composition.close()
    const text = lines.join('\n')
    expect(text).not.toContain(foreign.AZURE_CLIENT_ID)
    expect(text).not.toContain('token_parameter4')
  })
})

describe('the first owner at start-up (SEC-08)', () => {
  it('SEC-08: the owner exists and is audited when compose resolves, before any request', async () => {
    const store = createInstrumentedStore(new MemoryStore({ clock: createFakeClock() }))
    const composition = await compose({ variables: bootstrapEnvironment(), store, logSink: quietSink() })
    const owner = await composition.deps.repositories.operators.findByEmail(OWNER_EMAIL)
    expect(owner?.operator).toMatchObject({ role: 'owner', status: 'active', email: OWNER_EMAIL })
    expect((await composition.deps.repositories.environment.read())?.value.bootstrapped).toBe(true)
    const audit = await composition.deps.auditLog.list({ action: 'system.bootstrap' }, { limit: 10 })
    expect(audit.items.map((entry) => entry.outcome)).toEqual(['success'])
    await composition.close()
  })

  it('SEC-08: a second instance over the same store creates no second owner', async () => {
    const store = createInstrumentedStore(new MemoryStore({ clock: createFakeClock() }))
    const first = await compose({
      variables: bootstrapEnvironment(),
      store,
      random: createSeededRandom(1),
      logSink: quietSink(),
    })
    const second = await compose({
      variables: bootstrapEnvironment({ AYUMI_BOOTSTRAP_ADMIN_EMAIL: 'other.owner@example.com' }),
      store,
      random: createSeededRandom(2),
      logSink: quietSink(),
    })
    expect((await second.deps.repositories.operators.list()).map((entry) => entry.operator.email)).toEqual([
      OWNER_EMAIL,
    ])
    const audit = await second.deps.auditLog.list({ action: 'system.bootstrap' }, { limit: 10 })
    expect(audit.items).toHaveLength(1)
    await first.close()
    await second.close()
  })

  it('SEC-08: a database that fails while the owner is written does not stop the start, and the first sign-in applies it', async () => {
    const store = createInstrumentedStore(new MemoryStore({ clock: createFakeClock() }))
    const lines: string[] = []
    store.failNext('put', { times: 50, when: (call) => call.pk?.startsWith('OPERATOR') === true })
    const composition = await compose({
      variables: bootstrapEnvironment(),
      store,
      logSink: quietSink(lines),
    })
    expect(events(lines)).toContain('owners_deferred')
    expect(composition.environment()).toBe('match')
    expect(await composition.deps.repositories.operators.findByEmail(OWNER_EMAIL)).toBeNull()
    expect((await composition.deps.repositories.environment.read())?.value.bootstrapped).toBe(false)
    store.clearFailures()
    const response = await composition.app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: composition.config.publicUrl },
        body: JSON.stringify({ email: OWNER_EMAIL, password: 'not-the-password-123' }),
      },
      { socketAddress: '203.0.113.77' },
    )
    expect(response.status).toBe(401)
    expect((await composition.deps.repositories.operators.findByEmail(OWNER_EMAIL))?.operator.role).toBe(
      'owner',
    )
    await composition.close()
  })

  it('SEC-08: with an unreachable database the instance starts closed, and heals on the first request', async () => {
    const store = createInstrumentedStore(new MemoryStore({ clock: createFakeClock() }))
    const lines: string[] = []
    store.failNext('any', { times: 1000 })
    const composition = await compose({ variables: bootstrapEnvironment(), store, logSink: quietSink(lines) })
    expect(events(lines)).toContain('environment_unverified')
    expect(composition.environment()).toBe('unverified')
    expect((await composition.app.request('/v1/health')).status).toBe(200)
    expect((await composition.app.request('/v1/admin/meta')).status).toBe(503)
    expect(store.writes()).toBe(0)
    store.clearFailures()
    expect((await composition.app.request('/v1/admin/meta')).status).toBe(200)
    expect(composition.environment()).toBe('match')
    await composition.close()
  })

  it('SEC-57: an environment whose master secret changed applies no owner and serves nothing but health', async () => {
    const store = createInstrumentedStore(new MemoryStore({ clock: createFakeClock() }))
    const first = await compose({ variables: createTestEnvironment(), store, logSink: quietSink() })
    await first.app.request('/v1/admin/meta')
    const lines: string[] = []
    const second = await compose({
      variables: bootstrapEnvironment({ AYUMI_MASTER_SECRET: testSecret(9) }),
      store,
      logSink: quietSink(lines),
    })
    expect(second.environment()).toBe('key_mismatch')
    expect(await first.deps.repositories.operators.list()).toEqual([])
    expect(events(lines)).toContain('environment_mismatch')
    expect((await second.app.request('/v1/admin/meta')).status).toBe(503)
    expect((await second.app.request('/v1/health')).status).toBe(200)
    await first.close()
    await second.close()
  })
})

describe('the release manifest of the web client at start-up', () => {
  it('says that the manifest is missing from the static directory, not that it is malformed', async () => {
    const staticDir = mkdtempSync(join(directory, 'static-'))
    const error: unknown = await compose({
      variables: createTestEnvironment({ AYUMI_STATIC_DIR: staticDir }),
      logSink: quietSink(),
    }).catch((thrown: unknown) => thrown)
    const text = describeStartupFailure(error)
    expect(text).toContain(
      '- AYUMI_STATIC_DIR: names a directory without ayumi-manifest.json, the release manifest of the web client (missing)',
    )
    expect(text).not.toContain('malformed')
    expect(text).not.toContain(staticDir)
  })

  it('says that a named manifest does not exist', async () => {
    const error: unknown = await compose({
      variables: createTestEnvironment({ AYUMI_WEB_MANIFEST: join(directory, 'absent.json') }),
      logSink: quietSink(),
    }).catch((thrown: unknown) => thrown)
    expect(describeStartupFailure(error)).toContain(
      '- AYUMI_WEB_MANIFEST: names a file that does not exist (missing)',
    )
  })
})

describe('the health route for platform probes', () => {
  const edgeSecret = testSecret(7)
  const edgeEnvironment = {
    AYUMI_EDGE: 'required',
    AYUMI_EDGE_SECRET: edgeSecret,
    AYUMI_CLIENT_ADDRESS_HEADER: 'x-edge-client',
  }

  it('SEC-40: GET /v1/health answers a probe that carries no edge header, and nothing else does', async () => {
    const composition = await compose({
      variables: createTestEnvironment(edgeEnvironment),
      logSink: quietSink(),
    })
    const health = await composition.app.request('/v1/health')
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ status: 'ok', version: expect.any(String) as string })
    for (const [method, path] of [
      ['POST', '/v1/health'],
      ['GET', '/v1/health/'],
      ['GET', '/v1/%68ealth'],
      ['GET', '/v1/admin/meta'],
      ['POST', '/v1/events'],
      ['GET', '/v1/nothing-here'],
    ] as const) {
      const response = await composition.app.request(path, { method })
      expect([method, path, response.status]).toEqual([method, path, 403])
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('edge_required')
    }
    const viaEdge = await composition.app.request('/v1/admin/meta', {
      headers: { 'x-ayumi-edge-auth': edgeSecret },
    })
    expect(viaEdge.status).toBe(200)
    await composition.close()
  })

  it('SEC-40: the health answer touches no storage and does not depend on the environment gate', async () => {
    const store = createInstrumentedStore(new MemoryStore({ clock: createFakeClock() }))
    const composition = await compose({
      variables: createTestEnvironment(edgeEnvironment),
      store,
      logSink: quietSink(),
    })
    store.resetCalls()
    store.failNext('any', { times: 100 })
    expect((await composition.app.request('/v1/health')).status).toBe(200)
    expect(store.calls).toHaveLength(0)
    await composition.close()
  })
})
