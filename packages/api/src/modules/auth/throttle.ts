import type { Operator } from '@ayumi-cx/core'
import type { ModuleDeps } from '../deps.js'
import { AUDIT_ACTIONS, SYSTEM_ACTOR } from './audit.js'
import type { Auditor } from './audit.js'

export const THROTTLE_WINDOW_MS = 900_000
export const THROTTLE_WINDOW_SECONDS = 900
export const PAIR_LIMIT = 5
export const ADDRESS_LIMIT = 20
export const ACCOUNT_LIMIT = 30
export const SESSION_FAILURE_LIMIT = 5
export const MFA_ACCOUNT_LIMIT = 10
export const FAILURE_LOG_INTERVAL_MS = 60_000

export type BlockCounter = 'account_address' | 'account' | 'mfa_session' | 'mfa_account' | 'reauth_session'

export interface LoginCounters {
  readonly pair: number
  readonly address: number
  readonly account: number
}

export interface LoginSubject {
  readonly email: string
  readonly address: string
  readonly countsForAccount: boolean
}

export interface LoginFailure extends LoginSubject {
  readonly operator: Operator | null
  readonly accountWide: boolean
  readonly counters: LoginCounters
  readonly requestId: string
}

// Each attempt is reserved (counted) before the secret is checked and the reservation is released when the
// attempt succeeds or is refused as blocked; concurrent attempts therefore cannot all read a stale count.
export interface SignInThrottle {
  loginCounters(email: string, address: string): Promise<LoginCounters>
  mfaAccountCount(operatorId: string): Promise<number>
  reserveLogin(subject: LoginSubject): Promise<LoginCounters>
  releaseLogin(subject: LoginSubject): Promise<void>
  addressCount(address: string): Promise<number>
  reserveAddress(address: string): Promise<number>
  releaseAddress(address: string): Promise<void>
  reserveAccount(subject: LoginSubject): Promise<LoginCounters>
  releaseAccount(subject: LoginSubject): Promise<void>
  loginFailed(failure: LoginFailure): Promise<void>
  loginBlocked(): void
  failed(): void
  reserveMfa(operatorId: string, countsForAccount: boolean): Promise<number>
  releaseMfa(operatorId: string, countsForAccount: boolean): Promise<void>
  mfaFailed(operator: Operator, accountWide: boolean, reserved: number, requestId: string): Promise<void>
  blockStarted(operator: Operator, counter: BlockCounter, requestId: string): Promise<void>
}

export function isLoginBlocked(counters: LoginCounters, accountWide: boolean, reserved: boolean): boolean {
  const allowance = reserved ? 1 : 0
  return (
    counters.pair >= PAIR_LIMIT + allowance ||
    counters.address >= ADDRESS_LIMIT + allowance ||
    (accountWide && counters.account >= ACCOUNT_LIMIT + allowance)
  )
}

const KIND_PAIR = 'login_pair'
const KIND_ADDRESS = 'login_address'
const KIND_ACCOUNT = 'login_account'
const KIND_MFA_ACCOUNT = 'mfa_account'

