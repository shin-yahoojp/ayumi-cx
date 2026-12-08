import { permissionSchema, type MetaResponse, type Permission, type SessionResponse } from '@ayumi-cx/core'
import type { PermissionRequirement } from './types.js'

export type SessionStatus = 'loading' | 'error' | 'signed_out' | 'pending_enrollment' | 'pending_mfa' | 'full'
export type SignedOutReason = 'signed_out' | 'expired' | 'idle'

export interface QuerySnapshot<T> {
  data: T | undefined
  error: unknown
  pending: boolean
}

export interface SessionView {
  status: SessionStatus
  meta: MetaResponse | null
  session: SessionResponse | null
  error: unknown
  signedOutReason: SignedOutReason | null
}

export function deriveSessionView(
  meta: QuerySnapshot<MetaResponse>,
  session: QuerySnapshot<SessionResponse | null>,
  reason: SignedOutReason | null,
): SessionView {
  const metaData = meta.data ?? null
  if (meta.error !== null && meta.error !== undefined && !metaData) {
    return { status: 'error', meta: null, session: null, error: meta.error, signedOutReason: null }
  }
  if (session.error !== null && session.error !== undefined && session.data === undefined) {
    return { status: 'error', meta: metaData, session: null, error: session.error, signedOutReason: null }
  }
  if (!metaData || session.data === undefined) {
    return { status: 'loading', meta: metaData, session: null, error: null, signedOutReason: null }
  }
  if (session.data === null) {
    return { status: 'signed_out', meta: metaData, session: null, error: null, signedOutReason: reason }
  }
  return {
    status: session.data.state,
    meta: metaData,
    session: session.data,
    error: null,
    signedOutReason: null,
  }
}

export function grantedPermissions(session: SessionResponse | null): ReadonlySet<Permission> {
  if (session?.state !== 'full') return new Set()
  return new Set(session.permissions.filter((permission) => permissionSchema.safeParse(permission).success))
}

export function satisfies(granted: ReadonlySet<Permission>, requirement: PermissionRequirement): boolean {
  if (requirement === null) return true
  if (typeof requirement === 'string') return granted.has(requirement)
  return requirement.every((permission) => granted.has(permission))
}

export const MIN_IDLE_CHECK_MS = 5_000
export const IDLE_CHECK_MARGIN_MS = 1_000
export const IDLE_RETRY_MS = 60_000
const MAX_TIMER_MS = 2_147_483_647

export function idleCheckDelay(expiresAt: string, now: number): number {
  const expires = Date.parse(expiresAt)
  if (!Number.isFinite(expires)) return MIN_IDLE_CHECK_MS
  return Math.min(MAX_TIMER_MS, Math.max(MIN_IDLE_CHECK_MS, expires - now + IDLE_CHECK_MARGIN_MS))
}
