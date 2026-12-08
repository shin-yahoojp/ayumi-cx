import type { ApiModule } from '../../kernel/http/routes.js'
import type { ModuleDeps } from '../deps.js'
import { createBundleRoutes } from './bundle.js'
import { createCampaignRoutes } from './campaigns.js'
import { createPreviewRoutes } from './preview.js'
import { createSegmentRoutes } from './segments.js'

export function createCampaignsModule(deps: ModuleDeps): ApiModule {
  return Object.freeze({
    name: 'campaigns',
    routes: Object.freeze([
      ...createCampaignRoutes(deps),
      ...createPreviewRoutes(deps),
      ...createSegmentRoutes(deps),
      ...createBundleRoutes(deps),
    ]),
  })
}
