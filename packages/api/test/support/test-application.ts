import type { ApiKeyScope, Platform, Role, SessionState, WebClientManifest } from '@ayumi-cx/core'
import { buildApplication } from '../../src/compose.js'
import { createMemoryStore } from '../../src/drivers/memory.js'
import { createMemoryObjectStore } from '../../src/drivers/object-memory.js'
import type { Config } from '../../src/kernel/config/config.js'
import type { Application } from '../../src/kernel/http/application.js'
import type { ApiBindings } from '../../src/kernel/http/context.js'
import type { ApiModule } from '../../src/kernel/http/routes.js'
import type { DocumentStore } from '../../src/kernel/ports/document-store.js'
import type { IdentityIssuer } from '../../src/kernel/ports/identity-issuer.js'
import { createLogger } from '../../src/kernel/ports/logger.js'
import type { ObjectStore } from '../../src/kernel/ports/object-store.js'
import type { LogLevel, LogValue } from '../../src/kernel/ports/logger.js'
import { createId, createSecretToken, createUlid } from '../../src/kernel/ports/random.js'
import type { SecretValues } from '../../src/kernel/ports/secrets.js'
import type { Authenticators } from '../../src/kernel/security/authenticators.js'
import { cookieName } from '../../src/kernel/security/cookies.js'
import { csrfToken } from '../../src/kernel/security/guards.js'
import { createModuleDeps } from '../../src/modules/deps.js'
import type { ModuleDeps } from '../../src/modules/deps.js'
import { createModules } from '../../src/modules/index.js'
import { deriveSecrets } from '../../src/secrets/index.js'
import type { Secrets } from '../../src/secrets/index.js'
import { TEST_SECRET_VALUES, createTestConfig } from './config.js'
import type { EnvironmentOverrides } from './config.js'
import { createFakeAuthenticators } from './fake-authenticators.js'
import type { FakeAuthenticators } from './fake-authenticators.js'
import { createFakeClock } from './fake-clock.js'
import type { FakeClock } from './fake-clock.js'
import { createInstrumentedStore } from './instrumented-store.js'
import type { InstrumentedStore } from './instrumented-store.js'
import { createSeededRandom } from './seeded-random.js'
import type { SeededRandom } from './seeded-random.js'

export type LogRecord = Record<string, LogValue>

export interface TestApplicationOverrides {
  environment?: EnvironmentOverrides
  secrets?: SecretValues
  modules?: readonly ApiModule[] | ((deps: ModuleDeps) => readonly ApiModule[])
  authenticators?: Authenticators | ((deps: ModuleDeps) => Authenticators)
  store?: DocumentStore
  objectStore?: ObjectStore | null
  clock?: FakeClock
  webManifest?: WebClientManifest | null
  identityIssuer?: IdentityIssuer | null
  startMs?: number
  seed?: number
  logLevel?: LogLevel
}

export interface TestSessionOptions {
  role?: Role
  state?: SessionState
  operatorId?: string
  authenticatedAt?: number | null
}

export interface TestSession {
  readonly token: string
  readonly sessionId: string
  readonly operatorId: string
  readonly role: Role
  readonly state: SessionState
  readonly csrf: string
  readonly cookie: string
}

export interface TestApiKeyOptions {
  scopes?: readonly ApiKeyScope[]
  createdBy?: string
}

export interface TestApiKey {
  readonly secret: string
  readonly keyId: string
  readonly scopes: readonly ApiKeyScope[]
}

export interface TestRequestOptions {
  headers?: Record<string, string>
  bindings?: ApiBindings
  query?: Record<string, string>
}

export interface CredentialRequests {
  request(method: string, path: string, body?: unknown, options?: TestRequestOptions): Promise<Response>
  get(path: string, options?: TestRequestOptions): Promise<Response>
  post(path: string, body?: unknown, options?: TestRequestOptions): Promise<Response>
  put(path: string, body?: unknown, options?: TestRequestOptions): Promise<Response>
  patch(path: string, body?: unknown, options?: TestRequestOptions): Promise<Response>
  delete(path: string, options?: TestRequestOptions): Promise<Response>
}

export interface ClientRequests {
  post(path: string, fields?: Record<string, unknown>, options?: TestRequestOptions): Promise<Response>
}

export interface TestApplication {
  readonly app: Application
  readonly config: Config
  readonly secrets: Secrets
  readonly deps: ModuleDeps
  readonly clock: FakeClock
  readonly random: SeededRandom
  readonly store: InstrumentedStore
  readonly objectStore: ObjectStore | null
  readonly logs: LogRecord[]
  readonly authenticators: FakeAuthenticators
  request(path: string, init?: RequestInit, bindings?: ApiBindings): Promise<Response>
  signIn(options?: TestSessionOptions): Promise<TestSession>
  addApiKey(options?: TestApiKeyOptions): TestApiKey
  anonymous(): CredentialRequests
  operator(session: TestSession): CredentialRequests
  apiKey(key: TestApiKey): CredentialRequests
  client(platform: Platform, origin?: string | null): ClientRequests
  close(): Promise<void>
}

function withQuery(path: string, query: Record<string, string> | undefined): string {
  if (query === undefined) return path
  return `${path}?${new URLSearchParams(query).toString()}`
}

