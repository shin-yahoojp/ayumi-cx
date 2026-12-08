import { MAX_ADMIN_BODY_BYTES, MAX_CAMPAIGN_BODY_BYTES, MAX_INGESTION_BODY_BYTES } from '@ayumi-cx/core'
import type { AccessPolicy } from '../security/access.js'
import type { ApiContext, RouteClass } from './context.js'

export const ROUTE_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type RouteMethod = (typeof ROUTE_METHODS)[number]

export type RouteBody = 'none' | 'json' | 'large-json'

export type RouteHandler = (c: ApiContext) => Response | Promise<Response>
export type RouteHook = (c: ApiContext) => void | Promise<void>

export interface RouteDefinition {
  readonly method: RouteMethod
  readonly path: string
  readonly access: AccessPolicy
  readonly body?: RouteBody
  readonly before?: RouteHook
  readonly handler: RouteHandler
}

export interface ApiModule {
  readonly name: string
  readonly routes: readonly RouteDefinition[]
}

export interface ResolvedRoute {
  readonly method: RouteMethod
  readonly path: string
  readonly routeClass: RouteClass
  readonly access: AccessPolicy
  readonly body: RouteBody
  readonly bodyLimit: number
  readonly before: RouteHook | null
  readonly handler: RouteHandler
  readonly module: string
}

export class RouteDefinitionError extends Error {
  override readonly name = 'RouteDefinitionError'
}

const BASE_PATH = '/v1/'
const ADMIN_PATH = '/v1/admin/'
const SERVER_PATH = '/v1/server/'
const PATH_PATTERN = /^\/v1(?:\/(?:[a-z0-9]+(?:-[a-z0-9]+)*|:[a-z][A-Za-z0-9]*))+$/
const MAX_PATH_UNITS = 200

export function routeClassOf(path: string): RouteClass {
  if (path.startsWith(ADMIN_PATH)) return 'admin'
  if (path.startsWith(SERVER_PATH)) return 'server'
  return 'public'
}

function isSafeMethod(method: RouteMethod): boolean {
  return method === 'GET'
}

function bodyLimit(routeClass: RouteClass, body: RouteBody): number {
  if (body === 'none') return 0
  if (routeClass !== 'admin') return MAX_INGESTION_BODY_BYTES
  return body === 'large-json' ? MAX_CAMPAIGN_BODY_BYTES : MAX_ADMIN_BODY_BYTES
}

function shapeOf(path: string): string {
  return path
    .split('/')
    .map((segment) => (segment.startsWith(':') ? ':' : segment))
    .join('/')
}

function checkRoute(route: RouteDefinition, module: string): ResolvedRoute {
  const fail = (reason: string): never => {
    throw new RouteDefinitionError(`route ${route.method} ${route.path} of module ${module} ${reason}`)
  }
  if (!ROUTE_METHODS.includes(route.method)) fail('has a method that is not supported')
  if (
    typeof route.path !== 'string' ||
    route.path.length > MAX_PATH_UNITS ||
    !route.path.startsWith(BASE_PATH)
  ) {
    fail('has a path outside /v1')
  }
  if (!PATH_PATTERN.test(route.path)) fail('has a path that is not a list of plain segments and parameters')
  if (route.path === '/v1/admin' || route.path === '/v1/server') fail('uses a reserved prefix as its path')
  const routeClass = routeClassOf(route.path)
  const body = route.body ?? 'none'
  const access = route.access
  if (isSafeMethod(route.method) && body !== 'none') fail('reads a body on a GET request')
  if (body === 'large-json' && routeClass !== 'admin') fail('uses the large body limit outside the admin API')
  if (routeClass === 'public' && access.kind !== 'public' && access.kind !== 'client') {
    fail('is public and takes neither public access nor a client key')
  }
  if (routeClass === 'server' && access.kind !== 'api_key') fail('is a server route without an API key scope')
  if (routeClass === 'admin' && access.kind !== 'public' && access.kind !== 'operator') {
    fail('is an admin route without operator or public access')
  }
  if (access.kind === 'client' && body === 'none') fail('takes a client key but reads no body')
  if (access.kind === 'operator' && access.apiKeyScope !== null && !isSafeMethod(route.method)) {
    fail('accepts an API key on a request that is not a GET')
  }
  return {
    method: route.method,
    path: route.path,
    routeClass,
    access,
    body,
    bodyLimit: bodyLimit(routeClass, body),
    before: route.before ?? null,
    handler: route.handler,
    module,
  }
}

export function resolveRoutes(modules: readonly ApiModule[]): ResolvedRoute[] {
  const resolved: ResolvedRoute[] = []
  const seen = new Set<string>()
  const names = new Set<string>()
  for (const module of modules) {
    if (names.has(module.name)) throw new RouteDefinitionError(`module ${module.name} is listed twice`)
    names.add(module.name)
    for (const route of module.routes) {
      const checked = checkRoute(route, module.name)
      const key = `${checked.method} ${shapeOf(checked.path)}`
      if (seen.has(key)) {
        throw new RouteDefinitionError(`route ${checked.method} ${checked.path} is defined twice`)
      }
      seen.add(key)
      resolved.push(checked)
    }
  }
  return resolved
}
