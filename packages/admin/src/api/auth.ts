import {
  loginRequestSchema,
  loginResponseSchema,
  metaResponseSchema,
  reauthRequestSchema,
  reauthResponseSchema,
  sessionResponseSchema,
  ssoCallbackRequestSchema,
  ssoStartResponseSchema,
  type LoginRequest,
  type LoginResponse,
  type MetaResponse,
  type ReauthRequest,
  type ReauthResponse,
  type SessionResponse,
  type SsoCallbackRequest,
  type SsoStartResponse,
} from '@ayumi-cx/core'
import type { ApiClient } from './client.js'
import { isApiError } from './errors.js'

export const queryKeys = Object.freeze({
  meta: ['meta'] as const,
  session: ['auth', 'session'] as const,
})

export function fetchMeta(client: ApiClient, signal?: AbortSignal): Promise<MetaResponse> {
  return client.get('/meta', metaResponseSchema, { access: 'public', ...(signal ? { signal } : {}) })
}

export async function fetchSession(
  client: ApiClient,
  options: { signal?: AbortSignal; background?: boolean } = {},
): Promise<SessionResponse | null> {
  try {
    return await client.get('/auth/session', sessionResponseSchema, { ...options, access: 'public' })
  } catch (error) {
    if (isApiError(error) && error.status === 401) return null
    throw error
  }
}

export function login(client: ApiClient, body: LoginRequest): Promise<LoginResponse> {
  return client.post('/auth/login', body, loginResponseSchema, {
    access: 'public',
    bodySchema: loginRequestSchema,
  })
}

export function startSingleSignOn(client: ApiClient): Promise<SsoStartResponse> {
  return client.post('/auth/sso/start', undefined, ssoStartResponseSchema, { access: 'public' })
}

export function finishSingleSignOn(client: ApiClient, body: SsoCallbackRequest): Promise<LoginResponse> {
  return client.post('/auth/sso/callback', body, loginResponseSchema, {
    access: 'public',
    bodySchema: ssoCallbackRequestSchema,
  })
}

export function logout(client: ApiClient): Promise<void> {
  return client.requestNoContent('POST', '/auth/logout', { access: 'public' })
}

export function reauthenticate(client: ApiClient, body: ReauthRequest): Promise<ReauthResponse> {
  return client.post('/auth/reauth', body, reauthResponseSchema, {
    access: 'public',
    reauth: false,
    bodySchema: reauthRequestSchema,
  })
}
