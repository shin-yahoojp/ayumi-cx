import {
  MAX_PUSH_DAILY_OPENS,
  MAX_PUSH_TESTS_LISTED,
  PUSH_COUNTERS,
  actionInputSchema,
  dayKey,
  formatTimestamp,
  normalizedPushContent,
  pageQueryShape,
  parseTimestamp,
  permissionsOf,
  pushCampaignIdSchema,
  pushCampaignInputSchema,
  pushCampaignStatusSchema,
  pushContentProblems,
  pushDefinitionHash,
  pushTestRequestSchema,
  pushTransition,
  querySchema,
  rejectRequestSchema,
  wilsonInterval,
} from '@ayumi-cx/core'
import type {
  ErrorDetail,
  PushAction,
  PushCampaign,
  PushCampaignSummary,
  PushCounters,
  PushDefinition,
  PushReport,
  PushTest,
  PushTransitionContext,
  PushTransitionSuccess,
  RuleGroup,
} from '@ayumi-cx/core'
import { z } from 'zod'
import { getOperator } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError, apiError, rateLimited } from '../../kernel/http/errors.js'
import { json, page, parseBody, parseParam, parseQuery } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { createId } from '../../kernel/ports/random.js'
import { requireOperator } from '../../kernel/security/access.js'
import { nullMap } from '../../storage/documents.js'
import type { QueuedTest } from '../../storage/push.js'
import type { ModuleDeps } from '../deps.js'
import { auditDetailsOf } from '../campaigns/lifecycle.js'
import { audited, auditDenied, isRecentlyAuthenticated } from '../campaigns/shared.js'
import { nameMatches } from '../campaigns/views.js'

export const TESTS_PER_HOUR = 10
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

type ActionType = Exclude<PushAction['type'], 'save' | 'duplicate'>

const ACTIONS: readonly { type: ActionType; permission: Parameters<typeof requireOperator>[0] }[] = [
  { type: 'submit', permission: 'campaign:submit' },
  { type: 'withdraw', permission: 'campaign:read' },
  { type: 'approve', permission: 'campaign:approve' },
  { type: 'reject', permission: 'campaign:approve' },
  { type: 'publish', permission: 'campaign:publish' },
  { type: 'cancel', permission: 'campaign:publish' },
  { type: 'stop', permission: 'campaign:publish' },
  { type: 'archive', permission: 'campaign:archive' },
]

const listQuerySchema = querySchema({
  ...pageQueryShape,
  status: pushCampaignStatusSchema.optional(),
  q: z.string().max(120).optional(),
})

function emptyCounters(): PushCounters {
  return { examined: 0, matched: 0, capped: 0, sent: 0, failed: 0, removed: 0, unknown: 0, opened: 0 }
}

function target(pushCampaign: Pick<PushCampaign, 'id' | 'name'>): {
  type: string
  id: string
  label: string
} {
  return { type: 'push_campaign', id: pushCampaign.id, label: pushCampaign.name }
}

function summaryOf(pushCampaign: PushCampaign): PushCampaignSummary {
  return {
    id: pushCampaign.id,
    name: pushCampaign.name,
    ...(pushCampaign.description === undefined ? {} : { description: pushCampaign.description }),
    status: pushCampaign.status,
    platforms: pushCampaign.definition.platforms,
    ...(pushCampaign.send === undefined ? {} : { dueAt: pushCampaign.send.dueAt }),
    ...(pushCampaign.review === undefined ? {} : { review: pushCampaign.review }),
    updatedAt: pushCampaign.updatedAt,
    updatedBy: pushCampaign.updatedBy,
    version: pushCampaign.version,
  }
}

function actionOf(c: ApiContext, type: ActionType): PushAction {
  if (type === 'reject') {
    const input = parseBody(c, rejectRequestSchema)
    return { type, version: input.version, note: input.note }
  }
  return { type, version: parseBody(c, actionInputSchema).version }
}

function hourKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 13).replace(/[-T]/g, '')
}

