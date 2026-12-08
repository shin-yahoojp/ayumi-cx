import { lazy } from 'react'
import type { FeatureRoute, NavigationItem } from '../../app/types.js'
import { localized } from '../../i18n/index.js'
import { insightMessages } from './messages.js'

const CampaignReportScreen = lazy(async () => {
  const module = await import('./campaign-report.js')
  return { default: module.CampaignReportScreen }
})

const DashboardScreen = lazy(async () => {
  const module = await import('./dashboard.js')
  return { default: module.DashboardScreen }
})

const EventFeedScreen = lazy(async () => {
  const module = await import('./event-feed.js')
  return { default: module.EventFeedScreen }
})

const ProfilesScreen = lazy(async () => {
  const module = await import('./profiles.js')
  return { default: module.ProfilesScreen }
})

const SegmentCreateScreen = lazy(async () => {
  const module = await import('./segment-editor.js')
  return { default: module.SegmentCreateScreen }
})

const SegmentEditScreen = lazy(async () => {
  const module = await import('./segment-editor.js')
  return { default: module.SegmentEditScreen }
})

const SegmentList = lazy(async () => {
  const module = await import('./segment-list.js')
  return { default: module.SegmentList }
})

export const routes: readonly FeatureRoute[] = [
  { path: 'dashboard', permission: 'analytics:read', element: <DashboardScreen /> },
  { path: 'reports/:campaignId', permission: 'analytics:read', element: <CampaignReportScreen /> },
  { path: 'segments', permission: 'segment:read', element: <SegmentList /> },
  {
    path: 'segments/new',
    permission: ['segment:read', 'segment:write'],
    element: <SegmentCreateScreen />,
  },
  { path: 'segments/:segmentId', permission: 'segment:read', element: <SegmentEditScreen /> },
  { path: 'events', permission: 'event:read', element: <EventFeedScreen /> },
  { path: 'profiles', permission: 'profile:read', element: <ProfilesScreen /> },
]

export const navigation: readonly NavigationItem[] = [
  {
    id: 'dashboard',
    to: '/dashboard',
    label: localized(insightMessages, 'navDashboard'),
    permission: 'analytics:read',
    order: 10,
    group: 'main',
  },
  {
    id: 'segments',
    to: '/segments',
    label: localized(insightMessages, 'navSegments'),
    permission: 'segment:read',
    order: 40,
    group: 'main',
  },
  {
    id: 'events',
    to: '/events',
    label: localized(insightMessages, 'navEvents'),
    permission: 'event:read',
    order: 50,
    group: 'visitors',
  },
  {
    id: 'profiles',
    to: '/profiles',
    label: localized(insightMessages, 'navProfiles'),
    permission: 'profile:read',
    order: 60,
    group: 'visitors',
  },
]
