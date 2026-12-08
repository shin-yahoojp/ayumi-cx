import type { Context } from 'hono'
import type { ApiKeyPrincipal, ClientPrincipal, OperatorPrincipal, Principal } from '../security/principal.js'
import type { ClientAddress } from './address.js'
import { ApiError } from './errors.js'

export interface ApiBindings {
  socketAddress?: string
}

export type RouteClass = 'public' | 'server' | 'admin'

export interface ApiVariables {
  requestId: string
  route: string | null
  routeClass: RouteClass | null
  clientAddress: ClientAddress
  principal: Principal
  body: unknown
}

export interface ApiEnv {
  Bindings: ApiBindings
  Variables: ApiVariables
}

export type ApiContext = Context<ApiEnv>

export function getRequestId(c: ApiContext): string {
  return c.get('requestId')
}

export function getClientAddress(c: ApiContext): ClientAddress {
  return c.get('clientAddress')
}

export function getPrincipal(c: ApiContext): Principal {
  return c.get('principal')
}

export function getOperator(c: ApiContext): OperatorPrincipal {
  const principal = c.get('principal')
  if (principal.kind !== 'operator') throw new ApiError('forbidden')
  return principal
}

export function getApiKey(c: ApiContext): ApiKeyPrincipal {
  const principal = c.get('principal')
  if (principal.kind !== 'api_key') throw new ApiError('forbidden')
  return principal
}

export function getClient(c: ApiContext): ClientPrincipal {
  const principal = c.get('principal')
  if (principal.kind !== 'client') throw new ApiError('forbidden')
  return principal
}
