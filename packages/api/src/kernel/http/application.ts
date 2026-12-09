import { parseAddressRange } from '@ayumi-cx/core'
import type { AddressRange } from '@ayumi-cx/core'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import type { Config } from '../config/config.js'
import type { Clock } from '../ports/clock.js'
import { describeError } from '../ports/logger.js'
import type { Logger } from '../ports/logger.js'
import { createRequestId } from '../ports/random.js'
import type { Random } from '../ports/random.js'
import type { Authenticators } from '../security/authenticators.js'
import { EDGE_HEADER, assertSameOriginWrite, authorize, matchesEdgeSecret } from '../security/guards.js'
import type { GuardDependencies, PermissionDenial } from '../security/guards.js'
import { ANONYMOUS } from '../security/principal.js'
import type { Principal } from '../security/principal.js'
import { ClientAddress, resolveClientAddress } from './address.js'
import { parseJsonBytes, readLimitedBody } from './body.js'
import { withAnswerCookies } from './context.js'
import type { ApiContext, ApiEnv } from './context.js'
import { ApiError, errorBody, toApiError } from './errors.js'
import { hasContentEncoding, isJsonMedia, isPublicBodyMedia } from './media.js'
import { JSON_CONTENT_TYPE } from './responses.js'
import { resolveRoutes } from './routes.js'
import type { ApiModule, ResolvedRoute } from './routes.js'

