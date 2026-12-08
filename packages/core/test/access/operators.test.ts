import { describe, expect, it } from 'vitest'
import {
  OPERATOR_STATUSES,
  ROLES,
  canManageOperator,
  operatorStatusSchema,
  revokesSessions,
} from '../../src/access/index.js'
import type { ManagedOperator, OperatorChange, OperatorStatus, Role } from '../../src/access/index.js'

const ACTOR_ID = 'opr_actor'
const TARGET_ID = 'opr_target'
const ALLOWED = { allowed: true }
const FORBIDDEN = { allowed: false, code: 'forbidden' }
const INVALID_STATE = { allowed: false, code: 'invalid_state' }
const LAST_OWNER = { allowed: false, code: 'last_owner' }

const MANAGEABLE_BY_ADMIN: readonly Role[] = ['viewer', 'analyst', 'editor']
const PAIRS = ROLES.flatMap((actorRole) => ROLES.map((targetRole) => [actorRole, targetRole] as const))
const TRIPLES = PAIRS.flatMap(([actorRole, targetRole]) =>
  ROLES.map((newRole) => [actorRole, targetRole, newRole] as const),
)

function actor(role: Role) {
  return { id: ACTOR_ID, role }
}

function target(role: Role, status: OperatorStatus = 'active'): ManagedOperator {
  return { id: TARGET_ID, role, status }
}

function mayManage(actorRole: Role, roles: readonly Role[]): boolean {
  if (actorRole === 'owner') return true
  return actorRole === 'admin' && roles.every((role) => MANAGEABLE_BY_ADMIN.includes(role))
}

const STATUS_FOR: Record<string, OperatorStatus> = {
  withdraw_invitation: 'invited',
  disable: 'active',
  enable: 'disabled',
  reset_credentials: 'active',
}

function simpleChange(action: string): OperatorChange {
  if (action === 'disable') return { action: 'disable', activeOwners: 5 }
  return { action } as OperatorChange
}

