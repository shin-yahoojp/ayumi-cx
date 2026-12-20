import type { ApiContext } from '../../kernel/http/context.js'
import { json } from '../../kernel/http/responses.js'
import type { ApiModule, RouteDefinition } from '../../kernel/http/routes.js'
import { requireOperator } from '../../kernel/security/access.js'
import type { ModuleDeps } from '../deps.js'

export function createExportModule(deps: ModuleDeps): ApiModule {
  async function status(c: ApiContext): Promise<Response> {
    return json(c, await deps.repositories.exports.status())
  }

  const routes: RouteDefinition[] = [
    {
      method: 'GET',
      path: '/v1/admin/export/status',
      access: requireOperator('settings:read'),
      handler: status,
    },
  ]
  return Object.freeze({ name: 'export', routes: Object.freeze(routes) })
}
