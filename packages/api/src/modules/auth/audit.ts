import type { AuditActor, AuditEntry, AuditTarget, Operator } from '@ayumi-cx/core'
import { ApiError } from '../../kernel/http/errors.js'
import { describeError } from '../../kernel/ports/logger.js'
import type { AuditInput } from '../../storage/audit-log.js'
import type { ModuleDeps } from '../deps.js'

export const SYSTEM_REQUEST_ID = 'system'

export const AUDIT_ACTIONS = Object.freeze({
  signIn: 'auth.sign_in',
  signOut: 'auth.sign_out',
  block: 'auth.block',
  reauth: 'auth.reauth',
  passwordChange: 'auth.password.change',
  mfaEnroll: 'auth.mfa.enroll',
  mfaDisable: 'auth.mfa.disable',
  totpRemove: 'auth.mfa.totp.remove',
  passkeyRegister: 'auth.passkey.register',
  passkeyDelete: 'auth.passkey.delete',
  recoveryCodes: 'auth.recovery_codes.regenerate',
  sessionRevoke: 'auth.session.revoke',
  bootstrap: 'system.bootstrap',
  recovery: 'system.recovery',
  invite: 'operator.invite',
  invitationWithdraw: 'operator.invitation.withdraw',
  invitationRedeem: 'operator.invitation.redeem',
  operatorUpdate: 'operator.update',
  credentialsReset: 'operator.credentials.reset',
  credentialsRedeem: 'operator.credentials.redeem',
  apiKeyCreate: 'apikey.create',
  apiKeyRevoke: 'apikey.revoke',
})

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS]

export const SYSTEM_ACTOR: AuditActor = Object.freeze({ type: 'system', id: 'system', label: 'system' })

export function operatorActor(operator: Pick<Operator, 'id' | 'email'>): AuditActor {
  return { type: 'operator', id: operator.id, label: operator.email }
}

export function operatorTarget(operator: Pick<Operator, 'id' | 'email'>): AuditTarget {
  return { type: 'operator', id: operator.id, label: operator.email }
}

export type AuditChange = Omit<AuditInput, 'outcome'> & { readonly action: AuditAction }

export interface Auditor {
  record(entry: AuditInput & { readonly action: AuditAction }): Promise<AuditEntry>
  around<T>(entry: AuditChange, change: () => Promise<T>): Promise<T>
  onceWithin(kind: string, subject: string, windowMs: number): Promise<boolean>
  denied(entry: AuditChange, route: string): Promise<void>
}

export function createAuditor(
  deps: Pick<ModuleDeps, 'auditLog' | 'denials' | 'logger' | 'repositories'>,
): Auditor {
  async function record(entry: AuditInput): Promise<AuditEntry> {
    try {
      return await deps.auditLog.append(entry)
    } catch (error) {
      deps.logger.error('audit_append_failed', describeError(error))
      throw new ApiError('unavailable')
    }
  }

  function onceWithin(kind: string, subject: string, windowMs: number): Promise<boolean> {
    return deps.repositories.throttles.once(kind, subject, windowMs)
  }

  return {
    record,
    onceWithin,

    // SEC-73: the entry exists before the change is committed, and a change that fails gets a second entry.
    async around<T>(entry: AuditChange, change: () => Promise<T>): Promise<T> {
      await record({ ...entry, outcome: 'success' })
      try {
        return await change()
      } catch (error) {
        await deps.auditLog.append({ ...entry, outcome: 'failure' }).catch((second: unknown) => {
          deps.logger.error('audit_append_failed', describeError(second))
        })
        throw error
      }
    },

    async denied(entry: AuditChange, route: string): Promise<void> {
      try {
        await deps.denials.record(entry, route)
      } catch (error) {
        deps.logger.error('audit_append_failed', describeError(error))
        throw new ApiError('unavailable')
      }
    },
  }
}
