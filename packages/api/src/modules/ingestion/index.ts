import type { ApiModule } from '../../kernel/http/routes.js'
import type { ModuleDeps } from '../deps.js'
import { createDecision } from './decide.js'
import { createIngestion } from './ingest.js'
import { createIngestionLimits } from './limits.js'
import { createPreparer } from './prepare.js'
import { createPublicRoutes } from './public.js'
import { createSegmentMatchRoutes } from './segment-match.js'
import { createServerRoutes } from './server.js'

export function createIngestionModule(deps: ModuleDeps): ApiModule {
  const preparer = createPreparer(deps)
  const ingestion = createIngestion(deps)
  const limits = createIngestionLimits(deps)
  const decision = createDecision({ ...deps, preparer })
  return Object.freeze({
    name: 'ingestion',
    routes: Object.freeze([
      ...createPublicRoutes(deps, { ingestion, decision, limits, preparer }),
      ...createServerRoutes(deps, { ingestion, limits, preparer }),
      ...createSegmentMatchRoutes(deps, { limits }),
    ]),
  })
}
