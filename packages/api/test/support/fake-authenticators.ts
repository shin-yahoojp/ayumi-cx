import type {
  AuthenticatedApiKey,
  AuthenticatedSession,
  Authenticators,
  SessionContext,
} from '../../src/kernel/security/authenticators.js'

export interface SessionCall {
  readonly token: string
  readonly background: boolean
}

export interface FakeAuthenticators extends Authenticators {
  readonly sessions: Map<string, AuthenticatedSession>
  readonly apiKeys: Map<string, AuthenticatedApiKey>
  readonly sessionCalls: SessionCall[]
  readonly apiKeyCalls: string[]
  failWith(error: Error | null): void
}

export function createFakeAuthenticators(): FakeAuthenticators {
  const sessions = new Map<string, AuthenticatedSession>()
  const apiKeys = new Map<string, AuthenticatedApiKey>()
  const sessionCalls: SessionCall[] = []
  const apiKeyCalls: string[] = []
  let failure: Error | null = null

  return {
    sessions,
    apiKeys,
    sessionCalls,
    apiKeyCalls,
    failWith(error: Error | null): void {
      failure = error
    },
    session: {
      authenticate(token: string, context: SessionContext): Promise<AuthenticatedSession | null> {
        sessionCalls.push({ token, background: context.background })
        if (failure !== null) return Promise.reject(failure)
        return Promise.resolve(sessions.get(token) ?? null)
      },
    },
    apiKey: {
      authenticate(secret: string): Promise<AuthenticatedApiKey | null> {
        apiKeyCalls.push(secret)
        if (failure !== null) return Promise.reject(failure)
        return Promise.resolve(apiKeys.get(secret) ?? null)
      },
    },
  }
}
