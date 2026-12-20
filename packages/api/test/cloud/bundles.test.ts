import { execFileSync, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { statSync } from 'node:fs'
import { createServer } from 'node:http2'
import type { Http2Server } from 'node:http2'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { totpCode, totpStep } from '@ayumi-cx/core'
import { hashPassword } from '@ayumi-cx/core/node'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { campaignInput } from '../support/campaigns.js'
import {
  TEST_CLIENT_KEYS,
  TEST_PUBLIC_URL,
  TEST_SECRET_VALUES,
  TEST_WEB_ORIGIN,
  createTestEnvironment,
} from '../support/config.js'

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const serverBundle = join(packageRoot, 'dist', 'server', 'index.mjs')
const lambdaBundle = join(packageRoot, 'dist', 'lambda', 'index.mjs')
const children: ChildProcess[] = []
const fakeServers: Http2Server[] = []

function bundleEnvironment(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    ...createTestEnvironment({ PORT: '0', AYUMI_LOG_LEVEL: 'info', ...overrides }),
  }
}

function startChild(environment: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(process.execPath, ['--no-warnings', serverBundle], {
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  return child
}

function waitForPort(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    if (child.stdout === null) {
      reject(new Error('no output'))
      return
    }
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      const entry = JSON.parse(line) as { event?: string; port?: number }
      if (entry.event === 'listening' && typeof entry.port === 'number') resolve(entry.port)
    })
    child.once('exit', () => {
      reject(new Error('the server exited before it listened'))
    })
  })
}

function exitOf(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => {
    if (child.exitCode !== null) resolve(child.exitCode)
    else child.once('exit', (code) => resolve(code))
  })
}

interface Browser {
  cookies: Map<string, string>
  csrf: string | null
}

function sendJson(
  base: string,
  browser: Browser,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = {}
  if (browser.cookies.size > 0) {
    headers.cookie = [...browser.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }
  if (method !== 'GET') {
    headers['content-type'] = 'application/json'
    headers.origin = TEST_PUBLIC_URL
    if (browser.csrf !== null) headers['x-ayumi-csrf'] = browser.csrf
  }
  return fetch(`${base}${path}`, {
    method,
    headers,
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  })
}

function keepCookies(browser: Browser, response: Response): void {
  for (const line of response.headers.getSetCookie()) {
    const [pair = ''] = line.split(';')
    const at = pair.indexOf('=')
    if (at > 0) browser.cookies.set(pair.slice(0, at), pair.slice(at + 1))
  }
}

async function expectJson<T>(response: Response, status: number): Promise<T> {
  const text = await response.text()
  expect([response.status, response.status === status ? '' : text]).toEqual([status, ''])
  return JSON.parse(text) as T
}

function sendFromClient(base: string, path: string, fields: Record<string, unknown>): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain;charset=UTF-8', origin: TEST_WEB_ORIGIN },
    body: JSON.stringify({ clientKey: TEST_CLIENT_KEYS.web, platform: 'web', ...fields }),
  })
}

// A refused connection is UNAVAILABLE, which the SDK and the driver both retry for minutes at
// start-up. NOT_FOUND is retried by neither, so the start-up gives up within seconds.
function startUnusableFirestore(): Promise<string> {
  const server = createServer()
  fakeServers.push(server)
  server.on('stream', (stream) => {
    stream.on('error', () => undefined)
    stream.resume()
    stream.respond(
      {
        ':status': 200,
        'content-type': 'application/grpc',
        'grpc-status': '5',
        'grpc-message': 'database not found',
      },
      { endStream: true },
    )
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`127.0.0.1:${String((server.address() as AddressInfo).port)}`)
    })
  })
}

async function collect(stream: NodeJS.ReadableStream | null): Promise<string> {
  if (stream === null) return ''
  let text = ''
  for await (const chunk of stream) text += String(chunk)
  return text
}

beforeAll(() => {
  execFileSync(process.execPath, [join(packageRoot, 'scripts', 'build.mjs')], {
    cwd: packageRoot,
    stdio: 'pipe',
  })
}, 120_000)

afterAll(() => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
  for (const server of fakeServers) server.close()
})

