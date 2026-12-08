import type { ApiKeyScope, Role, SessionState } from '@ayumi-cx/core'

export interface SessionContext {
  readonly background: boolean
}

export interface AuthenticatedSession {
  readonly sessionId: string
  readonly operatorId: string
  readonly role: Role
  readonly state: SessionState
  readonly authenticatedAt: number | null
}

export interface SessionAuthenticator {
  authenticate(token: string, context: SessionContext): Promise<AuthenticatedSession | null>
}

export interface AuthenticatedApiKey {
  readonly keyId: string
  readonly createdBy: string
  readonly scopes: readonly ApiKeyScope[]
  readonly recordUse?: () => Promise<void>
}

export interface ApiKeyAuthenticator {
  authenticate(secret: string): Promise<AuthenticatedApiKey | null>
}

export interface Authenticators {
  readonly session: SessionAuthenticator
  readonly apiKey: ApiKeyAuthenticator
}