describe('canManageOperator', () => {
  describe.each(['withdraw_invitation', 'disable', 'enable', 'reset_credentials'])('%s', (action) => {
    it.each(PAIRS)('actor %s, target %s', (actorRole, targetRole) => {
      const decision = canManageOperator(
        actor(actorRole),
        target(targetRole, STATUS_FOR[action]),
        simpleChange(action),
      )
      expect(decision).toEqual(mayManage(actorRole, [targetRole]) ? ALLOWED : FORBIDDEN)
    })
  })

  describe('change_role', () => {
    it.each(TRIPLES)('actor %s, target %s, new role %s', (actorRole, targetRole, newRole) => {
      const change: OperatorChange = { action: 'change_role', role: newRole, activeOwners: 5 }
      const decision = canManageOperator(actor(actorRole), target(targetRole), change)
      expect(decision).toEqual(mayManage(actorRole, [targetRole, newRole]) ? ALLOWED : FORBIDDEN)
    })

    it.each(OPERATOR_STATUSES)('is possible for an operator that is %s', (status) => {
      const change: OperatorChange = { action: 'change_role', role: 'analyst', activeOwners: 1 }
      expect(canManageOperator(actor('admin'), target('editor', status), change)).toEqual(ALLOWED)
    })
  })

  describe('invite', () => {
    it.each(PAIRS)('actor %s invites a %s', (actorRole, newRole) => {
      const decision = canManageOperator(actor(actorRole), null, { action: 'invite', role: newRole })
      expect(decision).toEqual(mayManage(actorRole, [newRole]) ? ALLOWED : FORBIDDEN)
    })

    it('has no target, and every other change has one', () => {
      expect(
        canManageOperator(actor('owner'), target('viewer'), { action: 'invite', role: 'viewer' }),
      ).toEqual(INVALID_STATE)
      expect(canManageOperator(actor('owner'), null, { action: 'enable' })).toEqual(INVALID_STATE)
      expect(canManageOperator(actor('owner'), null, { action: 'disable', activeOwners: 3 })).toEqual(
        INVALID_STATE,
      )
      expect(canManageOperator(actor('viewer'), null, { action: 'enable' })).toEqual(FORBIDDEN)
    })
  })

  describe('not yourself', () => {
    const changes: OperatorChange[] = [
      { action: 'change_role', role: 'viewer', activeOwners: 5 },
      { action: 'change_role', role: 'owner', activeOwners: 5 },
      { action: 'disable', activeOwners: 5 },
      { action: 'reset_credentials' },
      { action: 'enable' },
      { action: 'withdraw_invitation' },
    ]

    it.each(['admin', 'owner'] as const)('an %s cannot change their own account', (role) => {
      for (const change of changes) {
        for (const status of OPERATOR_STATUSES) {
          const self: ManagedOperator = { id: ACTOR_ID, role, status }
          expect(canManageOperator(actor(role), self, change)).toEqual(FORBIDDEN)
        }
      }
    })
  })

  describe('status', () => {
    const cases: [OperatorChange, OperatorStatus][] = [
      [{ action: 'withdraw_invitation' }, 'invited'],
      [{ action: 'disable', activeOwners: 5 }, 'active'],
      [{ action: 'enable' }, 'disabled'],
      [{ action: 'reset_credentials' }, 'active'],
    ]

    it.each(cases)('%o needs the status %s', (change, needed) => {
      for (const status of OPERATOR_STATUSES) {
        const decision = canManageOperator(actor('owner'), target('editor', status), change)
        expect(decision).toEqual(status === needed ? ALLOWED : INVALID_STATE)
      }
    })

    it('never activates an invited operator without the invitation', () => {
      expect(canManageOperator(actor('owner'), target('publisher', 'invited'), { action: 'enable' })).toEqual(
        INVALID_STATE,
      )
    })

    it('reports a missing permission before the status', () => {
      expect(canManageOperator(actor('admin'), target('owner', 'invited'), { action: 'enable' })).toEqual(
        FORBIDDEN,
      )
    })
  })

  describe('the last active owner', () => {
    it('cannot be disabled', () => {
      const owner = target('owner')
      expect(canManageOperator(actor('owner'), owner, { action: 'disable', activeOwners: 1 })).toEqual(
        LAST_OWNER,
      )
      expect(canManageOperator(actor('owner'), owner, { action: 'disable', activeOwners: 2 })).toEqual(
        ALLOWED,
      )
    })

    it.each(ROLES.filter((role) => role !== 'owner'))('cannot be demoted to %s', (role) => {
      const owner = target('owner')
      expect(
        canManageOperator(actor('owner'), owner, { action: 'change_role', role, activeOwners: 1 }),
      ).toEqual(LAST_OWNER)
      expect(
        canManageOperator(actor('owner'), owner, { action: 'change_role', role, activeOwners: 2 }),
      ).toEqual(ALLOWED)
    })

    it('fails closed when the number of active owners is not a usable number', () => {
      for (const activeOwners of [0, -1, Number.NaN, 1.5]) {
        expect(
          canManageOperator(actor('owner'), target('owner'), { action: 'disable', activeOwners }),
        ).toEqual(LAST_OWNER)
      }
    })

    it('does not protect owners that are not active, other roles or changes that keep the owner', () => {
      const one = 1
      expect(
        canManageOperator(actor('owner'), target('owner', 'invited'), {
          action: 'change_role',
          role: 'viewer',
          activeOwners: one,
        }),
      ).toEqual(ALLOWED)
      expect(
        canManageOperator(actor('owner'), target('owner', 'disabled'), {
          action: 'change_role',
          role: 'viewer',
          activeOwners: one,
        }),
      ).toEqual(ALLOWED)
      expect(
        canManageOperator(actor('owner'), target('admin'), { action: 'disable', activeOwners: one }),
      ).toEqual(ALLOWED)
      expect(
        canManageOperator(actor('owner'), target('owner'), {
          action: 'change_role',
          role: 'owner',
          activeOwners: one,
        }),
      ).toEqual(ALLOWED)
      expect(canManageOperator(actor('owner'), target('owner'), { action: 'reset_credentials' })).toEqual(
        ALLOWED,
      )
    })

    it('reports a missing permission before the last owner', () => {
      expect(
        canManageOperator(actor('admin'), target('owner'), { action: 'disable', activeOwners: 1 }),
      ).toEqual(FORBIDDEN)
    })
  })

  it('lets only an owner create, reset or re-enable an account that can approve or manage accounts', () => {
    for (const role of ['publisher', 'admin', 'owner'] as const) {
      expect(canManageOperator(actor('admin'), null, { action: 'invite', role })).toEqual(FORBIDDEN)
      expect(canManageOperator(actor('admin'), target(role), { action: 'reset_credentials' })).toEqual(
        FORBIDDEN,
      )
      expect(canManageOperator(actor('admin'), target(role, 'disabled'), { action: 'enable' })).toEqual(
        FORBIDDEN,
      )
      expect(
        canManageOperator(actor('admin'), target('editor'), { action: 'change_role', role, activeOwners: 2 }),
      ).toEqual(FORBIDDEN)
      expect(canManageOperator(actor('owner'), null, { action: 'invite', role })).toEqual(ALLOWED)
    }
  })

  it('treats an actor whose role is not a role as having no permission', () => {
    const stranger = { id: ACTOR_ID, role: 'root' as Role }
    expect(canManageOperator(stranger, target('viewer'), { action: 'reset_credentials' })).toEqual(FORBIDDEN)
  })
})

describe('revokesSessions', () => {
  it('is true for a change of role, disabling and resetting', () => {
    expect(revokesSessions({ action: 'change_role', role: 'viewer', activeOwners: 2 })).toBe(true)
    expect(revokesSessions({ action: 'disable', activeOwners: 2 })).toBe(true)
    expect(revokesSessions({ action: 'reset_credentials' })).toBe(true)
    expect(revokesSessions({ action: 'enable' })).toBe(false)
    expect(revokesSessions({ action: 'invite', role: 'viewer' })).toBe(false)
    expect(revokesSessions({ action: 'withdraw_invitation' })).toBe(false)
  })
})

describe('operatorStatusSchema', () => {
  it('accepts the three statuses', () => {
    for (const status of OPERATOR_STATUSES) expect(operatorStatusSchema.safeParse(status).success).toBe(true)
    expect(operatorStatusSchema.safeParse('deleted').success).toBe(false)
  })
})
