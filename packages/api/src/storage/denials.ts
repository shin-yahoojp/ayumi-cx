import type { AuditEntry } from '@ayumi-cx/core'
import type { RateLimiter } from '../kernel/security/rate-limiter.js'
import type { AuditInput, AuditLog } from './audit-log.js'
import type { ThrottlesRepository } from './throttles.js'

export const DENIAL_WINDOW_MS = 60_000
export const DENIAL_THROTTLE_KIND = 'audit_denied'
export const DENIAL_LIMITER = Object.freeze({
  burst: 1,
  refillPerSecond: 1000 / DENIAL_WINDOW_MS,
  maxKeys: 10_000,
})

export type DenialEntry = Omit<AuditInput, 'outcome'>

export interface DenialAudit {
  record(entry: DenialEntry, subject: string): Promise<AuditEntry | null>
}

export interface DenialAuditDependencies {
  readonly auditLog: AuditLog
  readonly throttles: Pick<ThrottlesRepository, 'once'>
  readonly limiter: RateLimiter
}

// SEC-70: at most one entry per operator, subject and minute. The limiter in memory bounds the
// storage work one instance does for a flood of refused requests; the stored marker makes the
// bound hold across instances.
export function createDenialAudit(deps: DenialAuditDependencies): DenialAudit {
  return {
    async record(entry, subject): Promise<AuditEntry | null> {
      const key = `${entry.actor.id}\n${subject}`
      if (!deps.limiter.take(key).allowed) return null
      if (!(await deps.throttles.once(DENIAL_THROTTLE_KIND, key, DENIAL_WINDOW_MS))) return null
      return deps.auditLog.append({ ...entry, outcome: 'denied' })
    },
  }
}
