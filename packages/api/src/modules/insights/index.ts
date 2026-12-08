import type { ApiModule } from '../../kernel/http/routes.js'
import type { ModuleDeps } from '../deps.js'
import { analyticsRoutes } from './analytics.js'
import { erasureRoutes } from './erasure.js'
import { feedRoutes } from './feed.js'
import { profileRoutes } from './profiles.js'
import { settingsRoutes } from './settings.js'

export function createInsightsModule(deps: ModuleDeps): ApiModule {
  return Object.freeze({
    name: 'insights',
    routes: Object.freeze([
      ...analyticsRoutes(deps),
      ...feedRoutes(deps),
      ...profileRoutes(deps),
      ...erasureRoutes(deps),
      ...settingsRoutes(deps),
    ]),
  })
}
