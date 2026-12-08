import {
  apiKeySecretSchema,
  constantTimeEqual,
  hasPermission,
  keyedHash,
  permissionsOf,
  platformSchema,
  verifyKeyedHash,
} from '@ayumi-cx/core'
import type { ApiKeyScope, Permission, Platform } from '@ayumi-cx/core'
import { z } from 'zod'
import type { Config } from '../config/config.js'
import { ApiError, zodFailure } from '../http/errors.js'
import { isJsonMedia } from '../http/media.js'
import type { Clock } from '../ports/clock.js'
import { REAUTH_WINDOW_MS } from './access.js'
import type { AccessPolicy, OperatorAccess } from './access.js'
import type { Authenticators } from './authenticators.js'
import { cookieName, readCookie } from './cookies.js'
import { ANONYMOUS } from './principal.js'
import type { ApiKeyPrincipal, ClientPrincipal, OperatorPrincipal, Principal } from './principal.js'

export const CSRF_HEADER = 'x-ayumi-csrf'
export const BACKGROUND_HEADER = 'x-ayumi-background'
export const EDGE_HEADER = 'x-ayumi-edge-auth'
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const CSRF_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const BEARER_PATTERN = /^Bearer ([A-Za-z0-9_-]{1,200})$/i
const MAX_EDGE_HEADER_UNITS = 2048

export interface PermissionDenial {
  readonly principal: OperatorPrincipal
  readonly permission: Permission
}

export interface GuardDependencies {
  readonly config: Config
  readonly clock: Clock
  readonly csrfKey: CryptoKey
  readonly authenticators: Authenticators
  readonly onPermissionDenied?: (denial: PermissionDenial) => void | Promise<void>
}

export interface GuardRequest {
  readonly method: string
  readonly headers: Headers
  readonly body: unknown
}

export function isSafeMethod(method: string): boolean {
  return method === 'GET' || method === 'HEAD'
}

export function csrfToken(csrfKey: CryptoKey, sessionId: string): Promise<string> {
  return keyedHash(csrfKey, sessionId)
}

export function matchesEdgeSecret(secrets: readonly string[], header: string | null): boolean {
  const candidate = header !== null && header.length <= MAX_EDGE_HEADER_UNITS ? header : ''
  let matched = false
  for (const secret of secrets) {
    if (constantTimeEqual(secret, candidate) && candidate !== '') matched = true
  }
  return matched
}

// SEC-05, the part that needs no session: it also covers sign-in and token redemption.
export function assertSameOriginWrite(config: Config, request: GuardRequest): void {
  if (isSafeMethod(request.method)) return
  const fetchSite = request.headers.get('sec-fetch-site')
  const sameOrigin =
    isJsonMedia(request.headers.get('content-type')) &&
    request.headers.get('origin') === config.publicUrl &&
    (fetchSite === null || fetchSite === 'same-origin')
  if (!sameOrigin) throw new ApiError('csrf_failed')
}

export function assertRecentAuthentication(principal: OperatorPrincipal, clock: Clock): void {
  const at = principal.authenticatedAt
  const age = at === null ? Number.POSITIVE_INFINITY : clock.now() - at
  if (principal.state !== 'full' || age < 0 || age >= REAUTH_WINDOW_MS) throw new ApiError('reauth_required')
}

export function assertPermission(principal: OperatorPrincipal, permission: Permission): void {
  if (principal.state !== 'full' || !hasPermission(principal.role, permission))
    throw new ApiError('forbidden')
}

function bearerSecret(headers: Headers): string | null {
  const match = BEARER_PATTERN.exec(headers.get('authorization') ?? '')
  const secret = match?.[1]
  return secret !== undefined && apiKeySecretSchema.safeParse(secret).success ? secret : null
}

async function authorizeApiKey(
  scope: ApiKeyScope,
  request: GuardRequest,
  deps: GuardDependencies,
): Promise<ApiKeyPrincipal> {
  const secret = bearerSecret(request.headers)
  const key = secret === null ? null : await deps.authenticators.apiKey.authenticate(secret)
  if (key === null) throw new ApiError('invalid_api_key')
  if (!key.scopes.includes(scope)) throw new ApiError('forbidden')
  return Object.freeze({
    kind: 'api_key',
    keyId: key.keyId,
    createdBy: key.createdBy,
    scopes: Object.freeze([...key.scopes]),
    ...(key.recordUse === undefined ? {} : { recordUse: key.recordUse }),
  })
}

