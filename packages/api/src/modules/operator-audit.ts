import type { Scalar } from '@ayumi-cx/core'
import { getOperator, getRequestId } from '../kernel/http/context.js'
import type { ApiContext } from '../kernel/http/context.js'
import { keyedHashHex } from '../storage/documents.js'
import type { ModuleDeps } from './deps.js'

export interface AuditSubject {
  readonly action: string
  readonly outcome?: 'success' | 'failure'
  readonly profileId?: string
  readonly details?: Record<string, Scalar>
}

export async function profileTarget(
  deps: ModuleDeps,
  profileId: string,
): Promise<{ type: string; id: string }> {
  return { type: 'profile', id: await keyedHashHex(deps.secrets.keys.auditTarget, profileId) }
}

export async function audit(deps: ModuleDeps, c: ApiContext, subject: AuditSubject): Promise<void> {
  const principal = getOperator(c)
  await deps.auditLog.append({
    actor: { type: 'operator', id: principal.operatorId, label: principal.operatorId },
    action: subject.action,
    outcome: subject.outcome ?? 'success',
    requestId: getRequestId(c),
    ...(subject.profileId === undefined ? {} : { target: await profileTarget(deps, subject.profileId) }),
    ...(subject.details === undefined ? {} : { details: subject.details }),
  })
}
