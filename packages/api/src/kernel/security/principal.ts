import type { ApiKeyScope, Permission, Platform, Role, SessionState } from '@ayumi-cx/core'

export interface AnonymousPrincipal {
  readonly kind: 'anonymous'
}

export interface ClientPrincipal {
  readonly kind: 'client'
  readonly platform: Platform
  readonly origin: string | null
}

export interface ApiKeyPrincipal {
  readonly kind: 'api_key'
  readonly keyId: string
  readonly createdBy: string
  readonly scopes: readonly ApiKeyScope[]
  readonly recordUse?: () => Promise<void>
}

export interface OperatorPrincipal {
  readonly kind: 'operator'
  readonly operatorId: string
  readonly role: Role
  readonly permissions: readonly Permission[]
  readonly sessionId: string
  readonly state: SessionState
  readonly authenticatedAt: number | null
}

export type Principal = AnonymousPrincipal | ClientPrincipal | ApiKeyPrincipal | OperatorPrincipal

export const ANONYMOUS: AnonymousPrincipal = Object.freeze({ kind: 'anonymous' })
