import type { Permission } from '@ayumi-cx/core'
import { apiError, matchPath, type FakeApi, type FakeMethod } from '../support/index.js'

export type EndpointAccess = 'public' | 'any' | readonly Permission[]

export interface SpecEndpoint {
  method: FakeMethod
  path: string
  access: EndpointAccess
}

const p = (...permissions: Permission[]): readonly Permission[] => permissions

// SPEC §12.4, permission column (withdraw: the kernel checks campaign:read, §7.9 decides the rest).
export const SPEC_ENDPOINTS: readonly SpecEndpoint[] = [
  { method: 'GET', path: '/meta', access: 'public' },
  { method: 'POST', path: '/auth/login', access: 'public' },
  { method: 'GET', path: '/auth/session', access: 'any' },
  { method: 'POST', path: '/auth/mfa/verify', access: 'any' },
  { method: 'POST', path: '/auth/mfa/enroll', access: 'any' },
  { method: 'POST', path: '/auth/mfa/confirm', access: 'any' },
  { method: 'POST', path: '/auth/mfa/recovery-codes', access: 'any' },
  { method: 'POST', path: '/auth/mfa/disable', access: 'any' },
  { method: 'DELETE', path: '/auth/mfa/totp', access: 'any' },
  { method: 'POST', path: '/auth/passkeys/registration-options', access: 'any' },
  { method: 'POST', path: '/auth/passkeys', access: 'any' },
  { method: 'GET', path: '/auth/passkeys', access: 'any' },
  { method: 'DELETE', path: '/auth/passkeys/:id', access: 'any' },
  { method: 'POST', path: '/auth/passkeys/authentication-options', access: 'any' },
  { method: 'POST', path: '/auth/reauth', access: 'any' },
  { method: 'POST', path: '/auth/password', access: 'any' },
  { method: 'GET', path: '/auth/sessions', access: 'any' },
  { method: 'DELETE', path: '/auth/sessions/:id', access: 'any' },
  { method: 'POST', path: '/auth/logout', access: 'any' },
  { method: 'POST', path: '/auth/token/inspect', access: 'public' },
  { method: 'POST', path: '/auth/token/redeem', access: 'public' },
  { method: 'GET', path: '/campaigns', access: p('campaign:read') },
  { method: 'POST', path: '/campaigns', access: p('campaign:write') },
  { method: 'GET', path: '/campaigns/:id', access: p('campaign:read') },
  { method: 'GET', path: '/campaigns/:id/live', access: p('campaign:read') },
  { method: 'PUT', path: '/campaigns/:id', access: p('campaign:write') },
  { method: 'POST', path: '/campaigns/:id/duplicate', access: p('campaign:write') },
  { method: 'POST', path: '/campaigns/:id/submit', access: p('campaign:submit') },
  { method: 'POST', path: '/campaigns/:id/withdraw', access: p('campaign:read') },
  { method: 'POST', path: '/campaigns/:id/approve', access: p('campaign:approve') },
  { method: 'POST', path: '/campaigns/:id/reject', access: p('campaign:approve') },
  { method: 'POST', path: '/campaigns/:id/publish', access: p('campaign:publish') },
  { method: 'POST', path: '/campaigns/:id/pause', access: p('campaign:publish') },
  { method: 'POST', path: '/campaigns/:id/archive', access: p('campaign:archive') },
  { method: 'POST', path: '/campaigns/:id/preview', access: p('campaign:preview') },
  { method: 'POST', path: '/campaigns/:id/explain', access: p('campaign:read', 'profile:read') },
  { method: 'GET', path: '/push-campaigns', access: p('campaign:read') },
  { method: 'POST', path: '/push-campaigns', access: p('campaign:write') },
  { method: 'GET', path: '/push-campaigns/:id', access: p('campaign:read') },
  { method: 'PUT', path: '/push-campaigns/:id', access: p('campaign:write') },
  { method: 'POST', path: '/push-campaigns/:id/duplicate', access: p('campaign:write') },
  { method: 'POST', path: '/push-campaigns/:id/submit', access: p('campaign:submit') },
  { method: 'POST', path: '/push-campaigns/:id/withdraw', access: p('campaign:read') },
  { method: 'POST', path: '/push-campaigns/:id/approve', access: p('campaign:approve') },
  { method: 'POST', path: '/push-campaigns/:id/reject', access: p('campaign:approve') },
  { method: 'POST', path: '/push-campaigns/:id/publish', access: p('campaign:publish') },
  { method: 'POST', path: '/push-campaigns/:id/cancel', access: p('campaign:publish') },
  { method: 'POST', path: '/push-campaigns/:id/stop', access: p('campaign:publish') },
  { method: 'POST', path: '/push-campaigns/:id/archive', access: p('campaign:archive') },
  { method: 'POST', path: '/push-campaigns/:id/test', access: p('campaign:publish') },
  { method: 'GET', path: '/push-campaigns/:id/tests', access: p('campaign:read') },
  { method: 'GET', path: '/analytics/push-campaigns/:id', access: p('analytics:read') },
  { method: 'GET', path: '/push/status', access: p('settings:read') },
  { method: 'GET', path: '/export/status', access: p('settings:read') },
  { method: 'GET', path: '/email', access: p('campaign:read') },
  { method: 'POST', path: '/email', access: p('campaign:write') },
  { method: 'POST', path: '/email/:id/approve', access: p('campaign:publish') },
  { method: 'GET', path: '/images', access: p('campaign:read') },
  { method: 'POST', path: '/images', access: p('campaign:write') },
  { method: 'DELETE', path: '/images/:id', access: p('campaign:write') },
  { method: 'GET', path: '/segments', access: p('segment:read') },
  { method: 'POST', path: '/segments', access: p('segment:write') },
  { method: 'GET', path: '/segments/:id', access: p('segment:read') },
  { method: 'PUT', path: '/segments/:id', access: p('segment:write') },
  { method: 'DELETE', path: '/segments/:id', access: p('segment:write') },
  { method: 'GET', path: '/event-names', access: p('segment:read') },
  { method: 'DELETE', path: '/event-names/:name', access: p('segment:write') },
  { method: 'GET', path: '/analytics/overview', access: p('analytics:read') },
  { method: 'GET', path: '/analytics/campaigns', access: p('analytics:read') },
  { method: 'GET', path: '/analytics/campaigns/:id', access: p('analytics:read') },
  { method: 'POST', path: '/feed/watch', access: p('event:read') },
  { method: 'GET', path: '/feed', access: p('event:read') },
  { method: 'POST', path: '/profiles/lookup', access: p('profile:read') },
  { method: 'POST', path: '/profiles/events', access: p('profile:read') },
  { method: 'POST', path: '/profiles/export', access: p('profile:export') },
  { method: 'POST', path: '/profiles/erase', access: p('profile:erase') },
  { method: 'GET', path: '/operators', access: p('operator:read') },
  { method: 'POST', path: '/operators/invitations', access: p('operator:manage') },
  { method: 'DELETE', path: '/operators/:id/invitation', access: p('operator:manage') },
  { method: 'PATCH', path: '/operators/:id', access: p('operator:manage') },
  { method: 'POST', path: '/operators/:id/reset-credentials', access: p('operator:manage') },
  { method: 'GET', path: '/api-keys', access: p('apikey:manage') },
  { method: 'POST', path: '/api-keys', access: p('apikey:manage') },
  { method: 'DELETE', path: '/api-keys/:id', access: p('apikey:manage') },
  { method: 'GET', path: '/audit-logs', access: p('audit:read') },
  { method: 'GET', path: '/audit-logs/verify', access: p('audit:read') },
  { method: 'GET', path: '/settings', access: p('settings:read') },
  { method: 'GET', path: '/installation', access: p('settings:read') },
  { method: 'POST', path: '/export', access: p('campaign:read', 'segment:read') },
  { method: 'POST', path: '/import', access: p('campaign:write', 'segment:write') },
]

const BUILT_IN = new Set(['GET /meta', 'GET /auth/session', 'POST /auth/logout'])

export function endpointOf(method: string, path: string): SpecEndpoint | null {
  const exact = SPEC_ENDPOINTS.find((endpoint) => endpoint.method === method && endpoint.path === path)
  if (exact) return exact
  return (
    SPEC_ENDPOINTS.find(
      (endpoint) => endpoint.method === method && matchPath(endpoint.path, path) !== null,
    ) ?? null
  )
}

export function answerEverythingWithNotFound(api: FakeApi): void {
  for (const endpoint of SPEC_ENDPOINTS) {
    if (BUILT_IN.has(`${endpoint.method} ${endpoint.path}`)) continue
    api.on(endpoint.method, endpoint.path, apiError(404, 'not_found'))
  }
}

export function isAllowed(access: EndpointAccess, held: ReadonlySet<Permission>): boolean {
  if (access === 'public' || access === 'any') return true
  return access.every((permission) => held.has(permission))
}
