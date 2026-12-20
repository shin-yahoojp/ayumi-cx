import type { ApiModule } from '../kernel/http/routes.js'
import { createAuthModule } from './auth/index.js'
import { createCampaignsModule } from './campaigns/index.js'
import { createEmailModule } from './email/index.js'
import { createExportModule } from './export/index.js'
import type { ModuleDeps } from './deps.js'
import { createIngestionModule } from './ingestion/index.js'
import { createInsightsModule } from './insights/index.js'
import { createPushModule } from './push/index.js'

export type ModuleFactory = (deps: ModuleDeps) => ApiModule

export const MODULE_FACTORIES: readonly ModuleFactory[] = Object.freeze([
  createIngestionModule,
  createAuthModule,
  createEmailModule,
  createCampaignsModule,
  createInsightsModule,
  createPushModule,
  createExportModule,
])

export function createModules(deps: ModuleDeps): ApiModule[] {
  return MODULE_FACTORIES.map((factory) => factory(deps))
}
