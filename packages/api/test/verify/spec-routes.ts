import type { ApiKeyScope, Permission, SessionState } from '@ayumi-cx/core'

export type Credential = 'none' | 'client_key' | 'api_key' | 'operator'

export interface SpecRoute {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  readonly path: string
  readonly credential: Credential
  readonly permissions: readonly Permission[]
  readonly states: readonly SessionState[]
  readonly reauth: boolean
  readonly scope: ApiKeyScope | null
}

const FULL: readonly SessionState[] = ['full']
const EVERY_STATE: readonly SessionState[] = ['pending_enrollment', 'pending_mfa', 'full']

interface Extras {
  states?: readonly SessionState[]
  reauth?: boolean
  scope?: ApiKeyScope
}

function open(method: SpecRoute['method'], path: string, credential: 'none' | 'client_key'): SpecRoute {
  return { method, path, credential, permissions: [], states: [], reauth: false, scope: null }
}

function admin(
  method: SpecRoute['method'],
  path: string,
  permissions: readonly Permission[],
  extras: Extras = {},
): SpecRoute {
  return {
    method,
    path: `/v1/admin${path}`,
    credential: 'operator',
    permissions,
    states: extras.states ?? FULL,
    reauth: extras.reauth === true,
    scope: extras.scope ?? null,
  }
}

const REAUTH = { reauth: true } as const