async function authenticateSession(
  request: GuardRequest,
  deps: GuardDependencies,
): Promise<OperatorPrincipal> {
  const token = readCookie(request.headers.get('cookie'), cookieName(deps.config, 'session'))
  if (token === null || !SESSION_TOKEN_PATTERN.test(token)) throw new ApiError('unauthenticated')
  const background = request.headers.get(BACKGROUND_HEADER) === '1'
  const session = await deps.authenticators.session.authenticate(token, { background })
  if (session === null) throw new ApiError('unauthenticated')
  const full = session.state === 'full'
  return Object.freeze({
    kind: 'operator',
    operatorId: session.operatorId,
    role: session.role,
    permissions: full ? permissionsOf(session.role) : Object.freeze<Permission[]>([]),
    sessionId: session.sessionId,
    state: session.state,
    authenticatedAt: full ? session.authenticatedAt : null,
  })
}

async function assertCsrfToken(
  principal: OperatorPrincipal,
  request: GuardRequest,
  deps: GuardDependencies,
): Promise<void> {
  if (isSafeMethod(request.method)) return
  const header = request.headers.get(CSRF_HEADER)
  const candidate = header !== null && CSRF_TOKEN_PATTERN.test(header) ? header : ''
  const valid = await verifyKeyedHash(deps.csrfKey, principal.sessionId, candidate)
  if (!valid || candidate === '') throw new ApiError('csrf_failed')
}

function assertState(policy: OperatorAccess, principal: OperatorPrincipal): void {
  if (policy.states.includes(principal.state)) return
  if (principal.state === 'pending_enrollment') throw new ApiError('mfa_enrollment_required')
  if (principal.state === 'pending_mfa') throw new ApiError('mfa_required')
  throw new ApiError('invalid_state')
}

async function authorizeOperator(
  policy: OperatorAccess,
  request: GuardRequest,
  deps: GuardDependencies,
): Promise<Principal> {
  if (policy.apiKeyScope !== null && request.headers.has('authorization')) {
    return authorizeApiKey(policy.apiKeyScope, request, deps)
  }
  const principal = await authenticateSession(request, deps)
  await assertCsrfToken(principal, request, deps)
  assertState(policy, principal)
  for (const permission of policy.permissions) {
    if (principal.state === 'full' && hasPermission(principal.role, permission)) continue
    await deps.onPermissionDenied?.({ principal, permission })
    throw new ApiError('forbidden')
  }
  if (policy.reauth && principal.state === 'full') assertRecentAuthentication(principal, deps.clock)
  return principal
}

const clientIdentitySchema = z.object({
  clientKey: z.string().min(1).max(128),
  platform: platformSchema,
})

function platformOfKey(config: Config, candidate: string): Platform | null {
  let matched: Platform | null = null
  for (const platform of platformSchema.options) {
    const key = config.clientKeys[platform]
    if (key !== undefined && constantTimeEqual(key, candidate)) matched = platform
  }
  return matched
}

export function clientKeyPlatform(config: Config, body: unknown): Platform | null {
  const identity = clientIdentitySchema.safeParse(body)
  return identity.success ? platformOfKey(config, identity.data.clientKey) : null
}

export function authorizeClient(config: Config, request: GuardRequest): ClientPrincipal {
  const identity = clientIdentitySchema.safeParse(request.body)
  if (!identity.success) throw zodFailure(identity.error)
  const platform = platformOfKey(config, identity.data.clientKey)
  if (platform === null) throw new ApiError('invalid_client_key')
  if (platform !== identity.data.platform) throw new ApiError('platform_mismatch')
  const origin = request.headers.get('origin')
  if (platform === 'web' && (origin === null || !config.allowedOrigins.includes(origin))) {
    throw new ApiError('origin_not_allowed')
  }
  return Object.freeze({ kind: 'client', platform, origin })
}

export async function authorize(
  policy: AccessPolicy,
  request: GuardRequest,
  deps: GuardDependencies,
): Promise<Principal> {
  if (policy.kind === 'public') return ANONYMOUS
  if (policy.kind === 'client') return authorizeClient(deps.config, request)
  if (policy.kind === 'api_key') return authorizeApiKey(policy.scope, request, deps)
  return authorizeOperator(policy, request, deps)
}
