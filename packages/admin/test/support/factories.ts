import {
  metaResponseSchema,
  permissionsOf,
  sessionResponseSchema,
  type MetaResponse,
  type Permission,
  type Role,
  type SessionResponse,
  type SessionState,
} from '@ayumi-cx/core'

export const TEST_CSRF_TOKEN = 'csrf-test-token-0123456789'
export const TEST_OPERATOR_ID = 'opr_01j9k2m3n4p5q6r7s8t9v0w1x2'
export const OTHER_OPERATOR_ID = 'opr_01j9k2m3n4p5q6r7s8t9v0w1x3'

export function isoAt(epochMs: number): string {
  return new Date(epochMs).toISOString()
}

export function makeMeta(overrides: Partial<MetaResponse> = {}): MetaResponse {
  return metaResponseSchema.parse({
    environment: 'prod',
    kind: 'production',
    version: '1.0.0',
    timezone: 'Asia/Tokyo',
    mfa: 'required',
    approval: 'required',
    singleSignOn: 'off',
    passwordSignIn: 'on',
    push: 'off',
    ...overrides,
  })
}

export interface SessionOptions {
  state?: SessionState
  role?: Role
  permissions?: readonly Permission[]
  operator?: Partial<SessionResponse['operator']>
  approvalMode?: SessionResponse['approvalMode']
  identityVerification?: SessionResponse['identityVerification']
  reauthUntil?: string
  expiresAt?: string
  now?: number
}

export function makeSession(options: SessionOptions = {}): SessionResponse {
  const state = options.state ?? 'full'
  const role = options.role ?? 'owner'
  const now = options.now ?? Date.now()
  const permissions = state === 'full' ? [...(options.permissions ?? permissionsOf(role))] : []
  return sessionResponseSchema.parse({
    state,
    csrfToken: TEST_CSRF_TOKEN,
    expiresAt: options.expiresAt ?? isoAt(now + 30 * 60_000),
    operator: {
      id: TEST_OPERATOR_ID,
      email: 'operator@example.com',
      displayName: 'Mika Operator',
      role,
      mfaEnrolled: true,
      secondFactors: { totp: true, passkeys: 0 },
      ...options.operator,
    },
    permissions,
    ...(options.reauthUntil ? { reauthUntil: options.reauthUntil } : {}),
    approvalMode: options.approvalMode ?? 'two_person',
    identityVerification: options.identityVerification ?? 'required',
    contentPolicy: { assetOrigins: [], linkSchemes: ['https', 'mailto'], allowHttpLinks: false },
    sanitizerPolicyVersion: 1,
  })
}