describe('bundles', () => {
  it('writes the two single-file bundles', () => {
    expect(statSync(serverBundle).size).toBeGreaterThan(10_000)
    expect(statSync(lambdaBundle).size).toBeGreaterThan(10_000)
  })

  it('starts the server bundle on port 0, answers a request and stops on SIGTERM', async () => {
    const child = startChild(bundleEnvironment())
    const port = await waitForPort(child)
    const response = await fetch(`http://127.0.0.1:${String(port)}/v1/meta`)
    expect([200, 404]).toContain(response.status)
    expect(response.headers.get('x-request-id')).toMatch(/^req_/)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-type')).toContain('application/json')
    child.kill('SIGTERM')
    expect(await exitOf(child)).toBe(0)
  }, 30_000)

  it('serves a whole journey over real HTTP from the server bundle: first owner, second factor, publish, decide, record, verify', async () => {
    const email = 'first.owner@example.com'
    const password = 'lantern-harbor-violet-58'
    const child = startChild(
      bundleEnvironment({
        AYUMI_BOOTSTRAP_ADMIN_EMAIL: email,
        AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH: await hashPassword(password),
        AYUMI_PUBLISH_APPROVAL: 'off',
        SECRETS_REVISION: 'token1.identity1',
        AZURE_CLIENT_ID: '00000000-0000-4000-8000-000000000000',
      }),
    )
    const output: string[] = []
    const stderr = collect(child.stderr)
    child.stdout?.on('data', (chunk: Buffer) => output.push(chunk.toString('utf8')))
    const port = await waitForPort(child)
    const base = `http://127.0.0.1:${String(port)}`
    const browser: Browser = { cookies: new Map(), csrf: null }

    expect((await fetch(`${base}/v1/health`)).status).toBe(200)
    const meta = await fetch(`${base}/v1/admin/meta`)
    expect(meta.status).toBe(200)
    expect(meta.headers.has('strict-transport-security')).toBe(false)

    const wrong = await sendJson(base, browser, 'POST', '/v1/admin/auth/login', {
      email,
      password: `${password}x`,
    })
    expect(wrong.status).toBe(401)
    const login = await sendJson(base, browser, 'POST', '/v1/admin/auth/login', { email, password })
    expect((await expectJson<{ state: string }>(login, 200)).state).toBe('pending_enrollment')
    keepCookies(browser, login)
    expect([...browser.cookies.keys()]).toContain('ayumi_session')
    for (const line of login.headers.getSetCookie()) {
      expect(line).toContain('HttpOnly')
      expect(line).toContain('SameSite=Strict')
      expect(line).not.toContain('Secure')
    }

    const pending = await expectJson<{ state: string; csrfToken: string }>(
      await sendJson(base, browser, 'GET', '/v1/admin/auth/session'),
      200,
    )
    browser.csrf = pending.csrfToken
    expect((await sendJson(base, browser, 'GET', '/v1/admin/campaigns')).status).toBe(403)

    const enrolled = await expectJson<{ secret: string }>(
      await sendJson(base, browser, 'POST', '/v1/admin/auth/mfa/enroll'),
      200,
    )
    const confirm = await sendJson(base, browser, 'POST', '/v1/admin/auth/mfa/confirm', {
      code: await totpCode(enrolled.secret, totpStep(Date.now())),
    })
    const confirmed = await expectJson<{ state: string; recoveryCodes: string[] }>(confirm, 200)
    expect([confirmed.state, confirmed.recoveryCodes.length]).toEqual(['full', 10])
    keepCookies(browser, confirm)
    const full = await expectJson<{ state: string; csrfToken: string; operator: { role: string } }>(
      await sendJson(base, browser, 'GET', '/v1/admin/auth/session'),
      200,
    )
    expect([full.state, full.operator.role, full.csrfToken]).toEqual(['full', 'owner', pending.csrfToken])

    const withoutCsrf = await sendJson(
      base,
      { ...browser, csrf: null },
      'POST',
      '/v1/admin/campaigns',
      campaignInput(),
    )
    expect(withoutCsrf.status).toBe(403)
    const created = await expectJson<{ campaign: { id: string; version: number } }>(
      await sendJson(base, browser, 'POST', '/v1/admin/campaigns', campaignInput({ name: 'Over real HTTP' })),
      201,
    )
    const published = await expectJson<{ campaign: { status: string } }>(
      await sendJson(base, browser, 'POST', `/v1/admin/campaigns/${created.campaign.id}/publish`, {
        version: created.campaign.version,
      }),
      200,
    )
    expect(published.campaign.status).toBe('published')

    const visitorId = 'aaaaaaaa-0000-4000-8000-0000000000f1'
    const sessionId = 'cccccccc-0000-4000-8000-0000000000f1'
    const now = (): string => new Date().toISOString()
    const decide = await sendFromClient(base, '/v1/decide', {
      visitorId,
      sessionId,
      clientVersion: '1.0.0',
      clientTime: now(),
      location: { kind: 'page', page: { url: `${TEST_WEB_ORIGIN}/` } },
      events: [
        { id: 'eeeeeeee-0000-4000-8000-0000000000f1', type: 'session_start', timestamp: now(), sessionId },
      ],
    })
    expect(decide.headers.get('access-control-allow-origin')).toBe(TEST_WEB_ORIGIN)
    const decided = await expectJson<{ accepted: number; messages: { campaignId: string; token: string }[] }>(
      decide,
      200,
    )
    expect(decided.accepted).toBe(1)
    expect(decided.messages.map((message) => message.campaignId)).toEqual([created.campaign.id])
    const recorded = await expectJson<{ accepted: number; rejected: unknown[] }>(
      await sendFromClient(base, '/v1/events', {
        visitorId,
        clientVersion: '1.0.0',
        clientTime: now(),
        events: [
          {
            id: 'eeeeeeee-0000-4000-8000-0000000000f2',
            type: 'campaign_impression',
            timestamp: now(),
            sessionId,
            token: decided.messages[0]?.token,
          },
          {
            id: 'eeeeeeee-0000-4000-8000-0000000000f3',
            type: 'campaign_impression',
            timestamp: now(),
            sessionId,
            token: 'forged-token',
          },
        ],
      }),
      200,
    )
    expect([recorded.accepted, recorded.rejected.length]).toEqual([1, 1])
    const foreign = await fetch(`${base}/v1/events`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://attacker.example.org' },
      body: JSON.stringify({ clientKey: TEST_CLIENT_KEYS.web, platform: 'web', visitorId, events: [] }),
    })
    expect(foreign.status).toBe(403)

    const report = await sendJson(
      base,
      browser,
      'GET',
      `/v1/admin/analytics/campaigns/${created.campaign.id}`,
    )
    expect(report.status).toBe(200)
    expect(await report.text()).toContain('"impressions":1')
    const verified = await expectJson<{ valid: boolean; checked: number }>(
      await sendJson(base, browser, 'GET', '/v1/admin/audit-logs/verify'),
      200,
    )
    expect(verified.valid).toBe(true)
    expect(verified.checked).toBeGreaterThanOrEqual(4)
    expect((await sendJson(base, browser, 'POST', '/v1/admin/auth/logout')).status).toBeLessThan(300)
    expect((await sendJson(base, browser, 'GET', '/v1/admin/auth/session')).status).toBe(401)

    child.kill('SIGTERM')
    expect(await exitOf(child)).toBe(0)
    expect(await stderr).toBe('')
    const lines = output
      .join('')
      .split('\n')
      .filter((line) => line !== '')
    expect(lines.length).toBeGreaterThan(15)
    const records = lines.map((line) => JSON.parse(line) as Record<string, unknown>)
    const checkpoints = records.filter((record) => record.event === 'audit_checkpoint')
    expect(checkpoints.map((record) => record.auditSeq)).toEqual(
      Array.from({ length: verified.checked + 1 }, (_, index) => index + 1),
    )
    const text = lines.join('\n')
    for (const secret of [
      password,
      enrolled.secret,
      browser.cookies.get('ayumi_session') ?? 'missing',
      visitorId,
      TEST_SECRET_VALUES.master,
      TEST_SECRET_VALUES.token,
      TEST_SECRET_VALUES.identity,
      decided.messages[0]?.token ?? 'missing',
      '127.0.0.1',
      email,
    ]) {
      expect(text).not.toContain(secret)
    }
  }, 60_000)

  it('writes one JSON line and throws without a cause when the Lambda bundle cannot start', async () => {
    const script = [
      "import { pathToFileURL } from 'node:url'",
      'try {',
      '  await import(pathToFileURL(process.argv[1]).href)',
      "  console.error('no failure')",
      '} catch (error) {',
      '  console.error(JSON.stringify({ message: error.message, cause: error.cause === undefined ? null : String(error.cause) }))',
      '}',
    ].join('\n')
    const child = spawn(
      process.execPath,
      ['--no-warnings', '--input-type=module', '--eval', script, lambdaBundle],
      {
        env: bundleEnvironment({ AYUMI_MASTER_SECRET: 'too-short', AYUMI_EDGE: 'sometimes' }),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    children.push(child)
    const [stdout, stderr, code] = await Promise.all([
      collect(child.stdout),
      collect(child.stderr),
      exitOf(child),
    ])
    expect(code).toBe(0)
    const lines = stdout.split('\n').filter((line) => line !== '')
    expect(lines.length).toBeGreaterThanOrEqual(1)
    const records = lines.map(
      (line) => JSON.parse(line) as { event?: string; level?: string; detail?: string },
    )
    const failure = records.find((record) => record.event === 'startup_failed')
    expect(failure?.level).toBe('error')
    expect(failure?.detail).toContain('AYUMI_EDGE')
    expect(stdout).not.toContain('too-short')
    expect(JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}')).toEqual({
      message: 'the Ayumi API did not start',
      cause: null,
    })
  }, 30_000)

  it.each([
    [
      'firestore',
      async (): Promise<Record<string, string>> => ({
        AYUMI_STORAGE: 'firestore',
        AYUMI_FIRESTORE_DATABASE: 'ayumi-test',
        FIRESTORE_EMULATOR_HOST: await startUnusableFirestore(),
      }),
    ],
    [
      'cosmosdb',
      (): Promise<Record<string, string>> =>
        Promise.resolve({
          AYUMI_STORAGE: 'cosmosdb',
          AYUMI_COSMOS_ENDPOINT: 'https://127.0.0.1:9/',
          AYUMI_COSMOS_DATABASE: 'ayumi',
          AYUMI_COSMOS_CONTAINER: 'ayumi',
        }),
    ],
  ])(
    'loads the %s SDK inside the server bundle while the database cannot be used',
    async (_name, storage) => {
      const child = startChild(bundleEnvironment(await storage()))
      const stderr = collect(child.stderr)
      const listened = await waitForPort(child).then(
        () => true,
        () => false,
      )
      if (listened) child.kill('SIGTERM')
      const code = await exitOf(child)
      const text = await stderr
      expect(text).not.toContain('ReferenceError')
      expect(text).not.toContain('ERR_MODULE_NOT_FOUND')
      if (listened) expect(code).toBe(0)
      else {
        expect(code).toBe(1)
        expect(text).toContain('- TransientStoreError: the start-up failed before the server was ready')
      }
    },
    60_000,
  )

  it('fails the server bundle with a clear list when the configuration is incomplete', async () => {
    const child = startChild(bundleEnvironment({ AYUMI_STORAGE: undefined, AYUMI_EDGE: 'sometimes' }))
    const [stderr, code] = await Promise.all([collect(child.stderr), exitOf(child)])
    expect(code).toBe(1)
    expect(stderr).toContain('The Ayumi API did not start.')
    expect(stderr).toContain('- AYUMI_STORAGE:')
    expect(stderr).toContain('- AYUMI_EDGE:')
  }, 30_000)

  it('imports the Lambda bundle and invokes its handler once', async () => {
    const saved = { ...process.env }
    Object.assign(process.env, createTestEnvironment({ AYUMI_LOG_LEVEL: 'error' }))
    try {
      const module = (await import(pathToFileURL(lambdaBundle).href)) as {
        handler: (
          event: unknown,
        ) => Promise<{ statusCode: number; headers: Record<string, string>; body: string }>
      }
      const result = await module.handler({
        version: '2.0',
        rawPath: '/v1/meta',
        rawQueryString: '',
        headers: { accept: 'application/json' },
        requestContext: { http: { method: 'GET', sourceIp: '198.51.100.7' } },
        isBase64Encoded: false,
      })
      expect([200, 404]).toContain(result.statusCode)
      expect(result.headers['x-request-id']).toMatch(/^req_/)
      expect(() => JSON.parse(result.body) as unknown).not.toThrow()
    } finally {
      for (const name of Object.keys(process.env))
        if (!(name in saved)) Reflect.deleteProperty(process.env, name)
      Object.assign(process.env, saved)
    }
  }, 30_000)
})
