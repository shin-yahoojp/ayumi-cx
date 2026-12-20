import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { hashPassword } from '@ayumi-cx/core/node'

const SERVER_BUNDLE = fileURLToPath(import.meta.resolve('@ayumi-cx/api/server'))
const PUSH_WORKER_BUNDLE = fileURLToPath(
  new URL('../../packages/api/dist/push-worker/index.mjs', import.meta.url),
)
const EXPORT_WORKER_BUNDLE = fileURLToPath(
  new URL('../../packages/api/dist/export-worker/index.mjs', import.meta.url),
)
const FAKE_CLOCK = new URL('./fake-clock.mjs', import.meta.url).href
export const STATIC_DIR = fileURLToPath(new URL('../../build/static/', import.meta.url))
const START_TIMEOUT_MS = 30_000
const STOP_TIMEOUT_MS = 15_000

export interface Operator {
  readonly email: string
  readonly password: string
}

export interface SingleSignOn {
  readonly issuer: string
  readonly clientId: string
  readonly clientSecret: string
  readonly passwordSignIn: 'on' | 'off'
}

export interface ApiOptions {
  readonly mfa: 'optional' | 'required'
  readonly approval: 'off' | 'required'
  readonly allowedOrigin: string
  readonly port?: number
  readonly publicHost?: '127.0.0.1' | 'localhost'
  readonly email?: boolean
  readonly singleSignOn?: SingleSignOn
  readonly environment?: Readonly<Record<string, string>>
}

function singleSignOnEnvironment(settings: SingleSignOn | undefined): Record<string, string> {
  if (settings === undefined) return {}
  return {
    AYUMI_OIDC_ISSUER: settings.issuer,
    AYUMI_OIDC_CLIENT_ID: settings.clientId,
    AYUMI_OIDC_CLIENT_SECRET: settings.clientSecret,
    AYUMI_PASSWORD_SIGN_IN: settings.passwordSignIn,
  }
}

export interface ApiProcess {
  readonly origin: string
  readonly clientKey: string
  readonly owner: Operator
  readonly logs: readonly string[]
  readonly environment: Readonly<Record<string, string>>
  stop(): Promise<void>
}

export function randomSecret(): string {
  return randomBytes(32).toString('base64')
}

export function randomPassword(): string {
  return `e2e-${randomBytes(18).toString('base64url')}`
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      probe.close(() => {
        resolve(port)
      })
    })
  })
}

function assertBuilt(): void {
  for (const path of [SERVER_BUNDLE, `${STATIC_DIR}ayumi-manifest.json`, `${STATIC_DIR}admin/index.html`]) {
    if (!existsSync(path))
      throw new Error(`${path} is missing: run \`pnpm run build\` at the repository root`)
  }
}

function waitForListening(child: ChildProcess, logs: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`the API did not start within ${START_TIMEOUT_MS} ms:\n${logs.join('\n')}`))
    }, START_TIMEOUT_MS)
    const fail = (reason: string): void => {
      clearTimeout(timer)
      reject(new Error(`the API stopped before listening (${reason}):\n${logs.join('\n')}`))
    }
    child.once('exit', (code) => {
      fail(`exit code ${String(code)}`)
    })
    if (child.stdout === null) throw new Error('the API process has no standard output')
    createInterface({ input: child.stdout }).on('line', (line) => {
      logs.push(line)
      if (line.includes('"event":"listening"')) {
        clearTimeout(timer)
        resolve()
      }
    })
  })
}

function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
    }, STOP_TIMEOUT_MS)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    child.kill('SIGTERM')
  })
}

export async function startApi(options: ApiOptions): Promise<ApiProcess> {
  assertBuilt()
  const port = options.port ?? (await freePort())
  const origin = `http://${options.publicHost ?? '127.0.0.1'}:${String(port)}`
  const owner: Operator = { email: 'owner@example.com', password: randomPassword() }
  const clientKey = `ck_web_${randomBytes(16).toString('hex')}`
  const environment: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    PORT: String(port),
    AYUMI_HOST: '127.0.0.1',
    AYUMI_ENV: 'e2e',
    AYUMI_ENV_KIND: 'test',
    AYUMI_CLOUD: 'local',
    AYUMI_PUBLIC_URL: origin,
    ...(options.email
      ? {
          AYUMI_EMAIL_FROM: 'sender@example.org',
          AYUMI_EMAIL_MONTHLY_LIMIT: '2',
          AYUMI_EMAIL_SMTP_HOST: '127.0.0.1',
        }
      : {}),
    AYUMI_STORAGE: 'memory',
    AYUMI_OBJECT_STORAGE: 'memory',
    AYUMI_EDGE: 'none',
    AYUMI_STATIC_DIR: STATIC_DIR,
    AYUMI_CLIENT_KEY_WEB: clientKey,
    AYUMI_ALLOWED_ORIGINS: options.allowedOrigin,
    AYUMI_MASTER_SECRET: randomSecret(),
    AYUMI_TOKEN_SECRET: randomSecret(),
    AYUMI_IDENTITY_SECRET: randomSecret(),
    AYUMI_BOOTSTRAP_ADMIN_EMAIL: owner.email,
    AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH: await hashPassword(owner.password),
    AYUMI_MFA: options.mfa,
    AYUMI_PUBLISH_APPROVAL: options.approval,
    ...singleSignOnEnvironment(options.singleSignOn),
    ...options.environment,
  }
  const logs: string[] = []
  const child = spawn(process.execPath, ['--no-warnings', SERVER_BUNDLE], {
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => logs.push(chunk))
  try {
    await waitForListening(child, logs)
  } catch (error) {
    await stopChild(child)
    throw error
  }
  return { origin, clientKey, owner, logs, environment, stop: () => stopChild(child) }
}

export interface WorkerRun {
  readonly code: number | null
  readonly output: string
}

function runWorkerOnce(
  args: readonly string[],
  environment: Readonly<Record<string, string>>,
): Promise<WorkerRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', ...args], {
      env: environment,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => (output += chunk))
    child.stderr.on('data', (chunk: string) => (output += chunk))
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
    }, START_TIMEOUT_MS * 4)
    child.once('error', reject)
    child.once('exit', (code) => {
      clearTimeout(timer)
      resolve({ code, output })
    })
  })
}

export function runPushWorkerOnce(api: ApiProcess): Promise<WorkerRun> {
  return runWorkerOnce([PUSH_WORKER_BUNDLE], api.environment)
}

// The export worker reads no secret, so it gets only its own variables, and a clock two hours ahead
// so that the hour in which the test sent its events has ended for it.
export function runExportWorkerOnce(environment: Readonly<Record<string, string>>): Promise<WorkerRun> {
  return runWorkerOnce(['--import', FAKE_CLOCK, EXPORT_WORKER_BUNDLE, '--once'], {
    PATH: process.env.PATH ?? '',
    ...environment,
  })
}
