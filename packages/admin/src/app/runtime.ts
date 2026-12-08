import { QueryClient } from '@tanstack/react-query'
import { createApiClient, isApiError, type ApiClient, type ApiError } from '../api/index.js'

type Listener<T> = ((value: T) => void) | null

export class SessionBridge {
  private csrfToken: string | null = null
  private reauthHandler: (() => Promise<boolean>) | null = null
  private sessionEnded: Listener<ApiError> = null
  private stateChanged: Listener<ApiError> = null

  getCsrfToken(): string | null {
    return this.csrfToken
  }

  setCsrfToken(token: string | null): void {
    this.csrfToken = token
  }

  setReauthHandler(handler: (() => Promise<boolean>) | null): void {
    this.reauthHandler = handler
  }

  requestReauth(): Promise<boolean> {
    return this.reauthHandler ? this.reauthHandler() : Promise.resolve(false)
  }

  setSessionListeners(ended: Listener<ApiError>, changed: Listener<ApiError>): void {
    this.sessionEnded = ended
    this.stateChanged = changed
  }

  notifySessionEnded(error: ApiError): void {
    this.sessionEnded?.(error)
  }

  notifyStateChanged(error: ApiError): void {
    this.stateChanged?.(error)
  }
}

export interface ConsoleRuntime {
  bridge: SessionBridge
  client: ApiClient
  queryClient: QueryClient
}

const MAX_QUERY_RETRIES = 2

export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_QUERY_RETRIES) return false
  if (!isApiError(error)) return false
  return error.status === 0 || error.status === 503
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetry,
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
      mutations: { retry: false },
    },
  })
}

export function createConsoleRuntime(
  options: { fetch?: typeof fetch; queryClient?: QueryClient } = {},
): ConsoleRuntime {
  const bridge = new SessionBridge()
  const client = createApiClient({
    ...(options.fetch ? { fetch: options.fetch } : {}),
    getCsrfToken: () => bridge.getCsrfToken(),
    onSessionEnded: (error) => {
      bridge.notifySessionEnded(error)
    },
    onSessionStateChanged: (error) => {
      bridge.notifyStateChanged(error)
    },
    requestReauth: () => bridge.requestReauth(),
  })
  return { bridge, client, queryClient: options.queryClient ?? createQueryClient() }
}
