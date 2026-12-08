import { lazy } from 'react'
import type { FeatureRoute, NavigationItem } from '../../app/types.js'
import { localized } from '../../i18n/index.js'
import { operationsMessages } from './messages.js'

export { SignInFlow } from './sign-in-flow.js'

const AccountScreen = lazy(async () => {
  const module = await import('./account.js')
  return { default: module.AccountScreen }
})

const ApiKeysScreen = lazy(async () => {
  const module = await import('./api-keys.js')
  return { default: module.ApiKeysScreen }
})

const AuditLogScreen = lazy(async () => {
  const module = await import('./audit-log.js')
  return { default: module.AuditLogScreen }
})

const RedeemWhileSignedIn = lazy(async () => {
  const module = await import('./redeem.js')
  return { default: module.RedeemWhileSignedIn }
})

const SettingsScreen = lazy(async () => {
  const module = await import('./settings.js')
  return { default: module.SettingsScreen }
})

const TeamScreen = lazy(async () => {
  const module = await import('./team.js')
  return { default: module.TeamScreen }
})

export const routes: readonly FeatureRoute[] = [
  { path: 'account', permission: null, element: <AccountScreen /> },
  { path: 'redeem', permission: null, element: <RedeemWhileSignedIn /> },
  { path: 'team', permission: 'operator:read', element: <TeamScreen /> },
  { path: 'api-keys', permission: 'apikey:manage', element: <ApiKeysScreen /> },
  { path: 'audit-log', permission: 'audit:read', element: <AuditLogScreen /> },
  { path: 'settings', permission: 'settings:read', element: <SettingsScreen /> },
]

export const navigation: readonly NavigationItem[] = [
  {
    id: 'team',
    to: '/team',
    label: localized(operationsMessages, 'navTeam'),
    permission: 'operator:read',
    order: 70,
    group: 'manage',
  },
  {
    id: 'api-keys',
    to: '/api-keys',
    label: localized(operationsMessages, 'navApiKeys'),
    permission: 'apikey:manage',
    order: 80,
    group: 'manage',
  },
  {
    id: 'audit-log',
    to: '/audit-log',
    label: localized(operationsMessages, 'navAudit'),
    permission: 'audit:read',
    order: 90,
    group: 'manage',
  },
  {
    id: 'settings',
    to: '/settings',
    label: localized(operationsMessages, 'navSettings'),
    permission: 'settings:read',
    order: 100,
    group: 'manage',
  },
]
