import {
  DAY_MS,
  apiKeyCreateRequestSchema,
  apiKeyIdSchema,
  formatTimestamp,
  hasPermission,
  sha256Hex,
} from '@ayumi-cx/core'
import type { ApiKey } from '@ayumi-cx/core'
import type { ApiContext } from '../../kernel/http/context.js'
import { getRequestId } from '../../kernel/http/context.js'
import { ApiError } from '../../kernel/http/errors.js'
import { json, noContent, parseBody, parseParam } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { createSecretToken, createUlid } from '../../kernel/ports/random.js'
import { requireOperator } from '../../kernel/security/access.js'
import { PERMISSION_SCOPES } from './api-key-authenticator.js'
import { AUDIT_ACTIONS, operatorActor } from './audit.js'
import { storageFailure } from './operator-state.js'
import { requireActingOperator } from './services.js'
import type { AuthRuntime } from './services.js'

export function apiKeyRoutes(runtime: AuthRuntime): RouteDefinition[] {
  const { deps, auditor } = runtime
  const { clock, random } = deps
  const { apiKeys } = deps.repositories

  async function list(c: ApiContext): Promise<Response> {
    const items = (await apiKeys.list()).sort((a, b) => (a.id < b.id ? 1 : -1))
    return json(c, { items })
  }

  async function create(c: ApiContext): Promise<Response> {
    const { name, scopes, expiresInDays } = parseBody(c, apiKeyCreateRequestSchema)
    const actor = await requireActingOperator(runtime, c)
    const lacking = scopes.some((scope) => {
      const permission = PERMISSION_SCOPES[scope]
      return permission !== undefined && !hasPermission(actor.operator.role, permission)
    })
    if (lacking) throw new ApiError('forbidden')
    const now = clock.now()
    const ulid = createUlid(clock, random)
    const secret = `ayk_${ulid}_${createSecretToken(random)}`
    const apiKey: ApiKey = {
      id: `key_${ulid}`,
      name,
      scopes,
      createdBy: actor.operator.id,
      createdAt: formatTimestamp(now),
      expiresAt: formatTimestamp(now + expiresInDays * DAY_MS),
    }
    const secretHash = await sha256Hex(secret)
    await auditor.around(
      {
        actor: operatorActor(actor.operator),
        action: AUDIT_ACTIONS.apiKeyCreate,
        target: { type: 'api_key', id: apiKey.id, label: name },
        requestId: getRequestId(c),
        details: { scopes: scopes.join(' '), expiresAt: apiKey.expiresAt },
      },
      async () => {
        try {
          await apiKeys.create(apiKey, secretHash)
        } catch (error) {
          throw storageFailure(error)
        }
      },
    )
    return json(c, { apiKey, secret }, 201)
  }

  async function revoke(c: ApiContext): Promise<Response> {
    const keyId = parseParam(c, 'id', apiKeyIdSchema)
    const actor = await requireActingOperator(runtime, c)
    const record = await apiKeys.get(keyId)
    if (record === null) throw new ApiError('not_found')
    if (record.value.key.revokedAt !== undefined) return noContent(c)
    await auditor.around(
      {
        actor: operatorActor(actor.operator),
        action: AUDIT_ACTIONS.apiKeyRevoke,
        target: { type: 'api_key', id: keyId, label: record.value.key.name },
        requestId: getRequestId(c),
      },
      () => apiKeys.revoke(keyId, formatTimestamp(clock.now())),
    )
    return noContent(c)
  }

  return [
    { method: 'GET', path: '/v1/admin/api-keys', access: requireOperator('apikey:manage'), handler: list },
    {
      method: 'POST',
      path: '/v1/admin/api-keys',
      access: requireOperator('apikey:manage', { reauth: true }),
      body: 'json',
      handler: create,
    },
    {
      method: 'DELETE',
      path: '/v1/admin/api-keys/:id',
      access: requireOperator('apikey:manage'),
      handler: revoke,
    },
  ]
}
