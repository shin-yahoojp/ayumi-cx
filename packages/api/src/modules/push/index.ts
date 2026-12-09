import type { ApiModule } from '../../kernel/http/routes.js'
import type { ModuleDeps } from '../deps.js'
import { createPushCampaignRoutes } from './campaigns.js'
import { createPushDeviceRoutes } from './devices.js'

export function createPushModule(deps: ModuleDeps): ApiModule {
  return Object.freeze({
    name: 'push',
    routes: Object.freeze([...createPushDeviceRoutes(deps), ...createPushCampaignRoutes(deps)]),
  })
}
