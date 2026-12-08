import { z } from 'zod'
import { ROLES, hasPermission } from './catalogue.js'
import type { Role } from './catalogue.js'

export const OPERATOR_STATUSES = ['invited', 'active', 'disabled'] as const
export const operatorStatusSchema = z.enum(OPERATOR_STATUSES)
export type OperatorStatus = z.infer<typeof operatorStatusSchema>

export interface ActingOperator {
  readonly id: string
  readonly role: Role
}

export interface ManagedOperator {
  readonly id: string
  readonly role: Role
  readonly status: OperatorStatus
}

export type OperatorChange =
  | { readonly action: 'invite'; readonly role: Role }
  | { readonly action: 'withdraw_invitation' }
  | { readonly action: 'change_role'; readonly role: Role; readonly activeOwners: number }
  | { readonly action: 'disable'; readonly activeOwners: number }
  | { readonly action: 'enable' }
  | { readonly action: 'reset_credentials' }

export type OperatorChangeDenial = 'forbidden' | 'invalid_state' | 'last_owner'

export type OperatorChangeDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly code: OperatorChangeDenial }

const ADMIN_MANAGEABLE_ROLES: readonly Role[] = ['viewer', 'analyst', 'editor']
const ALLOWED: OperatorChangeDecision = Object.freeze({ allowed: true })

function denied(code: OperatorChangeDenial): OperatorChangeDecision {
  return { allowed: false, code }
}

function withinLineOfDuty(actor: ActingOperator, roles: readonly Role[]): boolean {
  if (!roles.every((role) => ROLES.includes(role))) return false
  if (actor.role === 'owner') return true
  return roles.every((role) => ADMIN_MANAGEABLE_ROLES.includes(role))
}

function rolesTouched(target: ManagedOperator | null, change: OperatorChange): readonly Role[] {
  const current = target === null ? [] : [target.role]
  return change.action === 'invite' || change.action === 'change_role' ? [...current, change.role] : current
}

function requiredStatus(change: OperatorChange): OperatorStatus | null {
  if (change.action === 'withdraw_invitation') return 'invited'
  if (change.action === 'disable' || change.action === 'reset_credentials') return 'active'
  if (change.action === 'enable') return 'disabled'
  return null
}

function removesActiveOwner(target: ManagedOperator, change: OperatorChange): boolean {
  if (target.role !== 'owner' || target.status !== 'active') return false
  if (change.action === 'disable') return true
  return change.action === 'change_role' && change.role !== 'owner'
}

function leavesNoOwner(target: ManagedOperator, change: OperatorChange): boolean {
  if (change.action !== 'disable' && change.action !== 'change_role') return false
  return removesActiveOwner(target, change) && !(change.activeOwners >= 2)
}

export function canManageOperator(
  actor: ActingOperator,
  target: ManagedOperator | null,
  change: OperatorChange,
): OperatorChangeDecision {
  if (!hasPermission(actor.role, 'operator:manage')) return denied('forbidden')
  if ((target === null) !== (change.action === 'invite')) return denied('invalid_state')
  if (target !== null && target.id === actor.id) return denied('forbidden')
  if (!withinLineOfDuty(actor, rolesTouched(target, change))) return denied('forbidden')
  if (target === null) return ALLOWED
  const status = requiredStatus(change)
  if (status !== null && target.status !== status) return denied('invalid_state')
  if (leavesNoOwner(target, change)) return denied('last_owner')
  return ALLOWED
}

export function revokesSessions(change: OperatorChange): boolean {
  return (
    change.action === 'change_role' || change.action === 'disable' || change.action === 'reset_credentials'
  )
}
