import { createUlid } from '../../kernel/ports/random.js'
import { emailContactSchema, emailDraftSchema, formatTimestamp, ulidSchema } from '@ayumi-cx/core'
import { z } from 'zod'
import { getClientAddress, getOperator } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError } from '../../kernel/http/errors.js'
import { json, noContent, parseBody, parsePageQuery } from '../../kernel/http/responses.js'
import type { ApiModule } from '../../kernel/http/routes.js'
import { requireApiKey, requireOperator, publicAccess } from '../../kernel/security/access.js'
import { ignoreConflict } from '../../storage/documents.js'
import type { ModuleDeps } from '../deps.js'
import { audit } from '../operator-audit.js'
import {
  EMAIL_CAMPAIGNS,
  EMAIL_READY,
  readCampaign,
  saveCampaign,
  campaignRecordSchema,
} from './campaigns.js'
import { saveContact, unsubscribe } from '../email-contacts.js'

export function createEmailModule(deps: ModuleDeps): ApiModule {
  const enabled = () => {
    if (!deps.config.email) throw new ApiError('not_found')
    return deps.config.email
  }
  function limited(c: ApiContext) {
    const decision = deps.rateLimiter
      .get('email_public', { burst: 60, refillPerSecond: 2 })
      .take(getClientAddress(c).limiterKey)
    if (!decision.allowed)
      throw new ApiError('rate_limited', { retryAfterSeconds: decision.retryAfterSeconds })
  }
  return {
    name: 'email',
    routes: [
      {
        method: 'POST',
        path: '/v1/server/email/contacts',
        access: requireApiKey('email:write'),
        body: 'json',
        before: limited,
        handler: async (c) => {
          enabled()
          await saveContact(deps, parseBody(c, emailContactSchema))
          return noContent(c)
        },
      },
      {
        method: 'POST',
        path: '/v1/email/unsubscribe',
        access: publicAccess(),
        body: 'json',
        before: limited,
        handler: async (c) => {
          await unsubscribe(deps, parseBody(c, z.strictObject({ token: z.string().min(1).max(512) })).token)
          return noContent(c)
        },
      },
      {
        method: 'GET',
        path: '/v1/admin/email',
        access: requireOperator('campaign:read'),
        handler: async (c) => {
          const config = deps.config.email
          const options = parsePageQuery(c)
          const result = config
            ? await deps.store.query(EMAIL_CAMPAIGNS, {
                limit: options.limit,
                ...(options.cursor ? { cursor: options.cursor } : {}),
              })
            : { items: [], cursor: null }
          return json(c, {
            from: config?.from ?? null,
            monthlyLimit: config?.monthlyLimit ?? 0,
            campaigns: result.items.map((item) => campaignRecordSchema.parse(item.data).campaign),
            nextCursor: result.cursor,
          })
        },
      },
      {
        method: 'POST',
        path: '/v1/admin/email',
        access: requireOperator('campaign:write'),
        body: 'json',
        handler: async (c) => {
          const config = enabled()
          const draft = parseBody(c, emailDraftSchema)
          if (draft.segmentId && !(await deps.repositories.segments.get(draft.segmentId)))
            throw new ApiError('not_found')
          const campaign = {
            ...draft,
            id: createUlid(deps.clock, deps.random),
            from: config.from,
            createdBy: getOperator(c).operatorId,
            createdAt: formatTimestamp(deps.clock.now()),
            state: 'draft' as const,
            accepted: 0,
            rejected: 0,
            unknown: 0,
            skipped: 0,
          }
          await audit(deps, c, { action: 'email.create', details: { campaign: campaign.id } })
          await saveCampaign(deps, { campaign, rule: null, approvedAt: null, cursor: null, pending: null })
          return json(c, campaign, 201)
        },
      },
      {
        method: 'POST',
        path: '/v1/admin/email/:id/approve',
        access: requireOperator('campaign:publish', { reauth: true }),
        handler: async (c) => {
          const config = enabled()
          const id = ulidSchema.safeParse(c.req.param('id'))
          if (!id.success) throw new ApiError('not_found')
          const record = await readCampaign(deps, id.data)
          if (!record) throw new ApiError('not_found')
          const { campaign } = record.value
          if (campaign.state !== 'draft' || campaign.from !== config.from) throw new ApiError('invalid_state')
          if (deps.config.publishApproval === 'required' && campaign.createdBy === getOperator(c).operatorId)
            throw new ApiError('forbidden')
          const segment = campaign.segmentId ? await deps.repositories.segments.get(campaign.segmentId) : null
          if (campaign.segmentId && !segment) throw new ApiError('not_found')
          await audit(deps, c, { action: 'email.approve', details: { campaign: campaign.id } })
          await ignoreConflict(() =>
            deps.store.put({ pk: EMAIL_READY, sk: campaign.id, data: {} }, { ifAbsent: true }),
          )
          const saved = await ignoreConflict(() =>
            saveCampaign(
              deps,
              {
                ...record.value,
                campaign: { ...campaign, state: 'approved' },
                rule: segment?.rule ?? null,
                approvedAt: deps.clock.now(),
              },
              record.version,
            ),
          )
          if (!saved) throw new ApiError('version_conflict')
          return noContent(c)
        },
      },
    ],
  }
}
