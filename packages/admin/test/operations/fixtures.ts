import {
  apiKeySchema,
  auditEntrySchema,
  operatorSchema,
  settingsResponseSchema,
  type ApiKey,
  type AuditEntry,
  type Operator,
  type SettingsResponse,
} from '@ayumi-cx/core'
import type { QueryClient } from '@tanstack/react-query'
import { expect } from 'vitest'
import { OTHER_OPERATOR_ID, TEST_OPERATOR_ID } from '../support/index.js'

export const VALID_TOKEN = 'tok_abcdefghijklmnopqrstuvwxyz0123456789-_ABCDEFGH'
export const TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
export const OTPAUTH_URI = `otpauth://totp/Ayumi%20(prod):operator%40example.com?secret=${TOTP_SECRET}&issuer=Ayumi%20(prod)&algorithm=SHA1&digits=6&period=30`
export const RECOVERY_CODES = Array.from(
  { length: 10 },
  (_, index) => `RCVR${String(index).padStart(2, '0')}ABCDEFGHIJ`,
)
export const API_KEY_SECRET = `ayk_01j9k2m3n4p5q6r7s8t9v0w1x2_${'S'.repeat(43)}`

export const THIRD_OPERATOR_ID = 'opr_01j9k2m3n4p5q6r7s8t9v0w1x4'
export const FOURTH_OPERATOR_ID = 'opr_01j9k2m3n4p5q6r7s8t9v0w1x5'
export const FIFTH_OPERATOR_ID = 'opr_01j9k2m3n4p5q6r7s8t9v0w1x6'

export function inFuture(ms: number): string {
  return new Date(Date.now() + ms).toISOString()
}

export function operator(overrides: Partial<Operator> = {}): Operator {
  return operatorSchema.parse({
    id: OTHER_OPERATOR_ID,
    email: 'aiko@example.com',
    displayName: 'Aiko Editor',
    role: 'editor',
    status: 'active',
    mfaEnrolled: true,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    version: 3,
    ...overrides,
  })
}

export function team(): Operator[] {
  return [
    operator({
      id: TEST_OPERATOR_ID,
      email: 'operator@example.com',
      displayName: 'Mika Operator',
      role: 'owner',
      lastLoginAt: '2026-12-01T09:00:00.000Z',
    }),
    operator({
      credentialsIssuedBy: TEST_OPERATOR_ID,
      credentialsIssuedAt: '2026-11-20T10:00:00.000Z',
      invitedBy: TEST_OPERATOR_ID,
    }),
    operator({
      id: THIRD_OPERATOR_ID,
      email: 'ren@example.com',
      displayName: 'Ren Publisher',
      role: 'publisher',
    }),
    operator({
      id: FOURTH_OPERATOR_ID,
      email: 'sora@example.com',
      displayName: 'Sora Invited',
      role: 'viewer',
      status: 'invited',
      mfaEnrolled: false,
      invitedBy: TEST_OPERATOR_ID,
    }),
    operator({
      id: FIFTH_OPERATOR_ID,
      email: 'yuki@example.com',
      displayName: 'Yuki Disabled',
      role: 'analyst',
      status: 'disabled',
    }),
  ]
}

export function apiKey(overrides: Partial<ApiKey> = {}): ApiKey {
  return apiKeySchema.parse({
    id: 'key_01j9k2m3n4p5q6r7s8t9v0w1x2',
    name: 'Order server',
    scopes: ['events:write'],
    createdBy: TEST_OPERATOR_ID,
    createdAt: new Date(Date.now() - 86_400_000).toISOString(),
    expiresAt: inFuture(30 * 86_400_000),
    ...overrides,
  })
}

export function auditEntry(seq: number, overrides: Partial<AuditEntry> = {}): AuditEntry {
  return auditEntrySchema.parse({
    id: `aud_01j9k2m3n4p5q6r7s8t9v0w${String(seq).padStart(3, '0')}`,
    seq,
    at: '2026-12-01T09:00:00.000Z',
    actor: { type: 'operator', id: TEST_OPERATOR_ID, label: 'Mika Operator' },
    action: 'campaign.publish',
    target: { type: 'campaign', id: 'cmp_01j9k2m3n4p5q6r7s8t9v0w1x2', label: 'Spring banner' },
    outcome: 'success',
    requestId: `req_${seq}`,
    details: { revision: 2 },
    prevHash: '0'.repeat(64),
    hash: 'a'.repeat(64),
    ...overrides,
  })
}

export const WEB_INTEGRITY = `sha384-${'A'.repeat(64)}`

export function settings(overrides: Partial<SettingsResponse> = {}): SettingsResponse {
  return settingsResponseSchema.parse({
    environment: 'prod',
    kind: 'production',
    cloud: 'aws',
    region: 'ap-northeast-1',
    version: '1.0.0',
    publicUrl: 'http://localhost:3000',
    timezone: 'Asia/Tokyo',
    storage: 'dynamodb',
    mfa: 'required',
    approval: 'required',
    identityVerification: 'required',
    edge: 'none',
    liveFeed: 'on',
    retention: { eventDays: 90, profileDays: 395 },
    allowedOrigins: ['https://shop.example.com'],
    assetOrigins: [],
    linkSchemes: ['https', 'mailto'],
    allowHttpLinks: false,
    piiKeys: ['email'],
    piiPlainKeys: [],
    urlQueryAllowlist: ['utm_source'],
    urlPathRedact: [],
    clientKeys: {
      web: `ck_web_${'a'.repeat(32)}`,
      ios: `ck_ios_${'b'.repeat(32)}`,
    },
    webClient: {
      version: '1.0.0',
      url: 'http://localhost:3000/ayumi-1.0.0.js',
      integrity: WEB_INTEGRITY,
      aliasUrl: 'http://localhost:3000/ayumi.js',
    },
    push: { configured: false, tickMinutes: 1, dailyLimit: 50000, maxDevices: 200000 },
    ...overrides,
  })
}

export function expectCachesFree(queryClient: QueryClient, secrets: readonly string[]): void {
  const cached = JSON.stringify([
    queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data),
    queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state.data),
  ])
  for (const secret of secrets) expect(cached).not.toContain(secret)
}
