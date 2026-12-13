import { lazy } from 'react'
import type { FeatureRoute, NavigationItem } from '../../app/types.js'
import { localized } from '../../i18n/index.js'
import { emailMessages } from './messages.js'

const EmailScreen = lazy(async () => ({ default: (await import('./email.js')).EmailScreen }))

export const routes: readonly FeatureRoute[] = [
  { path: 'email', permission: 'campaign:read', element: <EmailScreen /> },
]
export const navigation: readonly NavigationItem[] = [
  {
    id: 'email',
    to: '/email',
    label: localized(emailMessages, 'title'),
    permission: 'campaign:read',
    order: 29,
    group: 'main',
  },
]
