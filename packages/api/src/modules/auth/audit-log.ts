import { auditLogQuerySchema, auditVerifyQuerySchema } from '@ayumi-cx/core'
import type { ApiContext } from '../../kernel/http/context.js'
import { json, page, parseQuery } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { requireOperator } from '../../kernel/security/access.js'
import type { AuthRuntime } from './services.js'

export function auditLogRoutes(runtime: AuthRuntime): RouteDefinition[] {
  const { auditLog } = runtime.deps

  async function list(c: ApiContext): Promise<Response> {
    const query = parseQuery(c, auditLogQuerySchema)
    const result = await auditLog.list(
      {
        ...(query.action === undefined ? {} : { action: query.action }),
        ...(query.actor === undefined ? {} : { actor: query.actor }),
      },
      { limit: query.limit, ...(query.cursor === undefined ? {} : { cursor: query.cursor }) },
    )
    return json(c, page(result.items, result.cursor))
  }

  async function verify(c: ApiContext): Promise<Response> {
    const query = parseQuery(c, auditVerifyQuerySchema)
    const verification = await auditLog.verify({
      ...(query.fromSeq === undefined ? {} : { fromSeq: query.fromSeq }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    })
    return json(c, verification)
  }

  return [
    { method: 'GET', path: '/v1/admin/audit-logs', access: requireOperator('audit:read'), handler: list },
    {
      method: 'GET',
      path: '/v1/admin/audit-logs/verify',
      access: requireOperator('audit:read'),
      handler: verify,
    },
  ]
}
