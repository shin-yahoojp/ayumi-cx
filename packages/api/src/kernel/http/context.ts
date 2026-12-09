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
  answerCookies: readonly string[]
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

// A cookie that the response carries also when the request ends in an error answer.
export function setAnswerCookie(c: ApiContext, cookie: string): void {
  c.set('answerCookies', [...c.get('answerCookies'), cookie])
}

export function withAnswerCookies(c: ApiContext, response: Response): Response {
  for (const cookie of c.get('answerCookies')) response.headers.append('Set-Cookie', cookie)
  return response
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