export async function createTestApplication(
  overrides: TestApplicationOverrides = {},
): Promise<TestApplication> {
  const clock = overrides.clock ?? createFakeClock(overrides.startMs)
  const random = createSeededRandom(overrides.seed)
  const config = createTestConfig(overrides.environment)
  const secrets = await deriveSecrets(config, { ...TEST_SECRET_VALUES, ...overrides.secrets })
  const logs: LogRecord[] = []
  const logger = createLogger({
    level: overrides.logLevel ?? 'debug',
    clock,
    sink: { write: (line) => logs.push(JSON.parse(line) as LogRecord) },
  })
  const store = createInstrumentedStore(overrides.store ?? createMemoryStore({ clock }))
  const objectStore = overrides.objectStore === undefined ? createMemoryObjectStore() : overrides.objectStore
  const deps = createModuleDeps({
    config,
    secrets,
    clock,
    random,
    logger,
    store,
    objectStore,
    webManifest: overrides.webManifest ?? null,
    identityIssuer: overrides.identityIssuer ?? null,
  })
  const fakes = createFakeAuthenticators()
  const authenticators =
    typeof overrides.authenticators === 'function'
      ? overrides.authenticators(deps)
      : (overrides.authenticators ?? fakes)
  const modules =
    typeof overrides.modules === 'function'
      ? overrides.modules(deps)
      : (overrides.modules ?? createModules(deps))
  const app = buildApplication(deps, { modules, authenticators })

  async function request(path: string, init?: RequestInit, bindings?: ApiBindings): Promise<Response> {
    return app.request(path, init, bindings ?? {})
  }

  function requests(credentials: (method: string) => Record<string, string>): CredentialRequests {
    function send(
      method: string,
      path: string,
      body?: unknown,
      options: TestRequestOptions = {},
    ): Promise<Response> {
      const headers: Record<string, string> = { ...credentials(method), ...options.headers }
      const init: RequestInit = { method, headers }
      if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body)
      return request(withQuery(path, options.query), init, options.bindings)
    }
    return {
      request: send,
      get: (path, options) => send('GET', path, undefined, options),
      post: (path, body, options) => send('POST', path, body, options),
      put: (path, body, options) => send('PUT', path, body, options),
      patch: (path, body, options) => send('PATCH', path, body, options),
      delete: (path, options) => send('DELETE', path, undefined, options),
    }
  }

  function writeHeaders(method: string): Record<string, string> {
    if (method === 'GET' || method === 'HEAD') return {}
    return { 'Content-Type': 'application/json', Origin: config.publicUrl, 'Sec-Fetch-Site': 'same-origin' }
  }

  return {
    app,
    config,
    secrets,
    deps,
    clock,
    random,
    store,
    objectStore,
    logs,
    authenticators: fakes,
    request,
    async signIn(options = {}): Promise<TestSession> {
      const state = options.state ?? 'full'
      const session = {
        sessionId: createId('ses', clock, random),
        operatorId: options.operatorId ?? createId('opr', clock, random),
        role: options.role ?? 'owner',
        state,
        authenticatedAt:
          options.authenticatedAt === undefined
            ? state === 'full'
              ? clock.now()
              : null
            : options.authenticatedAt,
      }
      const token = createSecretToken(random)
      fakes.sessions.set(token, session)
      return {
        token,
        sessionId: session.sessionId,
        operatorId: session.operatorId,
        role: session.role,
        state,
        csrf: await csrfToken(secrets.keys.csrf, session.sessionId),
        cookie: `${cookieName(config, 'session')}=${token}`,
      }
    },
    addApiKey(options = {}): TestApiKey {
      const ulid = createUlid(clock, random)
      const secret = `ayk_${ulid}_${createSecretToken(random)}`
      const scopes = options.scopes ?? ['events:write']
      fakes.apiKeys.set(secret, {
        keyId: `key_${ulid}`,
        createdBy: options.createdBy ?? createId('opr', clock, random),
        scopes,
      })
      return { secret, keyId: `key_${ulid}`, scopes }
    },
    anonymous: () => requests(writeHeaders),
    operator: (session) =>
      requests((method) => {
        const headers: Record<string, string> = { ...writeHeaders(method), Cookie: session.cookie }
        if (method !== 'GET' && method !== 'HEAD') headers['X-Ayumi-Csrf'] = session.csrf
        return headers
      }),
    apiKey: (key) =>
      requests((method) => ({
        Authorization: `Bearer ${key.secret}`,
        ...(method === 'GET' || method === 'HEAD' ? {} : { 'Content-Type': 'application/json' }),
      })),
    client(platform, origin): ClientRequests {
      const sentOrigin =
        origin === undefined ? (platform === 'web' ? (config.allowedOrigins[0] ?? null) : null) : origin
      return {
        post(path, fields = {}, options = {}): Promise<Response> {
          const headers: Record<string, string> = {
            'Content-Type': 'text/plain;charset=UTF-8',
            ...options.headers,
          }
          if (sentOrigin !== null) headers.Origin = sentOrigin
          const body = JSON.stringify({ clientKey: config.clientKeys[platform], platform, ...fields })
          return request(withQuery(path, options.query), { method: 'POST', headers, body }, options.bindings)
        },
      }
    },
    close: () => store.close(),
  }
}
