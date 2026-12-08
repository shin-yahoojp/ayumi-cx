import { feedQuerySchema, formatTimestamp } from '@ayumi-cx/core'
import type { FeedWatchResponse } from '@ayumi-cx/core'
import type { ApiContext } from '../../kernel/http/context.js'
import { json, page, parseQuery } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { requireOperator } from '../../kernel/security/access.js'
import type { ModuleDeps } from '../deps.js'

export function feedRoutes(deps: ModuleDeps): RouteDefinition[] {
  const { feed } = deps.repositories
  const access = requireOperator('event:read')

  async function watch(c: ApiContext): Promise<Response> {
    const { untilMs } = await feed.watch()
    const response: FeedWatchResponse = { until: formatTimestamp(untilMs) }
    return json(c, response)
  }

  async function list(c: ApiContext): Promise<Response> {
    const query = parseQuery(c, feedQuerySchema)
    const result = await feed.list({
      limit: query.limit,
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.type === undefined ? {} : { type: query.type }),
      ...(query.name === undefined ? {} : { name: query.name }),
    })
    return json(c, page(result.items, result.cursor))
  }

  return [
    { method: 'POST', path: '/v1/admin/feed/watch', access, handler: watch },
    { method: 'GET', path: '/v1/admin/feed', access, handler: list },
  ]
}
