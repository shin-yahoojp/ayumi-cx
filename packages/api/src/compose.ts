import { openIdentityIssuer, openObjectStore, openStore } from './drivers/index.js'
import { describeConfig, loadConfig, loadWebManifest } from './kernel/config/index.js'
import type { Config, EnvironmentVariables } from './kernel/config/index.js'
import { HEALTH_PATH, createApplication } from './kernel/http/application.js'
import type { Application, PermissionDenialHook } from './kernel/http/application.js'
import { ApiError } from './kernel/http/errors.js'
import type { ApiModule, RouteDefinition } from './kernel/http/routes.js'
import { systemClock } from './kernel/ports/clock.js'
import type { Clock } from './kernel/ports/clock.js'
import { TransientStoreError } from './kernel/ports/document-store.js'
import type { DocumentStore } from './kernel/ports/document-store.js'
import type { IdentityIssuer } from './kernel/ports/identity-issuer.js'
import type { ObjectStore } from './kernel/ports/object-store.js'
import { createLogger, describeError, standardOutputSink } from './kernel/ports/logger.js'
import type { LogSink, Logger } from './kernel/ports/logger.js'
import { systemRandom } from './kernel/ports/random.js'
import type { Random } from './kernel/ports/random.js'
import type { SecretSource } from './kernel/ports/secrets.js'
import type { Authenticators } from './kernel/security/authenticators.js'
import { createAuthenticators, ensureOwners } from './modules/auth/index.js'
import { bindAuthenticators, createModuleDeps } from './modules/deps.js'
import type { ModuleDeps } from './modules/deps.js'
import { createModules } from './modules/index.js'
import { loadSecrets } from './secrets/index.js'
import type { EnvironmentVerdict } from './storage/environment.js'

export interface ApplicationOverrides {
  readonly modules?: readonly ApiModule[]
  readonly authenticators?: Authenticators
  readonly gate?: ApplicationGate
}

export const ACCESS_DENIED_ACTION = 'access.denied'

// SEC-70: a signed-in operator who lacks the permission of a route leaves an entry, at most one
// per operator, route and minute. The entry names the route template, never the path that was sent.
export function auditPermissionDenials(deps: Pick<ModuleDeps, 'denials'>): PermissionDenialHook {
  return async (denied) => {
    const route = `${denied.method} ${denied.route}`
    await deps.denials.record(
      {
        actor: { type: 'operator', id: denied.operatorId, label: denied.operatorId },
        action: ACCESS_DENIED_ACTION,
        requestId: denied.requestId,
        details: { route, permission: denied.permission },
      },
      route,
    )
  }
}

export type ApplicationGate = () => boolean | Promise<boolean>

function gatedRoute(route: RouteDefinition, gate: ApplicationGate): RouteDefinition {
  if (route.method === 'GET' && route.path === HEALTH_PATH) return route
  return {
    ...route,
    async before(c): Promise<void> {
      if (!(await gate())) throw new ApiError('unavailable')
      await route.before?.(c)
    },
  }
}

export function gateModules(modules: readonly ApiModule[], gate: ApplicationGate): ApiModule[] {
  return modules.map((module) => ({
    name: module.name,
    routes: module.routes.map((route) => gatedRoute(route, gate)),
  }))
}

export function buildApplication(deps: ModuleDeps, overrides: ApplicationOverrides = {}): Application {
  const authenticators = overrides.authenticators ?? createAuthenticators(deps)
  bindAuthenticators(deps, authenticators)
  const modules = overrides.modules ?? createModules(deps)
  return createApplication({
    config: deps.config,
    secrets: deps.secrets,
    clock: deps.clock,
    random: deps.random,
    logger: deps.logger,
    modules: overrides.gate === undefined ? modules : gateModules(modules, overrides.gate),
    authenticators,
    onPermissionDenied: auditPermissionDenials(deps),
  })
}

export interface ComposeOptions {
  readonly variables: EnvironmentVariables
  readonly clock?: Clock
  readonly random?: Random
  readonly logSink?: LogSink
  readonly secretSource?: SecretSource
  readonly store?: DocumentStore
  readonly objectStore?: ObjectStore | null
  readonly identityIssuer?: IdentityIssuer | null
  readonly modules?: (deps: ModuleDeps) => readonly ApiModule[]
  readonly authenticators?: (deps: ModuleDeps) => Authenticators
}

export interface Composition {
  readonly app: Application
  readonly config: Config
  readonly deps: ModuleDeps
  readonly logger: Logger
  environment(): EnvironmentState
  close(): Promise<void>
}

export type EnvironmentState = EnvironmentVerdict | 'unverified' | 'unreadable'

export interface EnvironmentGate {
  readonly state: () => EnvironmentState
  readonly open: () => Promise<boolean>
}

export function createEnvironmentGate(deps: Pick<ModuleDeps, 'repositories' | 'logger'>): EnvironmentGate {
  let state: EnvironmentState = 'unverified'
  let checking: Promise<void> | null = null

  async function check(): Promise<void> {
    try {
      state = await deps.repositories.environment.verify()
      if (state !== 'match') deps.logger.error('environment_mismatch', { verdict: state })
    } catch (error) {
      if (error instanceof TransientStoreError) throw error
      state = 'unreadable'
      deps.logger.error('environment_unreadable', describeError(error))
    }
  }

  return {
    state: () => state,
    async open(): Promise<boolean> {
      if (state === 'unverified') {
        checking ??= check().finally(() => {
          checking = null
        })
        await checking
      }
      return state === 'match'
    },
  }
}

// SEC-08: the first owner and an owner recovery are applied at start-up when the database answers.
// A failure here does not stop the instance: the auth module applies them again before the first
// sign-in and before the first session is authenticated, and until then nobody can sign in.
async function applyOwners(deps: ModuleDeps): Promise<void> {
  try {
    await ensureOwners(deps)
  } catch (error) {
    deps.logger.warn('owners_deferred', describeError(error))
  }
}

export async function compose(options: ComposeOptions): Promise<Composition> {
  const clock = options.clock ?? systemClock
  const random = options.random ?? systemRandom
  const config = loadConfig(options.variables)
  const secrets = await loadSecrets(config, options.secretSource)
  const webManifest = await loadWebManifest(config)
  const logger = createLogger({ level: config.logLevel, clock, sink: options.logSink ?? standardOutputSink })
  const store = options.store ?? (await openStore(config, { clock }))
  let objectStore: ObjectStore | null = null
  const closeAll = async (): Promise<void> => {
    await Promise.all([store.close(), objectStore?.close()])
  }
  try {
    objectStore =
      options.objectStore === undefined ? await openObjectStore(config, { random }) : options.objectStore
    const identityIssuer =
      options.identityIssuer === undefined
        ? openIdentityIssuer(config, secrets.oidcClientSecret, { clock })
        : options.identityIssuer
    const deps = createModuleDeps({
      config,
      secrets,
      clock,
      random,
      logger,
      store,
      objectStore,
      webManifest,
      identityIssuer,
    })
    const gate = createEnvironmentGate(deps)
    const verified = await gate.open().catch((error: unknown) => {
      logger.warn('environment_unverified', describeError(error))
      return false
    })
    if (verified) await applyOwners(deps)
    const app = buildApplication(deps, {
      gate: gate.open,
      ...(options.modules === undefined ? {} : { modules: options.modules(deps) }),
      ...(options.authenticators === undefined ? {} : { authenticators: options.authenticators(deps) }),
    })
    logger.info('started', describeConfig(config))
    return { app, config, deps, logger, environment: gate.state, close: closeAll }
  } catch (error) {
    await closeAll()
    throw error
  }
}