export const HEALTH_PATH = '/v1/health'
export const ADMIN_BASE_PATH = '/v1/admin'
export const PREFLIGHT_MAX_AGE_SECONDS = 600
const PROCESS_KEY_BYTES = 32
const LOGGED_METHODS: readonly string[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']

export interface ApplicationSecrets {
  readonly keys: { readonly csrf: CryptoKey }
  readonly edgeSecrets: readonly string[]
}

export interface ApplicationOptions {
  readonly config: Config
  readonly secrets: ApplicationSecrets
  readonly clock: Clock
  readonly random: Random
  readonly logger: Logger
  readonly modules: readonly ApiModule[]
  readonly authenticators: Authenticators
  readonly onPermissionDenied?: PermissionDenialHook
}

export interface DeniedRequest {
  readonly operatorId: string
  readonly permission: string
  readonly method: string
  readonly route: string
  readonly requestId: string
}

export type PermissionDenialHook = (denied: DeniedRequest) => void | Promise<void>

export type Application = Hono<ApiEnv>

const SECURITY_HEADERS: readonly (readonly [string, string])[] = [
  ['X-Content-Type-Options', 'nosniff'],
  ['Cache-Control', 'no-store'],
  ['Referrer-Policy', 'no-referrer'],
  ['Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'"],
]
const TRANSPORT_SECURITY = 'max-age=63072000; includeSubDomains'
const CORS_HEADERS: readonly string[] = [
  'Access-Control-Allow-Origin',
  'Access-Control-Allow-Credentials',
  'Access-Control-Allow-Methods',
  'Access-Control-Allow-Headers',
  'Access-Control-Expose-Headers',
  'Access-Control-Max-Age',
]

function adminRanges(config: Config): AddressRange[] {
  return config.adminAllowedAddresses.flatMap((text) => {
    const range = parseAddressRange(text)
    return range === null ? [] : [range]
  })
}

function isAdminPath(path: string): boolean {
  return path === ADMIN_BASE_PATH || path.startsWith(`${ADMIN_BASE_PATH}/`)
}

function appendVary(headers: Headers, value: string): void {
  const current = headers.get('Vary')
  if (current === null) headers.set('Vary', value)
  else if (
    !current
      .toLowerCase()
      .split(',')
      .some((entry) => entry.trim() === value.toLowerCase())
  ) {
    headers.set('Vary', `${current}, ${value}`)
  }
}

export function createApplication(options: ApplicationOptions): Application {
  const { config, clock, random, logger } = options
  const routes = resolveRoutes(options.modules)
  const processKey = random.bytes(PROCESS_KEY_BYTES)
  const allowedAdminRanges = adminRanges(config)
  const guardDependencies: GuardDependencies = {
    config,
    clock,
    csrfKey: options.secrets.keys.csrf,
    authenticators: options.authenticators,
  }
  const publicMethods = new Map<string, string[]>()
  for (const route of routes) {
    if (route.routeClass !== 'public') continue
    publicMethods.set(route.path, [...(publicMethods.get(route.path) ?? []), route.method])
  }

  function allowedOrigin(c: ApiContext): string | null {
    const origin = c.req.header('origin')
    return origin !== undefined && config.allowedOrigins.includes(origin) ? origin : null
  }

  function finalize(c: ApiContext): void {
    const headers = c.res.headers
    headers.set('X-Request-Id', c.get('requestId'))
    for (const [name, value] of SECURITY_HEADERS) headers.set(name, value)
    if (config.secureTransport) headers.set('Strict-Transport-Security', TRANSPORT_SECURITY)
    for (const name of CORS_HEADERS) headers.delete(name)
    if (c.get('routeClass') !== 'public') return
    appendVary(headers, 'Origin')
    const origin = allowedOrigin(c)
    if (origin === null) return
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Access-Control-Expose-Headers', 'Retry-After')
    if (c.req.method !== 'OPTIONS') return
    headers.set('Access-Control-Allow-Methods', (publicMethods.get(c.get('route') ?? '') ?? []).join(', '))
    headers.set('Access-Control-Allow-Headers', 'Content-Type')
    headers.set('Access-Control-Max-Age', String(PREFLIGHT_MAX_AGE_SECONDS))
  }

  function respond(c: ApiContext, thrown: unknown): Response {
    const { error, expected } = toApiError(thrown)
    if (!expected) {
      const fields = {
        requestId: c.get('requestId'),
        route: c.get('route'),
        errorCode: error.code,
        ...describeError(thrown),
      }
      if (error.code === 'unavailable') logger.warn('request_unavailable', fields)
      else logger.error('request_failed', fields)
    }
    const headers: Record<string, string> = { 'Content-Type': JSON_CONTENT_TYPE }
    if (error.retryAfterSeconds !== null) headers['Retry-After'] = String(error.retryAfterSeconds)
    return new Response(JSON.stringify(errorBody(error, c.get('requestId'))), {
      status: error.status,
      headers,
    })
  }

  function assertEdge(c: ApiContext): boolean {
    if (config.edge !== 'required') return false
    const verified = matchesEdgeSecret(options.secrets.edgeSecrets, c.req.header(EDGE_HEADER) ?? null)
    if (verified) return true
    if (c.req.method === 'GET' && new URL(c.req.url).pathname === HEALTH_PATH) return false
    throw new ApiError('edge_required')
  }

  // SEC-26: an empty list is the only way to lift the restriction; a list whose ranges all fail to parse still refuses.
  function assertAdminAddress(c: ApiContext): void {
    if (config.adminAllowedAddresses.length === 0) return
    if (!c.get('clientAddress').within(allowedAdminRanges)) throw new ApiError('address_not_allowed')
  }

  function assertBodyMedia(c: ApiContext, route: ResolvedRoute): void {
    if (hasContentEncoding(c.req.header('content-encoding'))) throw new ApiError('unsupported_media_type')
    const contentType = c.req.header('content-type')
    const accepted = route.routeClass === 'public' ? isPublicBodyMedia(contentType) : isJsonMedia(contentType)
    if (!accepted) throw new ApiError('unsupported_media_type')
  }

  async function readBody(c: ApiContext, route: ResolvedRoute): Promise<unknown> {
    assertBodyMedia(c, route)
    return parseJsonBytes(await readLimitedBody(c.req.raw, route.bodyLimit))
  }

  // SEC-70: the refusal stands whatever happens to its record.
  async function reportDenial(c: ApiContext, route: ResolvedRoute, denial: PermissionDenial): Promise<void> {
    if (options.onPermissionDenied === undefined) return
    try {
      await options.onPermissionDenied({
        operatorId: denial.principal.operatorId,
        permission: denial.permission,
        method: route.method,
        route: route.path,
        requestId: c.get('requestId'),
      })
    } catch (error) {
      logger.error('permission_denial_unrecorded', {
        requestId: c.get('requestId'),
        route: route.path,
        ...describeError(error),
      })
    }
  }

  // SEC-32: the day of use of an API key is written only after the request passed validation and the limiters.
  async function recordApiKeyUse(c: ApiContext, principal: Principal, response: Response): Promise<void> {
    if (principal.kind !== 'api_key' || principal.recordUse === undefined) return
    if (response.status < 200 || response.status > 299) return
    try {
      await principal.recordUse()
    } catch (error) {
      logger.error('api_key_usage_not_recorded', { requestId: c.get('requestId'), ...describeError(error) })
    }
  }

  async function handle(c: ApiContext, route: ResolvedRoute): Promise<Response> {
    c.set('route', route.path)
    c.set('routeClass', route.routeClass)
    if (route.routeClass === 'admin') assertAdminAddress(c)
    if (route.routeClass === 'admin')
      assertSameOriginWrite(config, { method: c.req.method, headers: c.req.raw.headers, body: undefined })
    if (route.before !== null) await route.before(c)
    const bodyFirst = route.access.kind === 'client'
    if (bodyFirst) c.set('body', await readBody(c, route))
    const principal = await authorize(
      route.access,
      { method: c.req.method, headers: c.req.raw.headers, body: c.get('body') },
      { ...guardDependencies, onPermissionDenied: (denial) => reportDenial(c, route, denial) },
    )
    c.set('principal', principal)
    if (!bodyFirst && route.body !== 'none') c.set('body', await readBody(c, route))
    const response = withAnswerCookies(c, await route.handler(c))
    await recordApiKeyUse(c, principal, response)
    return response
  }

  function preflight(c: ApiContext, path: string): Response {
    c.set('route', path)
    c.set('routeClass', 'public')
    const requested = c.req.header('access-control-request-method')
    const methods = publicMethods.get(path) ?? []
    if (allowedOrigin(c) === null || requested === undefined || !methods.includes(requested)) {
      throw new ApiError('origin_not_allowed')
    }
    return c.body(null, 204)
  }

  const scope = createMiddleware<ApiEnv>(async (c, next) => {
    const startedAt = clock.now()
    c.set('requestId', createRequestId(clock, random))
    c.set('route', null)
    c.set('routeClass', null)
    c.set('principal', ANONYMOUS)
    c.set('body', undefined)
    c.set('answerCookies', [])
    c.set('clientAddress', new ClientAddress(null, processKey))
    try {
      const edgeVerified = assertEdge(c)
      const address = resolveClientAddress(config, {
        headers: c.req.raw.headers,
        socketAddress: (c.env as ApiEnv['Bindings'] | undefined)?.socketAddress ?? null,
        edgeVerified,
      })
      c.set('clientAddress', new ClientAddress(address, processKey))
      if (isAdminPath(c.req.path) || isAdminPath(new URL(c.req.url).pathname)) assertAdminAddress(c)
      await next()
    } catch (error) {
      c.res = withAnswerCookies(c, respond(c, error))
    }
    try {
      finalize(c)
    } catch (error) {
      c.res = respond(c, error)
      finalize(c)
    }
    logger.info('request', {
      requestId: c.get('requestId'),
      method: LOGGED_METHODS.includes(c.req.method) ? c.req.method : 'OTHER',
      route: c.get('route') ?? 'unmatched',
      status: c.res.status,
      durationMs: Math.max(0, clock.now() - startedAt),
    })
  })

  const app = new Hono<ApiEnv>()
  app.use('*', scope)

  for (const path of publicMethods.keys()) app.options(path, (c) => preflight(c, path))
  for (const route of routes) app.on(route.method, route.path, (c) => handle(c, route))

  app.notFound((c) => respond(c, new ApiError('not_found')))
  app.onError((error, c) => withAnswerCookies(c, respond(c, error)))

  return app
}