export function createPushCampaignRoutes(deps: ModuleDeps): RouteDefinition[] {
  const { config, clock } = deps
  const push = deps.repositories.push
  const linkPolicy = { linkSchemes: config.linkSchemes, allowHttpLinks: config.allowHttpLinks }

  function requireConfigured(): void {
    if (config.push === null) throw apiError('not_found')
  }

  function idParam(c: ApiContext): string {
    return parseParam(c, 'id', pushCampaignIdSchema)
  }

  async function load(id: string): Promise<{ campaign: PushCampaign; archived: boolean }> {
    const found = await push.getCampaign(id)
    if (found === null) throw apiError('not_found')
    if (!found.archived) await repairDue(found.campaign)
    return found
  }

  async function repairDue(pushCampaign: PushCampaign): Promise<void> {
    if (pushCampaign.status !== 'scheduled' && pushCampaign.status !== 'sending') return
    if (!(await push.dueEntryOf(pushCampaign))) await push.putDue(pushCampaign)
  }

  async function segmentRules(definition: PushDefinition): Promise<Record<string, RuleGroup | null>> {
    const rules = nullMap<RuleGroup | null>()
    for (const id of new Set([...definition.segments.include, ...definition.segments.exclude])) {
      const segment = await deps.repositories.segments.get(id)
      rules[id] = segment === null ? null : segment.rule
    }
    return rules
  }

  function contentProblems(definition: PushDefinition): ErrorDetail[] {
    return pushContentProblems(definition.content, linkPolicy).map((problem) => ({
      path: problem.path,
      message: problem.message,
    }))
  }

  function normalized(definition: PushDefinition): PushDefinition {
    if (contentProblems(definition).length > 0) return definition
    return { ...definition, content: normalizedPushContent(definition.content, linkPolicy) }
  }

  async function contextFor(
    c: ApiContext,
    definition: PushDefinition,
    rules: Record<string, RuleGroup | null>,
    type: PushAction['type'],
  ): Promise<PushTransitionContext> {
    const principal = getOperator(c)
    const now = clock.now()
    return {
      actor: { id: principal.operatorId, permissions: permissionsOf(principal.role) },
      approval: config.publishApproval,
      now,
      configured: config.push !== null,
      definitionHash: await pushDefinitionHash(definition, rules),
      problems: contentProblems(definition),
      segmentRules: rules,
      activeApprovers: type === 'approve' ? (await deps.repositories.operators.counts()).activeApprovers : 0,
      recentlyAuthenticated: isRecentlyAuthenticated(principal, now),
    }
  }

  async function transition(
    c: ApiContext,
    pushCampaign: PushCampaign,
    action: PushAction,
    ctx: PushTransitionContext,
  ): Promise<PushTransitionSuccess> {
    const result = pushTransition(pushCampaign, action, ctx)
    if (result.ok) return result
    if (result.code === 'forbidden' || result.code === 'reauth_required') {
      await auditDenied(deps, c, { action: `push.${action.type}`, target: target(pushCampaign) })
    }
    throw new ApiError(result.code, result.details === undefined ? {} : { details: result.details })
  }

  async function commit(result: PushTransitionSuccess): Promise<PushCampaign> {
    const { pushCampaign, effects } = result
    if (effects.includes('create')) return push.createCampaign(pushCampaign)
    if (effects.includes('move_to_archive')) return push.archiveCampaign(pushCampaign)
    const committed = await push.commitCampaign(pushCampaign)
    if (effects.includes('write_due')) await push.putDue(committed)
    if (effects.includes('remove_due')) {
      const dueAt = pushCampaign.send === undefined ? null : parseTimestamp(pushCampaign.send.dueAt)
      if (dueAt !== null) await push.deleteDue(dueAt, pushCampaign.id)
    }
    return committed
  }

  async function apply(c: ApiContext, result: PushTransitionSuccess): Promise<PushCampaign> {
    const subject = {
      action: result.audit.action,
      target: target(result.pushCampaign),
      details: await auditDetailsOf(deps, result),
    }
    return audited(deps, c, subject, () => commit(result))
  }

  async function list(c: ApiContext): Promise<Response> {
    requireConfigured()
    const query = parseQuery(c, listQuerySchema)
    const result = await push.listCampaigns(
      query.status === 'archived',
      query.limit,
      ...(query.cursor === undefined ? [] : [query.cursor]),
    )
    const items = result.items
      .map((item) => item.value)
      .filter(
        (item) =>
          (query.status === undefined || item.status === query.status) && nameMatches(item.name, query.q),
      )
      .map(summaryOf)
    return json(c, page(items, result.cursor))
  }

  async function create(c: ApiContext): Promise<Response> {
    requireConfigured()
    const input = parseBody(c, pushCampaignInputSchema)
    const problems = contentProblems(input.definition)
    if (problems.length > 0) throw new ApiError('validation_failed', { details: problems })
    const definition = normalized(input.definition)
    const principal = getOperator(c)
    const now = formatTimestamp(clock.now())
    const pushCampaign: PushCampaign = {
      id: createId('psh', clock, deps.random),
      name: input.name,
      ...(input.description === undefined ? {} : { description: input.description }),
      status: 'draft',
      definition,
      definitionHash: await pushDefinitionHash(definition, await segmentRules(definition)),
      editors: [principal.operatorId],
      createdAt: now,
      updatedAt: now,
      createdBy: principal.operatorId,
      updatedBy: principal.operatorId,
      version: 1,
    }
    const subject = {
      action: 'push.create',
      target: target(pushCampaign),
      details: { toStatus: 'draft', definitionHash: pushCampaign.definitionHash },
    }
    const created = await audited(deps, c, subject, () => push.createCampaign(pushCampaign))
    return json(c, { pushCampaign: created }, 201)
  }

  async function read(c: ApiContext): Promise<Response> {
    requireConfigured()
    const { campaign } = await load(idParam(c))
    return json(c, { pushCampaign: campaign, registeredDevices: await push.guardCounts() })
  }

  async function update(c: ApiContext): Promise<Response> {
    requireConfigured()
    const input = parseBody(c, pushCampaignInputSchema)
    if (input.version === undefined)
      throw new ApiError('validation_failed', { details: [{ path: 'version', message: 'is required' }] })
    const { campaign } = await load(idParam(c))
    const definition = normalized(input.definition)
    const ctx = await contextFor(c, definition, await segmentRules(definition), 'save')
    const action: PushAction = {
      type: 'save',
      version: input.version,
      name: input.name,
      description: input.description,
      definition,
    }
    return json(c, { pushCampaign: await apply(c, await transition(c, campaign, action, ctx)) })
  }

  async function duplicate(c: ApiContext): Promise<Response> {
    requireConfigured()
    const { campaign } = await load(idParam(c))
    const ctx = await contextFor(c, campaign.definition, await segmentRules(campaign.definition), 'duplicate')
    const id = createId('psh', clock, deps.random)
    const result = await transition(c, campaign, { type: 'duplicate', id }, ctx)
    return json(c, { pushCampaign: await apply(c, result) }, 201)
  }

  async function act(c: ApiContext, type: ActionType): Promise<Response> {
    requireConfigured()
    const action = actionOf(c, type)
    const { campaign } = await load(idParam(c))
    const rules = await segmentRules(campaign.definition)
    const ctx = await contextFor(c, campaign.definition, rules, type)
    const result = await transition(c, campaign, action, ctx)
    return json(c, { pushCampaign: await apply(c, result) })
  }

  async function test(c: ApiContext): Promise<Response> {
    requireConfigured()
    const { visitorId } = parseBody(c, pushTestRequestSchema)
    const { campaign, archived } = await load(idParam(c))
    if (archived || (campaign.status !== 'draft' && campaign.status !== 'in_review'))
      throw apiError('invalid_state')
    const problems = contentProblems(campaign.definition)
    if (problems.length > 0) throw new ApiError('validation_failed', { details: problems })
    const device = await push.device(visitorId)
    if (device === null || !campaign.definition.platforms.includes(device.value.p))
      throw apiError('invalid_state')
    const principal = getOperator(c)
    const now = clock.now()
    const hour = hourKey(now)
    if ((await push.testCount(principal.operatorId, hour)) >= TESTS_PER_HOUR) {
      throw rateLimited(Math.ceil((HOUR_MS - (now % HOUR_MS)) / 1000))
    }
    const content = campaign.definition.content
    const pushTest: PushTest = {
      id: createId('tst', clock, deps.random),
      pushCampaignId: campaign.id,
      platform: device.value.p,
      status: 'queued',
      requestedAt: formatTimestamp(now),
      requestedBy: principal.operatorId,
    }
    const queued: QueuedTest = {
      id: pushTest.id,
      pushCampaignId: campaign.id,
      visitorId,
      platform: device.value.p,
      title: content.title,
      body: content.body,
      ...(content.link === undefined ? {} : { link: content.link }),
    }
    const subject = { action: 'push.test', target: target(campaign), details: { platform: device.value.p } }
    await audited(deps, c, subject, async () => {
      await push.countTest(principal.operatorId, hour, now)
      await push.putTest(pushTest, now)
      await push.queueTest(queued, now, now)
    })
    return json(c, { test: pushTest }, 202)
  }

  async function tests(c: ApiContext): Promise<Response> {
    requireConfigured()
    const { campaign } = await load(idParam(c))
    const since = clock.now() - DAY_MS
    const recent = (await push.tests(campaign.id))
      .filter((entry) => (parseTimestamp(entry.requestedAt) ?? 0) >= since)
      .sort((a, b) => (a.requestedAt < b.requestedAt ? 1 : a.requestedAt > b.requestedAt ? -1 : 0))
      .slice(0, MAX_PUSH_TESTS_LISTED)
    return json(c, { tests: recent })
  }

  async function report(c: ApiContext): Promise<Response> {
    requireConfigured()
    const { campaign } = await load(idParam(c))
    const platforms = await push.totals(campaign.id)
    const opens = await push.opens(campaign.id)
    const totals = emptyCounters()
    const startedAt = campaign.send?.startedAt === undefined ? null : parseTimestamp(campaign.send.startedAt)
    const firstDay = startedAt === null ? null : dayKey(startedAt, config.timezone)
    for (const [day, counts] of opens) {
      if (firstDay !== null && day < firstDay) continue
      for (const platform of ['ios', 'android'] as const) {
        const entry = (platforms[platform] ??= emptyCounters())
        entry.opened += counts[platform]
      }
    }
    for (const platform of ['ios', 'android'] as const) {
      const entry = platforms[platform]
      if (entry === undefined) continue
      for (const name of PUSH_COUNTERS) totals[name] += entry[name]
    }
    const dailyOpens = [...opens.entries()]
      .filter(([day]) => firstDay === null || day >= firstDay)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, MAX_PUSH_DAILY_OPENS)
      .map(([day, counts]) => ({ day, opened: counts.ios + counts.android }))
    const result: PushReport = {
      pushCampaignId: campaign.id,
      name: campaign.name,
      status: campaign.status,
      ...(campaign.send === undefined ? {} : { send: campaign.send }),
      platforms,
      totals,
      openRate: totals.sent === 0 ? null : wilsonInterval(Math.min(totals.opened, totals.sent), totals.sent),
      dailyOpens,
    }
    return json(c, result)
  }

  async function status(c: ApiContext): Promise<Response> {
    const settings = config.push
    if (settings === null) throw apiError('not_found')
    const now = clock.now()
    const day = dayKey(now, config.timezone)
    const devices = await push.guardCounts()
    const heartbeat = (await push.dueList(0, 1)).heartbeat
    return json(c, {
      devices,
      today: { day, examined: await push.budget(day), limit: settings.dailyLimit },
      ...(heartbeat === null ? {} : { heartbeatAt: heartbeat.value.at }),
    })
  }

  const readAccess = requireOperator('campaign:read')
  const routes: RouteDefinition[] = [
    { method: 'GET', path: '/v1/admin/push-campaigns', access: readAccess, handler: list },
    {
      method: 'POST',
      path: '/v1/admin/push-campaigns',
      access: requireOperator('campaign:write'),
      body: 'json',
      handler: create,
    },
    { method: 'GET', path: '/v1/admin/push-campaigns/:id', access: readAccess, handler: read },
    {
      method: 'PUT',
      path: '/v1/admin/push-campaigns/:id',
      access: requireOperator('campaign:write'),
      body: 'json',
      handler: update,
    },
    {
      method: 'POST',
      path: '/v1/admin/push-campaigns/:id/duplicate',
      access: requireOperator('campaign:write'),
      handler: duplicate,
    },
    {
      method: 'POST',
      path: '/v1/admin/push-campaigns/:id/test',
      access: requireOperator('campaign:publish'),
      body: 'json',
      handler: test,
    },
    { method: 'GET', path: '/v1/admin/push-campaigns/:id/tests', access: readAccess, handler: tests },
    {
      method: 'GET',
      path: '/v1/admin/analytics/push-campaigns/:id',
      access: requireOperator('analytics:read'),
      handler: report,
    },
    {
      method: 'GET',
      path: '/v1/admin/push/status',
      access: requireOperator('settings:read'),
      handler: status,
    },
  ]
  for (const { type, permission } of ACTIONS) {
    routes.push({
      method: 'POST',
      path: `/v1/admin/push-campaigns/:id/${type}`,
      access: requireOperator(permission),
      body: 'json',
      handler: (c) => act(c, type),
    })
  }
  return routes
}
