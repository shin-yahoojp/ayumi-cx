import {
  actionInputSchema,
  campaignInputSchema,
  campaignListQuerySchema,
  campaignUpdateRequestSchema,
  definitionHash,
  duplicateDefinition,
  rejectRequestSchema,
} from '@ayumi-cx/core'
import type { Campaign, CampaignAction, CampaignSummary, LiveSnapshot, RuleGroup } from '@ayumi-cx/core'
import { getOperator } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError } from '../../kernel/http/errors.js'
import { json, page, parseBody, parseQuery } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { createId } from '../../kernel/ports/random.js'
import { requireOperator } from '../../kernel/security/access.js'
import type { LoadedCampaign } from '../../storage/campaigns.js'
import { nullMap } from '../../storage/documents.js'
import type { ModuleDeps } from '../deps.js'
import { NEW_VARIANT_IDS, assertSavable, prepareDefinition, sanitizeDefinition } from './content.js'
import { assertImagesStored } from './images.js'
import {
  auditDetailsOf,
  campaignTarget,
  snapshotRules,
  transitionContext,
  transitionOrFail,
} from './lifecycle.js'
import { definitionEventNames, registerReferencedNames } from './rules.js'
import { audited, campaignIdParam, loadCampaign, nowStamp, segmentRulesFor, toApiError } from './shared.js'
import { campaignView, nameMatches, summaryOf } from './views.js'

type ActionType = Exclude<CampaignAction['type'], 'save' | 'duplicate'>

const IMAGE_CHECKED_ACTIONS: readonly ActionType[] = ['submit', 'approve', 'publish']

const ACTIONS: readonly { type: ActionType; permission: Parameters<typeof requireOperator>[0] }[] = [
  { type: 'submit', permission: 'campaign:submit' },
  { type: 'withdraw', permission: 'campaign:read' },
  { type: 'approve', permission: 'campaign:approve' },
  { type: 'reject', permission: 'campaign:approve' },
  { type: 'publish', permission: 'campaign:publish' },
  { type: 'pause', permission: 'campaign:publish' },
  { type: 'archive', permission: 'campaign:archive' },
]

async function registerNames(deps: ModuleDeps, names: readonly string[]): Promise<void> {
  try {
    await registerReferencedNames(deps, names)
  } catch (error) {
    throw toApiError(error)
  }
}

function actionOf(c: ApiContext, type: ActionType): CampaignAction {
  if (type === 'reject') {
    const input = parseBody(c, rejectRequestSchema)
    return { type, version: input.version, note: input.note }
  }
  const input = parseBody(c, actionInputSchema)
  return { type, version: input.version }
}

