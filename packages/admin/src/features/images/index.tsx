import { lazy } from 'react'
import type { FeatureRoute, NavigationItem } from '../../app/types.js'
import { localized } from '../../i18n/index.js'
import { imageMessages } from './messages.js'

const ImageLibrary = lazy(async () => {
  const module = await import('./image-library.js')
  return { default: module.ImageLibrary }
})

export const ImagePicker = lazy(async () => {
  const module = await import('./image-picker.js')
  return { default: module.ImagePicker }
})

export const routes: readonly FeatureRoute[] = [
  { path: 'images', permission: 'campaign:read', element: <ImageLibrary /> },
]

export const navigation: readonly NavigationItem[] = [
  {
    id: 'images',
    to: '/images',
    label: localized(imageMessages, 'navImages'),
    permission: 'campaign:read',
    order: 30,
    group: 'main',
  },
]
