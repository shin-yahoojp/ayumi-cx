import { hashSecretToken } from '@ayumi-cx/core'
import type { ApiContext } from '../../kernel/http/context.js'
import { getClientAddress, getOperator } from '../../kernel/http/context.js'
import { ApiError, rateLimited } from '../../kernel/http/errors.js'
import { createSecretToken } from '../../kernel/ports/random.js'
import {
  DEVICE_COOKIE_MAX_AGE_SECONDS,
  cookieName,
  expireCookie,
  readCookie,
  serializeCookie,
} from '../../kernel/security/cookies.js'
import type { RateLimiter } from '../../kernel/security/rate-limiter.js'
import type { StoredOperator } from '../../storage/operators.js'
import type { ModuleDeps } from '../deps.js'
import { createAuditor } from './audit.js'
import type { Auditor } from './audit.js'
import type { HashingQueue } from './hashing.js'
import { createProvisioning } from './provisioning.js'
import type { Provisioning } from './provisioning.js'
import { createSessionService } from './session-service.js'
import type { CurrentSession, SessionService } from './session-service.js'
import { createSignInThrottle } from './throttle.js'
import type { SignInThrottle } from './throttle.js'

export const PUBLIC_LIMITER_BURST = 10
export const PUBLIC_LIMITER_REFILL_PER_SECOND = 1 / 6
export const UNKNOWN_ADDRESS_SUBJECT = 'unknown'

export interface AuthServices {
  readonly deps: ModuleDeps
  readonly auditor: Auditor
  readonly provisioning: Provisioning
  readonly sessions: SessionService
  readonly throttle: SignInThrottle
  readonly publicLimiter: RateLimiter
}

export interface AuthRuntime extends AuthServices {
  readonly hashing: HashingQueue
}

const shared = new WeakMap<ModuleDeps, AuthServices>()

export function authServices(deps: ModuleDeps): AuthServices {
  const known = shared.get(deps)
  if (known !== undefined) return known
  const auditor = createAuditor(deps)
  const provisioning = createProvisioning(deps, auditor)
  const services: AuthServices = Object.freeze({
    deps,
    auditor,
    provisioning,
    sessions: createSessionService(deps, () => provisioning.ensure()),
    throttle: createSignInThrottle(deps, auditor),
    publicLimiter: deps.rateLimiter.get('auth_public', {
      burst: PUBLIC_LIMITER_BURST,
      refillPerSecond: PUBLIC_LIMITER_REFILL_PER_SECOND,
    }),
  })
  shared.set(deps, services)
  return services
}

// SEC-02: runs as the route's before hook, ahead of the body and of every storage access.
export function limitPublicRequest(services: AuthServices, c: ApiContext): void {
  const decision = services.publicLimiter.take(getClientAddress(c).limiterKey)
  if (!decision.allowed) throw rateLimited(decision.retryAfterSeconds)
}

export function addressSubject(c: ApiContext): string {
  return getClientAddress(c).reveal() ?? UNKNOWN_ADDRESS_SUBJECT
}

export function sessionToken(services: AuthServices, c: ApiContext): string | null {
  return readCookie(c.req.header('cookie'), cookieName(services.deps.config, 'session'))
}

export function deviceHash(services: AuthServices, c: ApiContext): Promise<string | null> {
  return hashSecretToken(readCookie(c.req.header('cookie'), cookieName(services.deps.config, 'device')))
}

export function isTrustedDevice(
  services: AuthServices,
  stored: StoredOperator | null,
  hash: string | null,
): boolean {
  if (stored === null || hash === null) return false
  return services.deps.repositories.trustedDevices.isTrusted(stored, hash)
}

export function setSessionCookie(services: AuthServices, c: ApiContext, token: string): void {
  c.header('Set-Cookie', serializeCookie(services.deps.config, 'session', token), { append: true })
}

export function clearSessionCookie(services: AuthServices, c: ApiContext): void {
  c.header('Set-Cookie', expireCookie(services.deps.config, 'session'), { append: true })
}

export interface NewDevice {
  readonly token: string
  readonly hash: string
}

export async function newDevice(services: AuthServices): Promise<NewDevice> {
  const token = createSecretToken(services.deps.random)
  const hash = await hashSecretToken(token)
  if (hash === null) throw new TypeError('a new device token could not be hashed')
  return { token, hash }
}

export function setDeviceCookie(services: AuthServices, c: ApiContext, token: string): void {
  const cookie = serializeCookie(services.deps.config, 'device', token, {
    maxAgeSeconds: DEVICE_COOKIE_MAX_AGE_SECONDS,
  })
  c.header('Set-Cookie', cookie, { append: true })
}

export async function requireCurrentSession(services: AuthServices, c: ApiContext): Promise<CurrentSession> {
  const current = await services.sessions.read(sessionToken(services, c), getOperator(c).sessionId)
  if (current === null) throw new ApiError('unauthenticated')
  return current
}

export async function requireActingOperator(services: AuthServices, c: ApiContext): Promise<StoredOperator> {
  const stored = await services.deps.repositories.operators.get(getOperator(c).operatorId)
  if (stored === null || stored.operator.status !== 'active') throw new ApiError('unauthenticated')
  return stored
}
