import { z } from 'zod'

export const ROLES = ['viewer', 'analyst', 'editor', 'publisher', 'admin', 'owner'] as const
export const roleSchema = z.enum(ROLES)
export type Role = z.infer<typeof roleSchema>

export const PERMISSIONS = [
  'campaign:read',
  'campaign:write',
  'campaign:submit',
  'campaign:publish',
  'campaign:approve',
  'campaign:archive',
  'campaign:preview',
  'segment:read',
  'segment:write',
  'analytics:read',
  'event:read',
  'profile:read',
  'profile:export',
  'profile:erase',
  'operator:read',
  'operator:manage',
  'apikey:manage',
  'audit:read',
  'settings:read',
] as const
export const permissionSchema = z.enum(PERMISSIONS)
export type Permission = z.infer<typeof permissionSchema>

const VIEWER: readonly Permission[] = ['campaign:read', 'segment:read', 'analytics:read']
const ANALYST: readonly Permission[] = [...VIEWER, 'event:read', 'profile:read']
const EDITOR: readonly Permission[] = [
  ...VIEWER,
  'campaign:write',
  'campaign:submit',
  'campaign:preview',
  'segment:write',
  'event:read',
  'settings:read',
]
const PUBLISHER: readonly Permission[] = [
  ...EDITOR,
  'campaign:publish',
  'campaign:approve',
  'campaign:archive',
]
const ADMIN: readonly Permission[] = [
  ...ANALYST,
  'profile:export',
  'profile:erase',
  'operator:read',
  'operator:manage',
  'apikey:manage',
  'audit:read',
  'settings:read',
]

function inCatalogueOrder(granted: readonly Permission[]): readonly Permission[] {
  return Object.freeze(PERMISSIONS.filter((permission) => granted.includes(permission)))
}

const ROLE_PERMISSIONS: ReadonlyMap<Role, readonly Permission[]> = new Map<Role, readonly Permission[]>([
  ['viewer', inCatalogueOrder(VIEWER)],
  ['analyst', inCatalogueOrder(ANALYST)],
  ['editor', inCatalogueOrder(EDITOR)],
  ['publisher', inCatalogueOrder(PUBLISHER)],
  ['admin', inCatalogueOrder(ADMIN)],
  ['owner', inCatalogueOrder(PERMISSIONS)],
])

const NO_PERMISSIONS: readonly Permission[] = Object.freeze([])

export function permissionsOf(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS.get(role) ?? NO_PERMISSIONS
}

export function hasPermission(role: Role, permission: Permission): boolean {
  return permissionsOf(role).includes(permission)
}
