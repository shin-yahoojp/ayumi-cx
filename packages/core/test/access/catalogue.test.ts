import { describe, expect, it } from 'vitest'
import {
  PERMISSIONS,
  ROLES,
  hasPermission,
  permissionSchema,
  permissionsOf,
  roleSchema,
} from '../../src/access/index.js'
import type { Permission, Role } from '../../src/access/index.js'

const TABLE: Record<Role, Record<Permission, boolean>> = {
  viewer: {
    'campaign:read': true,
    'campaign:write': false,
    'campaign:submit': false,
    'campaign:publish': false,
    'campaign:approve': false,
    'campaign:archive': false,
    'campaign:preview': false,
    'segment:read': true,
    'segment:write': false,
    'analytics:read': true,
    'event:read': false,
    'profile:read': false,
    'profile:export': false,
    'profile:erase': false,
    'operator:read': false,
    'operator:manage': false,
    'apikey:manage': false,
    'audit:read': false,
    'settings:read': false,
  },
  analyst: {
    'campaign:read': true,
    'campaign:write': false,
    'campaign:submit': false,
    'campaign:publish': false,
    'campaign:approve': false,
    'campaign:archive': false,
    'campaign:preview': false,
    'segment:read': true,
    'segment:write': false,
    'analytics:read': true,
    'event:read': true,
    'profile:read': true,
    'profile:export': false,
    'profile:erase': false,
    'operator:read': false,
    'operator:manage': false,
    'apikey:manage': false,
    'audit:read': false,
    'settings:read': false,
  },
  editor: {
    'campaign:read': true,
    'campaign:write': true,
    'campaign:submit': true,
    'campaign:publish': false,
    'campaign:approve': false,
    'campaign:archive': false,
    'campaign:preview': true,
    'segment:read': true,
    'segment:write': true,
    'analytics:read': true,
    'event:read': true,
    'profile:read': false,
    'profile:export': false,
    'profile:erase': false,
    'operator:read': false,
    'operator:manage': false,
    'apikey:manage': false,
    'audit:read': false,
    'settings:read': true,
  },
  publisher: {
    'campaign:read': true,
    'campaign:write': true,
    'campaign:submit': true,
    'campaign:publish': true,
    'campaign:approve': true,
    'campaign:archive': true,
    'campaign:preview': true,
    'segment:read': true,
    'segment:write': true,
    'analytics:read': true,
    'event:read': true,
    'profile:read': false,
    'profile:export': false,
    'profile:erase': false,
    'operator:read': false,
    'operator:manage': false,
    'apikey:manage': false,
    'audit:read': false,
    'settings:read': true,
  },
  admin: {
    'campaign:read': true,
    'campaign:write': false,
    'campaign:submit': false,
    'campaign:publish': false,
    'campaign:approve': false,
    'campaign:archive': false,
    'campaign:preview': false,
    'segment:read': true,
    'segment:write': false,
    'analytics:read': true,
    'event:read': true,
    'profile:read': true,
    'profile:export': true,
    'profile:erase': true,
    'operator:read': true,
    'operator:manage': true,
    'apikey:manage': true,
    'audit:read': true,
    'settings:read': true,
  },
  owner: {
    'campaign:read': true,
    'campaign:write': true,
    'campaign:submit': true,
    'campaign:publish': true,
    'campaign:approve': true,
    'campaign:archive': true,
    'campaign:preview': true,
    'segment:read': true,
    'segment:write': true,
    'analytics:read': true,
    'event:read': true,
    'profile:read': true,
    'profile:export': true,
    'profile:erase': true,
    'operator:read': true,
    'operator:manage': true,
    'apikey:manage': true,
    'audit:read': true,
    'settings:read': true,
  },
}

const CELLS = ROLES.flatMap((role) => PERMISSIONS.map((permission) => [role, permission] as const))

describe('the catalogue', () => {
  it('lists the six roles and the nineteen permissions of the specification', () => {
    expect(ROLES).toEqual(['viewer', 'analyst', 'editor', 'publisher', 'admin', 'owner'])
    expect(PERMISSIONS).toHaveLength(19)
    expect(new Set(PERMISSIONS).size).toBe(19)
    expect([...PERMISSIONS].sort()).toEqual(Object.keys(TABLE.owner).sort())
  })

  it('validates roles and permissions', () => {
    for (const role of ROLES) expect(roleSchema.safeParse(role).success).toBe(true)
    for (const permission of PERMISSIONS) expect(permissionSchema.safeParse(permission).success).toBe(true)
    for (const value of ['root', 'Owner', '', null, 1])
      expect(roleSchema.safeParse(value).success).toBe(false)
    for (const value of ['campaign:delete', 'events:write', '*', '']) {
      expect(permissionSchema.safeParse(value).success).toBe(false)
    }
  })
})

describe('permissionsOf', () => {
  it.each(CELLS)('%s and %s agree with the table', (role, permission) => {
    expect(permissionsOf(role).includes(permission)).toBe(TABLE[role][permission])
    expect(hasPermission(role, permission)).toBe(TABLE[role][permission])
  })

  it.each(ROLES)('lists the permissions of %s once, in catalogue order', (role) => {
    const granted = permissionsOf(role)
    expect(new Set(granted).size).toBe(granted.length)
    expect(granted).toEqual(PERMISSIONS.filter((permission) => TABLE[role][permission]))
  })

  it('gives the owner every permission', () => {
    expect(permissionsOf('owner')).toEqual(PERMISSIONS)
  })

  it('returns lists that cannot be changed', () => {
    for (const role of ROLES) {
      expect(Object.isFrozen(permissionsOf(role))).toBe(true)
      expect(() => (permissionsOf(role) as Permission[]).push('campaign:approve')).toThrow(TypeError)
    }
    expect(permissionsOf('viewer')).toHaveLength(3)
  })

  it('grants nothing to a value that is not a role', () => {
    expect(permissionsOf('root' as Role)).toEqual([])
    expect(permissionsOf('__proto__' as Role)).toEqual([])
    expect(permissionsOf('constructor' as Role)).toEqual([])
    expect(hasPermission('toString' as Role, 'campaign:read')).toBe(false)
  })

  it('keeps the content line and the administration line apart', () => {
    for (const permission of [
      'campaign:write',
      'campaign:submit',
      'campaign:publish',
      'campaign:approve',
    ] as const) {
      expect(hasPermission('admin', permission)).toBe(false)
    }
    for (const permission of ['operator:manage', 'apikey:manage', 'profile:erase', 'audit:read'] as const) {
      expect(hasPermission('editor', permission)).toBe(false)
      expect(hasPermission('publisher', permission)).toBe(false)
    }
    const both = ROLES.filter(
      (role) => hasPermission(role, 'campaign:approve') && hasPermission(role, 'operator:manage'),
    )
    expect(both).toEqual(['owner'])
  })
})
