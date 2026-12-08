import { ERROR_CODES, campaignIdSchema } from '@ayumi-cx/core'
import type { ErrorCode } from '@ayumi-cx/core'
import { z } from 'zod'
import { getClient, getClientAddress, getPrincipal } from '../../src/kernel/http/context.js'
import type { ApiContext } from '../../src/kernel/http/context.js'
import { ApiError, apiError, rateLimited } from '../../src/kernel/http/errors.js'
import {
  json,
  noContent,
  page,
  parseBody,
  parsePageQuery,
  parseParam,
  parseQuery,
} from '../../src/kernel/http/responses.js'
import type { ApiModule } from '../../src/kernel/http/routes.js'
import {
  ConditionFailedError,
  InvalidCursorError,
  TransientStoreError,
} from '../../src/kernel/ports/document-store.js'
import {
  publicAccess,
  requireApiKey,
  requireClientKey,
  requireOperator,
} from '../../src/kernel/security/access.js'

export const INTERNAL_DETAIL = 'select * from secrets at /srv/app/internal.ts'

function echo(c: ApiContext): Response {
  return json(c, { principal: getPrincipal(c), body: c.get('body') ?? null })
}

function fail(c: ApiContext): Response {
  const kind = c.req.param('kind') ?? ''
  if ((ERROR_CODES as readonly string[]).includes(kind)) {
    if (kind === 'rate_limited') throw rateLimited(42)
    throw apiError(kind as ErrorCode)
  }
  if (kind === 'error') throw new Error(INTERNAL_DETAIL)
  if (kind === 'string') throw INTERNAL_DETAIL as unknown as Error
  if (kind === 'transient') throw new TransientStoreError({ cause: new Error(INTERNAL_DETAIL) })
  if (kind === 'condition') throw new ConditionFailedError()
  if (kind === 'cursor') throw new InvalidCursorError()
  if (kind === 'zod')
    z.strictObject({ name: z.string().max(3), count: z.number() }).parse({ name: 'private-value', extra: 1 })
  if (kind === 'unknown-code') throw new ApiError('made_up' as ErrorCode)
  return noContent(c)
}

export const PROBE_BODY_SCHEMA = z.strictObject({
  name: z.string().min(1).max(8),
  tags: z
    .array(z.enum(['a', 'b']))
    .max(2)
    .optional(),
  nested: z.strictObject({ count: z.int().min(0).max(9) }).optional(),
})

export function createProbeModule(hooks: { before?: (c: ApiContext) => void } = {}): ApiModule {
  const allStates = ['pending_enrollment', 'pending_mfa', 'full'] as const
  return {
    name: 'probe',
    routes: [
      {
        method: 'GET',
        path: '/v1/health',
        access: publicAccess(),
        handler: (c) => json(c, { status: 'ok' }),
      },
      {
        method: 'POST',
        path: '/v1/events',
        access: requireClientKey(),
        body: 'json',
        ...(hooks.before === undefined ? {} : { before: hooks.before }),
        handler: (c) =>
          json(c, { platform: getClient(c).platform, origin: getClient(c).origin, body: c.get('body') }),
      },
      { method: 'POST', path: '/v1/decide', access: requireClientKey(), body: 'json', handler: echo },
      {
        method: 'GET',
        path: '/v1/address',
        access: publicAccess(),
        handler: (c) =>
          json(c, {
            known: getClientAddress(c).known,
            value: getClientAddress(c).reveal(),
            limiterKey: getClientAddress(c).limiterKey,
            printed: `${String(getClientAddress(c))} ${JSON.stringify(getClientAddress(c))}`,
          }),
      },
      {
        method: 'POST',
        path: '/v1/server/events',
        access: requireApiKey('events:write'),
        body: 'json',
        handler: echo,
      },
      { method: 'GET', path: '/v1/admin/meta', access: publicAccess(), handler: echo },
      { method: 'POST', path: '/v1/admin/auth/login', access: publicAccess(), body: 'json', handler: echo },
      {
        method: 'GET',
        path: '/v1/admin/auth/session',
        access: requireOperator('any', { states: allStates }),
        handler: echo,
      },
      {
        method: 'POST',
        path: '/v1/admin/auth/logout',
        access: requireOperator('any', { states: allStates }),
        handler: noContent,
      },
      {
        method: 'POST',
        path: '/v1/admin/auth/mfa/verify',
        access: requireOperator('any', { states: ['pending_mfa'] }),
        body: 'json',
        handler: echo,
      },
      {
        method: 'POST',
        path: '/v1/admin/auth/mfa/enroll',
        access: requireOperator('any', { states: ['pending_enrollment', 'full'], reauth: true }),
        handler: echo,
      },
      { method: 'GET', path: '/v1/admin/auth/sessions', access: requireOperator('any'), handler: echo },
      {
        method: 'GET',
        path: '/v1/admin/campaigns',
        access: requireOperator('campaign:read', { apiKey: true }),
        handler: (c) => json(c, { query: parsePageQuery(c), ...page([getPrincipal(c).kind], null) }),
      },
      {
        method: 'POST',
        path: '/v1/admin/campaigns',
        access: requireOperator('campaign:write'),
        body: 'large-json',
        handler: (c) => json(c, { size: JSON.stringify(c.get('body')).length }, 201),
      },
      {
        method: 'GET',
        path: '/v1/admin/campaigns/:id',
        access: requireOperator('campaign:read', { apiKey: true }),
        handler: (c) => json(c, { id: parseParam(c, 'id', campaignIdSchema) }),
      },
      {
        method: 'POST',
        path: '/v1/admin/segments',
        access: requireOperator('segment:write'),
        body: 'json',
        handler: (c) => json(c, parseBody(c, PROBE_BODY_SCHEMA), 201),
      },
      {
        method: 'GET',
        path: '/v1/admin/segments',
        access: requireOperator('segment:read'),
        handler: (c) => json(c, parseQuery(c, z.strictObject({ q: z.string().max(5).optional() }))),
      },
      {
        method: 'DELETE',
        path: '/v1/admin/segments/:id',
        access: requireOperator('segment:write'),
        handler: noContent,
      },
      {
        method: 'POST',
        path: '/v1/admin/api-keys',
        access: requireOperator('apikey:manage', { reauth: true }),
        body: 'json',
        handler: echo,
      },
      {
        method: 'POST',
        path: '/v1/admin/export',
        access: requireOperator(['campaign:read', 'segment:read']),
        body: 'json',
        handler: echo,
      },
      { method: 'GET', path: '/v1/admin/fail/:kind', access: publicAccess(), handler: fail },
      { method: 'GET', path: '/v1/fail/:kind', access: publicAccess(), handler: fail },
    ],
  }
}
