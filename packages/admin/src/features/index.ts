import type { FeatureModule } from '../app/types.js'
import * as campaigns from './campaigns/index.js'
import * as email from './email/index.js'
import * as images from './images/index.js'
import * as insights from './insights/index.js'
import * as operations from './operations/index.js'
import * as push from './push/index.js'

export const features: readonly FeatureModule[] = [
  { id: 'campaigns', routes: campaigns.routes, navigation: campaigns.navigation },
  { id: 'email', routes: email.routes, navigation: email.navigation },
  { id: 'images', routes: images.routes, navigation: images.navigation },
  { id: 'push', routes: push.routes, navigation: push.navigation },
  { id: 'insights', routes: insights.routes, navigation: insights.navigation },
  { id: 'operations', routes: operations.routes, navigation: operations.navigation },
]

export const { SignInFlow } = operations
