import type { Permission } from '@ayumi-cx/core'
import type { ComponentType, ReactNode } from 'react'
import type { Localized } from '../i18n/index.js'

export type PermissionRequirement = Permission | readonly Permission[] | null

export interface FeatureRoute {
  path: string
  permission: PermissionRequirement
  element: ReactNode
}

export type NavigationGroup = 'main' | 'visitors' | 'manage'

export interface NavigationBadgeProps {
  id: string
  rail: boolean
}

export interface NavigationItem {
  id: string
  to: string
  label: Localized
  permission: PermissionRequirement
  order: number
  group?: NavigationGroup
  badge?: ComponentType<NavigationBadgeProps>
  requiresPush?: boolean
}

export interface FeatureModule {
  id: string
  routes: readonly FeatureRoute[]
  navigation: readonly NavigationItem[]
}