// SPEC 12.2 to 12.6, row by row and in the order of the tables.
export const SPEC_ROUTES: readonly SpecRoute[] = [
  open('GET', '/v1/health', 'none'),
  open('POST', '/v1/events', 'client_key'),
  open('POST', '/v1/decide', 'client_key'),
  open('POST', '/v1/push/devices', 'client_key'),
  {
    method: 'POST',
    path: '/v1/server/events',
    credential: 'api_key',
    permissions: [],
    states: [],
    reauth: false,
    scope: 'events:write',
  },
  {
    method: 'POST',
    path: '/v1/server/segments/match',
    credential: 'api_key',
    permissions: [],
    states: [],
    reauth: false,
    scope: 'segment:match',
  },

  open('POST', '/v1/email/unsubscribe', 'none'),
  {
    method: 'POST',
    path: '/v1/server/email/contacts',
    credential: 'api_key',
    permissions: [],
    states: [],
    reauth: false,
    scope: 'email:write',
  },
  admin('GET', '/email', ['campaign:read']),
  admin('POST', '/email', ['campaign:write']),
  admin('POST', '/email/:id/approve', ['campaign:publish'], REAUTH),
  open('GET', '/v1/admin/meta', 'none'),
  open('POST', '/v1/admin/auth/login', 'none'),
  open('POST', '/v1/admin/auth/sso/start', 'none'),
  open('POST', '/v1/admin/auth/sso/callback', 'none'),
  admin('GET', '/auth/session', [], { states: EVERY_STATE }),
  admin('POST', '/auth/mfa/verify', [], { states: ['pending_mfa'] }),
  admin('POST', '/auth/mfa/enroll', [], { states: ['pending_enrollment', 'full'], reauth: true }),
  admin('POST', '/auth/mfa/confirm', [], { states: ['pending_enrollment', 'full'], reauth: true }),
  admin('POST', '/auth/mfa/recovery-codes', [], REAUTH),
  admin('POST', '/auth/mfa/disable', [], REAUTH),
  admin('DELETE', '/auth/mfa/totp', [], REAUTH),
  admin('POST', '/auth/passkeys/registration-options', [], {
    states: ['pending_enrollment', 'full'],
    reauth: true,
  }),
  admin('POST', '/auth/passkeys', [], { states: ['pending_enrollment', 'full'], reauth: true }),
  admin('GET', '/auth/passkeys', []),
  admin('DELETE', '/auth/passkeys/:id', [], REAUTH),
  admin('POST', '/auth/passkeys/authentication-options', [], { states: ['pending_mfa', 'full'] }),
  admin('POST', '/auth/reauth', []),
  admin('POST', '/auth/password', [], REAUTH),
  admin('GET', '/auth/sessions', []),
  admin('DELETE', '/auth/sessions/:id', []),
  admin('POST', '/auth/logout', [], { states: EVERY_STATE }),
  open('POST', '/v1/admin/auth/token/inspect', 'none'),
  open('POST', '/v1/admin/auth/token/redeem', 'none'),

  admin('GET', '/campaigns', ['campaign:read'], { scope: 'campaign:read' }),
  admin('POST', '/campaigns', ['campaign:write']),
  admin('GET', '/campaigns/:id', ['campaign:read'], { scope: 'campaign:read' }),
  admin('GET', '/campaigns/:id/live', ['campaign:read'], { scope: 'campaign:read' }),
  admin('PUT', '/campaigns/:id', ['campaign:write']),
  admin('POST', '/campaigns/:id/duplicate', ['campaign:write']),
  admin('POST', '/campaigns/:id/submit', ['campaign:submit']),
  // 7.9: the submitter or an approver; every role that can submit or approve holds campaign:read.
  admin('POST', '/campaigns/:id/withdraw', ['campaign:read']),
  admin('POST', '/campaigns/:id/approve', ['campaign:approve']),
  admin('POST', '/campaigns/:id/reject', ['campaign:approve']),
  admin('POST', '/campaigns/:id/publish', ['campaign:publish']),
  admin('POST', '/campaigns/:id/pause', ['campaign:publish']),
  admin('POST', '/campaigns/:id/archive', ['campaign:archive']),
  admin('POST', '/campaigns/:id/preview', ['campaign:preview']),
  admin('POST', '/campaigns/:id/explain', ['campaign:read', 'profile:read']),

  admin('GET', '/push-campaigns', ['campaign:read']),
  admin('POST', '/push-campaigns', ['campaign:write']),
  admin('GET', '/push-campaigns/:id', ['campaign:read']),
  admin('PUT', '/push-campaigns/:id', ['campaign:write']),
  admin('POST', '/push-campaigns/:id/duplicate', ['campaign:write']),
  admin('POST', '/push-campaigns/:id/submit', ['campaign:submit']),
  admin('POST', '/push-campaigns/:id/withdraw', ['campaign:read']),
  admin('POST', '/push-campaigns/:id/approve', ['campaign:approve']),
  admin('POST', '/push-campaigns/:id/reject', ['campaign:approve']),
  admin('POST', '/push-campaigns/:id/publish', ['campaign:publish']),
  admin('POST', '/push-campaigns/:id/cancel', ['campaign:publish']),
  admin('POST', '/push-campaigns/:id/stop', ['campaign:publish']),
  admin('POST', '/push-campaigns/:id/archive', ['campaign:archive']),
  admin('POST', '/push-campaigns/:id/test', ['campaign:publish']),
  admin('GET', '/push-campaigns/:id/tests', ['campaign:read']),
  admin('GET', '/analytics/push-campaigns/:id', ['analytics:read']),
  admin('GET', '/push/status', ['settings:read']),
  admin('GET', '/export/status', ['settings:read']),

  admin('GET', '/segments', ['segment:read'], { scope: 'segment:read' }),
  admin('POST', '/segments', ['segment:write']),
  admin('GET', '/segments/:id', ['segment:read'], { scope: 'segment:read' }),
  admin('PUT', '/segments/:id', ['segment:write']),
  admin('DELETE', '/segments/:id', ['segment:write']),
  admin('GET', '/event-names', ['segment:read'], { scope: 'segment:read' }),
  admin('DELETE', '/event-names/:name', ['segment:write']),

  admin('GET', '/analytics/overview', ['analytics:read'], { scope: 'analytics:read' }),
  admin('GET', '/analytics/campaigns', ['analytics:read'], { scope: 'analytics:read' }),
  admin('GET', '/analytics/campaigns/:id', ['analytics:read'], { scope: 'analytics:read' }),
  admin('POST', '/feed/watch', ['event:read']),
  admin('GET', '/feed', ['event:read']),
  admin('POST', '/profiles/lookup', ['profile:read']),
  admin('POST', '/profiles/events', ['profile:read']),
  admin('POST', '/profiles/export', ['profile:export'], REAUTH),
  admin('POST', '/profiles/erase', ['profile:erase'], REAUTH),

  admin('GET', '/operators', ['operator:read']),
  admin('POST', '/operators/invitations', ['operator:manage'], REAUTH),
  admin('DELETE', '/operators/:id/invitation', ['operator:manage']),
  admin('PATCH', '/operators/:id', ['operator:manage'], REAUTH),
  admin('POST', '/operators/:id/reset-credentials', ['operator:manage'], REAUTH),
  admin('GET', '/api-keys', ['apikey:manage']),
  admin('POST', '/api-keys', ['apikey:manage'], REAUTH),
  admin('DELETE', '/api-keys/:id', ['apikey:manage']),
  admin('GET', '/audit-logs', ['audit:read']),
  admin('GET', '/audit-logs/verify', ['audit:read']),
  admin('GET', '/settings', ['settings:read']),
  admin('GET', '/installation', ['settings:read']),
  admin('POST', '/export', ['campaign:read', 'segment:read']),
  admin('POST', '/import', ['campaign:write', 'segment:write']),
  admin('GET', '/images', ['campaign:read']),
  admin('POST', '/images', ['campaign:write']),
  admin('DELETE', '/images/:id', ['campaign:write']),
]

const SAMPLE_IMAGE_ID = 'a'.repeat(64)

const SAMPLE_ULID = '01JAYUM1TESTR0UTEPARAM0000'

const PARAMETER_PREFIX: readonly (readonly [string, string])[] = [
  ['/campaigns/:id', 'cmp'],
  ['/segments/:id', 'seg'],
  ['/operators/:id', 'opr'],
  ['/api-keys/:id', 'key'],
  ['/auth/sessions/:id', 'ses'],
]

export function concretePath(path: string): string {
  if (path.includes('/images/:id')) return path.replace(':id', SAMPLE_IMAGE_ID)
  const prefix = PARAMETER_PREFIX.find(([fragment]) => path.includes(fragment))?.[1] ?? 'cmp'
  return path.replace(':id', `${prefix}_${SAMPLE_ULID}`).replace(':name', 'sample_event')
}

export function routeKey(route: Pick<SpecRoute, 'method' | 'path'>): string {
  return `${route.method} ${route.path}`
}
