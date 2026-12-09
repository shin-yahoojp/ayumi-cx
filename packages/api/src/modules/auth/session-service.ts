import { hashSecretToken } from '@ayumi-cx/core'
import type { SessionState } from '@ayumi-cx/core'
import { ApiError } from '../../kernel/http/errors.js'
import { createId, createSecretToken } from '../../kernel/ports/random.js'
import type { AuthenticatedSession, SessionAuthenticator } from '../../kernel/security/authenticators.js'
import { isConflict } from '../../storage/documents.js'
import type { StoredOperator } from '../../storage/operators.js'
import type { SessionChallenge, SessionIndexEntry, SessionRecord } from '../../storage/sessions.js'
import type { ModuleDeps } from '../deps.js'
import { hasSecondFactor, isIssuedAfterCutoff, issuedAfterCutoff } from './operator-state.js'
import { SESSION_FAILURE_LIMIT } from './throttle.js'

export const PENDING_SESSION_MS = 600_000
export const IDLE_TIMEOUT_MS = 1_800_000
export const ABSOLUTE_LIFETIME_MS = 43_200_000
export const TOUCH_INTERVAL_MS = 60_000
export const MAX_FULL_SESSIONS = 10
export const MAX_PENDING_SESSIONS = 3
const WRITE_ATTEMPTS = 5

export interface CurrentSession {
  readonly tokenHash: string
  readonly record: SessionRecord
  readonly version: number
}

export interface IssuedSession {
  readonly token: string
  readonly tokenHash: string
  readonly record: SessionRecord
}

export interface ReissueOptions {
  readonly state?: SessionState
  readonly authenticatedAt?: number
  readonly basisMs: number
  readonly exact?: boolean
}

export interface ReservedAttempt extends CurrentSession {
  readonly challenge: SessionChallenge | null
}

export interface OpenOptions {
  readonly recentlyAuthenticated?: boolean
}

export interface SessionService {
  readonly authenticator: SessionAuthenticator
  read(token: string | null, sessionId: string): Promise<CurrentSession | null>
  open(
    stored: StoredOperator,
    state: SessionState,
    basisMs: number,
    options?: OpenOptions,
  ): Promise<IssuedSession>
  reissue(current: CurrentSession, stored: StoredOperator, options: ReissueOptions): Promise<IssuedSession>
  reserveAttempt(current: CurrentSession): Promise<ReservedAttempt | null>
  takeChallenge(current: CurrentSession): Promise<ReservedAttempt | null>
  storeChallenge(current: CurrentSession, challenge: SessionChallenge): Promise<void>
  live(operatorId: string): Promise<SessionIndexEntry[]>
  revoke(operatorId: string, sessionId: string): Promise<boolean>
  revokeAll(operatorId: string, exceptSessionId?: string): Promise<number>
}

export function sessionExpiry(record: SessionRecord): number {
  if (record.state !== 'full') return record.absoluteExpiresAt
  return Math.min(record.lastSeenAt + IDLE_TIMEOUT_MS, record.absoluteExpiresAt)
}

function withoutChallenge(record: SessionRecord): SessionRecord {
  const { challenge: _challenge, ...rest } = record
  return rest
}

function isPending(state: SessionState): boolean {
  return state !== 'full'
}

function stateMatchesOperator(state: SessionState, stored: StoredOperator, mfaRequired: boolean): boolean {
  const enrolled = stored.operator.mfaEnrolled && hasSecondFactor(stored.credentials)
  if (state === 'pending_mfa') return enrolled
  if (state === 'pending_enrollment') return !enrolled
  return enrolled || !mfaRequired
}

