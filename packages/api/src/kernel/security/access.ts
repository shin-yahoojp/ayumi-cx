import { API_KEY_SCOPES, PERMISSIONS } from '@ayumi-cx/core'
import type { ApiKeyScope, Permission, SessionState } from '@ayumi-cx/core'

export const SESSION_STATES: readonly SessionState[] = ['pending_enrollment', 'pending_mfa', 'full']
export const REAUTH_WINDOW_MS = 600_000

export interface PublicAccess {
  readonly kind: 'public'
}

export interface ClientKeyAccess {
  readonly kind: 'client'
}

export interface ApiKeyAccess {
  readonly kind: 'api_key'
  readonly scope: ApiKeyScope
}

export interface OperatorAccess {
  readonly kind: 'operator'
  readonly permissions: readonly Permission[]
  readonly states: readonly SessionState[]
  readonly reauth: boolean
  readonly apiKeyScope: ApiKeyScope | null
}

export type AccessPolicy = PublicAccess | ClientKeyAccess | ApiKeyAccess | OperatorAccess

export interface OperatorAccessOptions {
  states?: readonly SessionState[]
  reauth?: boolean
  apiKey?: boolean
}

export class AccessPolicyError extends Error {
  override readonly name = 'AccessPolicyError'
}

function isScope(value: string): value is ApiKeyScope {
  return (API_KEY_SCOPES as readonly string[]).includes(value)
}

export function publicAccess(): PublicAccess {
  return Object.freeze({ kind: 'public' })
}

export function requireClientKey(): ClientKeyAccess {
  return Object.freeze({ kind: 'client' })
}

export function requireApiKey(scope: ApiKeyScope): ApiKeyAccess {
  if (!isScope(scope)) throw new AccessPolicyError('the scope is not an API key scope')
  return Object.freeze({ kind: 'api_key', scope })
}

function normalizeStates(states: readonly SessionState[] | undefined): readonly SessionState[] {
  if (states === undefined) return Object.freeze<SessionState[]>(['full'])
  const unique = SESSION_STATES.filter((state) => states.includes(state))
  if (unique.length === 0 || states.some((state) => !SESSION_STATES.includes(state))) {
    throw new AccessPolicyError('the session states of a route are a non-empty list of known states')
  }
  return Object.freeze(unique)
}

export type RequiredPermission = Permission | readonly Permission[] | 'any'

function normalizePermissions(required: RequiredPermission): readonly Permission[] {
  if (required === 'any') return Object.freeze<Permission[]>([])
  const list = typeof required === 'string' ? [required] : [...required]
  if (
    list.length === 0 ||
    list.some((permission) => !(PERMISSIONS as readonly string[]).includes(permission))
  ) {
    throw new AccessPolicyError('the permissions of a route are taken from the catalogue')
  }
  return Object.freeze([...new Set(list)])
}

export function requireOperator(
  required: RequiredPermission,
  options: OperatorAccessOptions = {},
): OperatorAccess {
  const permissions = normalizePermissions(required)
  const states = normalizeStates(options.states)
  if (permissions.length > 0 && states.some((state) => state !== 'full')) {
    throw new AccessPolicyError('a permission can be required only of a full session')
  }
  let apiKeyScope: ApiKeyScope | null = null
  if (options.apiKey === true) {
    const [only] = permissions
    if (permissions.length !== 1 || only === undefined || !isScope(only) || options.reauth === true) {
      throw new AccessPolicyError('an API key is accepted only for one read permission that is also a scope')
    }
    apiKeyScope = only
  }
  return Object.freeze({
    kind: 'operator',
    permissions,
    states,
    reauth: options.reauth === true,
    apiKeyScope,
  })
}
