import { lazy } from 'react'
import type { FeatureRoute, NavigationItem } from '../../app/types.js'
import { localized } from '../../i18n/index.js'
import { campaignMessages } from './messages.js'
import { PublishedCount } from './published-count.js'

const CampaignEditorRoute = lazy(async () => {
  const module = await import('./campaign-editor.js')
  return { default: module.CampaignEditorRoute }
})

const CampaignList = lazy(async () => {
  const module = await import('./campaign-list.js')
  return { default: module.CampaignList }
})

export const routes: readonly FeatureRoute[] = [
  { path: 'campaigns', permission: 'campaign:read', element: <CampaignList /> },
  {
    path: 'campaigns/new',
    permission: ['campaign:read', 'campaign:write'],
    element: <CampaignEditorRoute />,
  },
  { path: 'campaigns/:id', permission: 'campaign:read', element: <CampaignEditorRoute /> },
]

export const navigation: readonly NavigationItem[] = [
  {
    id: 'campaigns',
    to: '/campaigns',
    label: localized(campaignMessages, 'navCampaigns'),
    permission: 'campaign:read',
    order: 20,
    group: 'main',
    badge: PublishedCount,
  },
]