export function createSessionService(
  deps: Pick<ModuleDeps, 'repositories' | 'clock' | 'random' | 'config'>,
  beforeAuthentication: () => Promise<void>,
): SessionService {
  const { clock, random, config } = deps
  const { sessions, operators } = deps.repositories

  async function live(operatorId: string): Promise<SessionIndexEntry[]> {
    const now = clock.now()
    return (await sessions.listByOperator(operatorId)).filter((entry) => entry.expiresAt > now)
  }

  async function makeRoom(operatorId: string, state: SessionState, exceptSessionId?: string): Promise<void> {
    const pending = isPending(state)
    const limit = pending ? MAX_PENDING_SESSIONS : MAX_FULL_SESSIONS
    const sameKind = (await live(operatorId))
      .filter((entry) => entry.sessionId !== exceptSessionId && isPending(entry.state) === pending)
      .sort((a, b) => a.createdAt - b.createdAt || (a.sessionId < b.sessionId ? -1 : 1))
    const surplus = sameKind.slice(0, Math.max(0, sameKind.length - limit + 1))
    for (const entry of surplus) await sessions.revoke(operatorId, entry.sessionId)
  }

  async function newToken(): Promise<{ token: string; tokenHash: string }> {
    const token = createSecretToken(random)
    const tokenHash = await hashSecretToken(token)
    if (tokenHash === null) throw new TypeError('a new session token could not be hashed')
    return { token, tokenHash }
  }

  async function touch(current: CurrentSession, now: number): Promise<boolean> {
    const record = { ...current.record, lastSeenAt: now }
    try {
      await sessions.touch(current.tokenHash, record, sessionExpiry(record), { ifVersion: current.version })
      return true
    } catch (error) {
      if (!isConflict(error)) throw error
      return (await sessions.find(current.tokenHash)) !== null
    }
  }

  async function authenticate(
    token: string,
    context: { readonly background: boolean },
  ): Promise<AuthenticatedSession | null> {
    await beforeAuthentication()
    const tokenHash = await hashSecretToken(token)
    if (tokenHash === null) return null
    const found = await sessions.find(tokenHash)
    if (found === null) return null
    const record = found.value
    const now = clock.now()
    if (now >= sessionExpiry(record)) return null
    const stored = await operators.get(record.operatorId)
    if (stored === null || stored.operator.status !== 'active') return null
    if (!isIssuedAfterCutoff(stored.credentials, record.tokenIssuedAt)) return null
    if (!stateMatchesOperator(record.state, stored, config.mfa === 'required')) return null
    const idle =
      record.state === 'full' && !context.background && now - record.lastSeenAt >= TOUCH_INTERVAL_MS
    if (idle && !(await touch({ tokenHash, record, version: found.version }, now))) return null
    return {
      sessionId: record.sessionId,
      operatorId: record.operatorId,
      role: stored.operator.role,
      state: record.state,
      authenticatedAt: record.state === 'full' ? record.authenticatedAt : null,
    }
  }

  async function reread(current: CurrentSession): Promise<CurrentSession | null> {
    const found = await sessions.find(current.tokenHash)
    if (found === null || found.value.sessionId !== current.record.sessionId) return null
    return { tokenHash: current.tokenHash, record: found.value, version: found.version }
  }

  async function writeAttempt(base: CurrentSession, record: SessionRecord): Promise<ReservedAttempt | null> {
    try {
      const version = await sessions.touch(base.tokenHash, record, sessionExpiry(record), {
        ifVersion: base.version,
      })
      return { tokenHash: base.tokenHash, record, version, challenge: base.record.challenge ?? null }
    } catch (error) {
      if (!isConflict(error)) throw error
      return null
    }
  }

  async function rotateFrom(
    current: CurrentSession,
    stored: StoredOperator,
    options: ReissueOptions,
  ): Promise<IssuedSession | null> {
    const now = clock.now()
    const previous = current.record
    const state = options.state ?? previous.state
    const promoted = state === 'full' && previous.state !== 'full'
    if (promoted) await makeRoom(previous.operatorId, 'full', previous.sessionId)
    const record: SessionRecord = {
      ...withoutChallenge(previous),
      state,
      tokenIssuedAt: issuedAfterCutoff(stored.credentials, options.basisMs),
      lastSeenAt: now,
      absoluteExpiresAt: promoted ? previous.createdAt + ABSOLUTE_LIFETIME_MS : previous.absoluteExpiresAt,
      authenticatedAt: options.authenticatedAt ?? previous.authenticatedAt,
      failures: 0,
    }
    const { token, tokenHash } = await newToken()
    try {
      await sessions.rotate(current, tokenHash, record, sessionExpiry(record))
    } catch (error) {
      if (!isConflict(error)) throw error
      return null
    }
    return { token, tokenHash, record }
  }

  return {
    authenticator: Object.freeze({ authenticate }),
    live,

    async read(token, sessionId): Promise<CurrentSession | null> {
      const tokenHash = token === null ? null : await hashSecretToken(token)
      if (tokenHash === null) return null
      const found = await sessions.find(tokenHash)
      if (found === null || found.value.sessionId !== sessionId) return null
      return { tokenHash, record: found.value, version: found.version }
    },

    async open(stored, state, basisMs, options = {}): Promise<IssuedSession> {
      const now = clock.now()
      const operatorId = stored.operator.id
      await makeRoom(operatorId, state)
      const full = state === 'full'
      const record: SessionRecord = {
        sessionId: createId('ses', clock, random),
        operatorId,
        state,
        createdAt: now,
        tokenIssuedAt: issuedAfterCutoff(stored.credentials, basisMs),
        lastSeenAt: now,
        absoluteExpiresAt: now + (full ? ABSOLUTE_LIFETIME_MS : PENDING_SESSION_MS),
        authenticatedAt: full && options.recentlyAuthenticated !== false ? now : null,
        failures: 0,
      }
      const { token, tokenHash } = await newToken()
      await sessions.create(tokenHash, record, sessionExpiry(record))
      return { token, tokenHash, record }
    },

    async reissue(current, stored, options): Promise<IssuedSession> {
      let base = current
      for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
        const issued = await rotateFrom(base, stored, options)
        if (issued !== null) return issued
        const fresh = options.exact === true ? null : await reread(current)
        if (fresh === null) throw new ApiError('unauthenticated')
        base = fresh
      }
      throw new ApiError('unauthenticated')
    },

    // SEC-02, SEC-29: the attempt is counted and the challenge removed before the secret is checked, so
    // parallel guesses on one session are serialised by the version of the session document, never exceed
    // the limit, and use a challenge at most once.
    async reserveAttempt(current): Promise<ReservedAttempt | null> {
      let base: CurrentSession | null = current
      for (let attempt = 0; attempt < WRITE_ATTEMPTS && base !== null; attempt += 1) {
        if (base.record.failures >= SESSION_FAILURE_LIMIT) {
          await sessions.revoke(base.record.operatorId, base.record.sessionId)
          return null
        }
        const reserved = await writeAttempt(base, {
          ...withoutChallenge(base.record),
          failures: base.record.failures + 1,
        })
        if (reserved !== null) return reserved
        base = await reread(base)
      }
      return null
    },

    async takeChallenge(current): Promise<ReservedAttempt | null> {
      let base: CurrentSession | null = current
      for (let attempt = 0; attempt < WRITE_ATTEMPTS && base !== null; attempt += 1) {
        const taken = await writeAttempt(base, withoutChallenge(base.record))
        if (taken !== null) return taken
        base = await reread(base)
      }
      return null
    },

    async storeChallenge(current, challenge): Promise<void> {
      let base: CurrentSession | null = current
      for (let attempt = 0; attempt < WRITE_ATTEMPTS && base !== null; attempt += 1) {
        if ((await writeAttempt(base, { ...base.record, challenge })) !== null) return
        base = await reread(base)
      }
      throw new ApiError('unauthenticated')
    },

    revoke: (operatorId, sessionId) => sessions.revoke(operatorId, sessionId),
    revokeAll: (operatorId, exceptSessionId) =>
      sessions.revokeAll(operatorId, exceptSessionId === undefined ? {} : { except: exceptSessionId }),
  }
}