export function createSignInThrottle(
  deps: Pick<ModuleDeps, 'repositories' | 'logger' | 'clock'>,
  auditor: Auditor,
): SignInThrottle {
  const { throttles } = deps.repositories
  const tally = { failures: 0, blocked: 0, since: Number.NEGATIVE_INFINITY }

  // SEC-70: failures that anybody can cause are not chained; the log receives their counts.
  function count(kind: 'failures' | 'blocked'): void {
    tally[kind] += 1
    const now = deps.clock.now()
    if (now - tally.since < FAILURE_LOG_INTERVAL_MS) return
    deps.logger.warn('sign_in_failures', { failures: tally.failures, blocked: tally.blocked })
    tally.failures = 0
    tally.blocked = 0
    tally.since = now
  }

  async function blockStarted(operator: Operator, counter: BlockCounter, requestId: string): Promise<void> {
    const first = await auditor.onceWithin('audit_block', `${counter}\n${operator.id}`, THROTTLE_WINDOW_MS)
    if (!first) return
    await auditor.record({
      actor: SYSTEM_ACTOR,
      action: AUDIT_ACTIONS.block,
      target: { type: 'operator', id: operator.id },
      outcome: 'denied',
      requestId,
      details: { counter },
    })
  }

  async function reserveAddress(address: string): Promise<number> {
    await throttles.hit(KIND_ADDRESS, address, THROTTLE_WINDOW_MS)
    return throttles.count(KIND_ADDRESS, address)
  }

  async function releaseAddress(address: string): Promise<void> {
    await throttles.release(KIND_ADDRESS, address, THROTTLE_WINDOW_MS)
  }

  // SEC-02, SEC-27: the pair and the account are counted once the e-mail address is known.
  async function reserveAccount(subject: LoginSubject): Promise<LoginCounters> {
    const pairSubject = `${subject.email}\n${subject.address}`
    await throttles.hit(KIND_PAIR, pairSubject, THROTTLE_WINDOW_MS)
    if (subject.countsForAccount) await throttles.hit(KIND_ACCOUNT, subject.email, THROTTLE_WINDOW_MS)
    return {
      pair: await throttles.count(KIND_PAIR, pairSubject),
      address: await throttles.count(KIND_ADDRESS, subject.address),
      account: await throttles.count(KIND_ACCOUNT, subject.email),
    }
  }

  async function releaseAccount(subject: LoginSubject): Promise<void> {
    await throttles.release(KIND_PAIR, `${subject.email}\n${subject.address}`, THROTTLE_WINDOW_MS)
    if (subject.countsForAccount) await throttles.release(KIND_ACCOUNT, subject.email, THROTTLE_WINDOW_MS)
  }

  async function reserveLogin(subject: LoginSubject): Promise<LoginCounters> {
    await throttles.hit(KIND_ADDRESS, subject.address, THROTTLE_WINDOW_MS)
    return reserveAccount(subject)
  }

  async function releaseLogin(subject: LoginSubject): Promise<void> {
    await releaseAccount(subject)
    await releaseAddress(subject.address)
  }

  return {
    blockStarted,
    loginBlocked: () => {
      count('blocked')
    },
    failed: () => {
      count('failures')
    },

    async loginCounters(email, address): Promise<LoginCounters> {
      return {
        pair: await throttles.count(KIND_PAIR, `${email}\n${address}`),
        address: await throttles.count(KIND_ADDRESS, address),
        account: await throttles.count(KIND_ACCOUNT, email),
      }
    },

    mfaAccountCount: (operatorId) => throttles.count(KIND_MFA_ACCOUNT, operatorId),

    reserveLogin,
    releaseLogin,
    addressCount: (address) => throttles.count(KIND_ADDRESS, address),
    reserveAddress,
    releaseAddress,
    reserveAccount,
    releaseAccount,

    async loginFailed(failure): Promise<void> {
      const { operator, counters } = failure
      count('failures')
      if (operator === null) return
      if (counters.pair >= PAIR_LIMIT) await blockStarted(operator, 'account_address', failure.requestId)
      if (failure.accountWide && counters.account >= ACCOUNT_LIMIT) {
        await blockStarted(operator, 'account', failure.requestId)
      }
    },

    async reserveMfa(operatorId, countsForAccount): Promise<number> {
      if (!countsForAccount) return 0
      await throttles.hit(KIND_MFA_ACCOUNT, operatorId, THROTTLE_WINDOW_MS)
      return throttles.count(KIND_MFA_ACCOUNT, operatorId)
    },

    async releaseMfa(operatorId, countsForAccount): Promise<void> {
      if (countsForAccount) await throttles.release(KIND_MFA_ACCOUNT, operatorId, THROTTLE_WINDOW_MS)
    },

    async mfaFailed(operator, accountWide, reserved, requestId): Promise<void> {
      count('failures')
      if (accountWide && reserved >= MFA_ACCOUNT_LIMIT) {
        await blockStarted(operator, 'mfa_account', requestId)
      }
    },
  }
}
