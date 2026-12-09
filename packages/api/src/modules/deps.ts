import type { ContentPolicy, SanitizerInfo, WebClientManifest } from '@ayumi-cx/core'
import type { Config } from '../kernel/config/config.js'
import type { Clock } from '../kernel/ports/clock.js'
import type { DocumentStore } from '../kernel/ports/document-store.js'
import type { IdentityIssuer } from '../kernel/ports/identity-issuer.js'
import type { Logger } from '../kernel/ports/logger.js'
import type { ObjectStore } from '../kernel/ports/object-store.js'
import type { Random } from '../kernel/ports/random.js'
import type { Authenticators } from '../kernel/security/authenticators.js'
import { createRateLimiter } from '../kernel/security/rate-limiter.js'
import type { RateLimiter } from '../kernel/security/rate-limiter.js'
import type { Secrets } from '../secrets/index.js'
import type { AuditLog } from '../storage/audit-log.js'
import { DENIAL_LIMITER, createDenialAudit } from '../storage/denials.js'
import type { DenialAudit } from '../storage/denials.js'
import { createStorage } from '../storage/index.js'
import type { ImageLibrary, Repositories } from '../storage/index.js'
import { keys } from '../storage/keys.js'
import type { StorageKeys } from '../storage/keys.js'
import type { LiveSetCache } from '../storage/live-set.js'

export interface KernelParts {
  readonly config: Config
  readonly secrets: Secrets
  readonly clock: Clock
  readonly random: Random
  readonly logger: Logger
  readonly store: DocumentStore
  readonly objectStore: ObjectStore | null
  readonly webManifest: WebClientManifest | null
  readonly identityIssuer: IdentityIssuer | null
}

export interface RateLimiterSettings {
  readonly burst: number
  readonly refillPerSecond: number
  readonly maxKeys?: number
}

export interface RateLimiterRegistry {
  get(name: string, settings: RateLimiterSettings): RateLimiter
}

export interface ModuleDepsOptions {
  readonly sleep?: (ms: number) => Promise<unknown>
}

export interface ModuleDeps extends KernelParts {
  readonly keys: StorageKeys
  readonly repositories: Repositories
  readonly liveSet: LiveSetCache
  readonly auditLog: AuditLog
  readonly denials: DenialAudit
  readonly authenticators: Authenticators
  readonly rateLimiter: RateLimiterRegistry
  readonly contentPolicy: ContentPolicy
  readonly images: ImageLibrary
  sanitizerStamp(): Promise<SanitizerInfo>
}

const DENY_ALL: Authenticators = Object.freeze({
  session: Object.freeze({ authenticate: () => Promise.resolve(null) }),
  apiKey: Object.freeze({ authenticate: () => Promise.resolve(null) }),
})

const bindings = new WeakMap<ModuleDeps, { current: Authenticators }>()

export function bindAuthenticators(deps: ModuleDeps, authenticators: Authenticators): void {
  const binding = bindings.get(deps)
  if (binding === undefined) throw new TypeError('these module dependencies were not created here')
  binding.current = authenticators
}

function createRateLimiterRegistry(clock: Clock): RateLimiterRegistry {
  const limiters = new Map<string, { settings: RateLimiterSettings; limiter: RateLimiter }>()
  return {
    get(name, settings): RateLimiter {
      const known = limiters.get(name)
      if (known === undefined) {
        const limiter = createRateLimiter({ clock, ...settings })
        limiters.set(name, { settings: { ...settings }, limiter })
        return limiter
      }
      const same =
        known.settings.burst === settings.burst &&
        known.settings.refillPerSecond === settings.refillPerSecond &&
        known.settings.maxKeys === settings.maxKeys
      if (!same) throw new TypeError('a rate limiter of this name exists with other settings')
      return known.limiter
    },
  }
}

export function createModuleDeps(parts: KernelParts, options: ModuleDepsOptions = {}): ModuleDeps {
  const binding = { current: DENY_ALL }
  const storage = createStorage({
    store: parts.store,
    objectStore: parts.objectStore,
    config: parts.config,
    secrets: parts.secrets,
    clock: parts.clock,
    random: parts.random,
    logger: parts.logger,
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
  })
  const authenticators: Authenticators = Object.freeze({
    session: Object.freeze({
      authenticate: (...args: Parameters<Authenticators['session']['authenticate']>) =>
        binding.current.session.authenticate(...args),
    }),
    apiKey: Object.freeze({
      authenticate: (...args: Parameters<Authenticators['apiKey']['authenticate']>) =>
        binding.current.apiKey.authenticate(...args),
    }),
  })
  const rateLimiter = createRateLimiterRegistry(parts.clock)
  const deps: ModuleDeps = Object.freeze({
    ...parts,
    keys,
    repositories: storage.repositories,
    liveSet: storage.liveSet,
    auditLog: storage.auditLog,
    denials: createDenialAudit({
      auditLog: storage.auditLog,
      throttles: storage.repositories.throttles,
      limiter: rateLimiter.get('audit_denied', DENIAL_LIMITER),
    }),
    authenticators,
    rateLimiter,
    contentPolicy: storage.contentPolicy,
    images: storage.images,
    sanitizerStamp: () => storage.sanitizerStamp(),
  })
  bindings.set(deps, binding)
  return deps
}
