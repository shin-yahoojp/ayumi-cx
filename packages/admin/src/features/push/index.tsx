import { lazy } from 'react'
import type { FeatureRoute, NavigationItem } from '../../app/types.js'
import { localized } from '../../i18n/index.js'
import { pushMessages } from './messages.js'

const PushList = lazy(async () => {
  const module = await import('./push-list.js')
  return { default: module.PushList }
})

const PushEditor = lazy(async () => {
  const module = await import('./push-editor.js')
  return { default: module.PushEditor }
})

export const routes: readonly FeatureRoute[] = [
  { path: 'push', permission: 'campaign:read', element: <PushList /> },
  { path: 'push/:id', permission: 'campaign:read', element: <PushEditor /> },
]

export const navigation: readonly NavigationItem[] = [
  {
    id: 'push',
    to: '/push',
    label: localized(pushMessages, 'navPush'),
    permission: 'campaign:read',
    order: 25,
    group: 'main',
    requiresPush: true,
  },
]