export function createCampaignRoutes(deps: ModuleDeps): RouteDefinition[] {
  async function list(c: ApiContext): Promise<Response> {
    const query = parseQuery(c, campaignListQuerySchema)
    const archived = query.status === 'archived'
    const result = await deps.repositories.campaigns.list({
      archived,
      limit: query.limit,
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
    })
    const items: CampaignSummary[] = []
    for (const item of result.items) {
      const campaign = item.record.campaign
      if (query.status !== undefined && campaign.status !== query.status) continue
      if (!nameMatches(campaign.name, query.q)) continue
      items.push(summaryOf(item.record, item.version))
    }
    const response = page(items, result.cursor)
    if (query.counts !== true || query.cursor !== undefined) return json(c, response)
    const counts = await deps.repositories.campaigns.countByStatus(archived ? undefined : result)
    return json(c, { ...response, counts })
  }

  async function read(c: ApiContext): Promise<Response> {
    const loaded = await loadCampaign(deps, campaignIdParam(c))
    return json(c, { campaign: await campaignView(deps, loaded) })
  }

  async function readLive(c: ApiContext): Promise<Response> {
    const loaded = await loadCampaign(deps, campaignIdParam(c))
    const live = loaded.campaign.live
    if (loaded.snapshot === null || live === undefined) throw new ApiError('not_found')
    const segments = nullMap<RuleGroup>()
    for (const [id, rule] of Object.entries(loaded.snapshot.segments)) if (rule !== null) segments[id] = rule
    const snapshot: LiveSnapshot = { definition: loaded.snapshot.definition, segments, live }
    return json(c, snapshot)
  }

  async function create(c: ApiContext): Promise<Response> {
    const input = parseBody(c, campaignInputSchema)
    const principal = getOperator(c)
    const prepared = await prepareDefinition(deps, input.definition, NEW_VARIANT_IDS)
    assertSavable(deps, prepared.definition)
    await assertImagesStored(deps, prepared.definition)
    const rules = await segmentRulesFor(deps, prepared.definition.targeting)
    const now = nowStamp(deps)
    const campaign: Campaign = {
      id: createId('cmp', deps.clock, deps.random),
      name: input.name,
      ...(input.description === undefined ? {} : { description: input.description }),
      status: 'draft',
      definition: prepared.definition,
      definitionHash: await definitionHash(prepared.definition, rules),
      revisions: [],
      editors: [principal.operatorId],
      sanitizer: await deps.sanitizerStamp(),
      warnings: [],
      createdAt: now,
      updatedAt: now,
      createdBy: principal.operatorId,
      updatedBy: principal.operatorId,
      version: 1,
    }
    const subject = {
      action: 'campaign.create',
      target: campaignTarget(campaign),
      details: { toStatus: 'draft', definitionHash: campaign.definitionHash },
    }
    const created = await audited(deps, c, subject, async () => {
      await registerNames(deps, definitionEventNames(prepared.definition))
      return deps.repositories.campaigns.create(campaign)
    })
    return json(c, { campaign: await campaignView(deps, created), sanitization: prepared.sanitization }, 201)
  }

  async function update(c: ApiContext): Promise<Response> {
    const id = campaignIdParam(c)
    const input = parseBody(c, campaignUpdateRequestSchema)
    const loaded = await loadCampaign(deps, id)
    const reuse = new Set(loaded.campaign.definition.variants.map((variant) => variant.id))
    for (const variant of loaded.snapshot?.definition.variants ?? []) reuse.add(variant.id)
    const prepared = await prepareDefinition(deps, input.definition, { reuse })
    const rules = await segmentRulesFor(deps, prepared.definition.targeting)
    const ctx = await transitionContext(deps, c, loaded, id, prepared.definition, rules, 'save')
    const action: CampaignAction = {
      type: 'save',
      version: input.version,
      name: input.name,
      ...(input.description === undefined ? {} : { description: input.description }),
      definition: prepared.definition,
    }
    const result = await transitionOrFail(deps, c, loaded.campaign, action, ctx)
    await assertImagesStored(deps, prepared.definition)
    const applied = loaded.campaign.status === 'draft' || loaded.campaign.status === 'paused'
    const next = applied ? { ...result.campaign, sanitizer: await deps.sanitizerStamp() } : result.campaign
    const subject = {
      action: result.audit.action,
      target: campaignTarget(next),
      details: await auditDetailsOf(deps, result),
    }
    const committed = await audited(deps, c, subject, async () => {
      if (applied) await registerNames(deps, definitionEventNames(prepared.definition))
      return deps.repositories.campaigns.commit(loaded, next, result.effects)
    })
    return json(c, {
      campaign: await campaignView(deps, committed),
      sanitization: applied ? prepared.sanitization : [],
    })
  }

  async function duplicate(c: ApiContext): Promise<Response> {
    const loaded = await loadCampaign(deps, campaignIdParam(c))
    const sanitized = sanitizeDefinition(deps, loaded.campaign.definition)
    const source: Campaign = { ...loaded.campaign, definition: sanitized.definition }
    const id = createId('cmp', deps.clock, deps.random)
    const variantIds = source.definition.variants.map(() => createId('var', deps.clock, deps.random))
    const copy = duplicateDefinition(source.definition, variantIds)
    const rules = await segmentRulesFor(deps, copy.targeting)
    const ctx = await transitionContext(deps, c, null, id, copy, rules, 'duplicate')
    const result = await transitionOrFail(deps, c, source, { type: 'duplicate', id, variantIds }, ctx)
    await assertImagesStored(deps, copy)
    const next: Campaign = { ...result.campaign, sanitizer: await deps.sanitizerStamp() }
    const renamed = new Map(
      source.definition.variants.map((variant, index) => [variant.id, variantIds[index]]),
    )
    const sanitization = sanitized.sanitization.map((report) => ({
      ...report,
      variantId: renamed.get(report.variantId) ?? report.variantId,
    }))
    const subject = {
      action: result.audit.action,
      target: campaignTarget(next),
      details: await auditDetailsOf(deps, result),
    }
    const created = await audited(deps, c, subject, async () => {
      await registerNames(deps, definitionEventNames(next.definition))
      return deps.repositories.campaigns.create(next)
    })
    return json(c, { campaign: await campaignView(deps, created), sanitization }, 201)
  }

  async function act(c: ApiContext, type: ActionType): Promise<Response> {
    const id = campaignIdParam(c)
    const action = actionOf(c, type)
    const loaded = await loadCampaign(deps, id)
    const definition = loaded.campaign.definition
    const rules = await segmentRulesFor(deps, definition.targeting)
    const ctx = await transitionContext(deps, c, loaded, id, definition, rules, type)
    const result = await transitionOrFail(deps, c, loaded.campaign, action, ctx)
    if (IMAGE_CHECKED_ACTIONS.includes(type)) await assertImagesStored(deps, definition)
    const subject = {
      action: result.audit.action,
      target: campaignTarget(result.campaign),
      details: await auditDetailsOf(deps, result),
    }
    const committed: LoadedCampaign = await audited(deps, c, subject, () =>
      deps.repositories.campaigns.commit(loaded, result.campaign, result.effects, {
        segments: snapshotRules(definition, rules),
      }),
    )
    return json(c, { campaign: await campaignView(deps, committed) })
  }

  const read_ = requireOperator('campaign:read', { apiKey: true })
  const routes: RouteDefinition[] = [
    { method: 'GET', path: '/v1/admin/campaigns', access: read_, handler: list },
    { method: 'GET', path: '/v1/admin/campaigns/:id', access: read_, handler: read },
    { method: 'GET', path: '/v1/admin/campaigns/:id/live', access: read_, handler: readLive },
    {
      method: 'POST',
      path: '/v1/admin/campaigns',
      access: requireOperator('campaign:write'),
      body: 'large-json',
      handler: create,
    },
    {
      method: 'PUT',
      path: '/v1/admin/campaigns/:id',
      access: requireOperator('campaign:write'),
      body: 'large-json',
      handler: update,
    },
    {
      method: 'POST',
      path: '/v1/admin/campaigns/:id/duplicate',
      access: requireOperator('campaign:write'),
      handler: duplicate,
    },
  ]
  for (const { type, permission } of ACTIONS) {
    routes.push({
      method: 'POST',
      path: `/v1/admin/campaigns/:id/${type}`,
      access: requireOperator(permission),
      body: 'json',
      handler: (c) => act(c, type),
    })
  }
  return routes
}
