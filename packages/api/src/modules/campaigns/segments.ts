import {
  canonicalJson,
  customEventNameSchema,
  normalizeSegmentName,
  segmentCreateRequestSchema,
  segmentDeleteQuerySchema,
  segmentIdSchema,
  segmentListQuerySchema,
  segmentUpdateRequestSchema,
} from '@ayumi-cx/core'
import type { Segment, SegmentUsage } from '@ayumi-cx/core'
import { getOperator } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError, validationFailed } from '../../kernel/http/errors.js'
import { json, noContent, page, parseBody, parseParam, parseQuery } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { createId } from '../../kernel/ports/random.js'
import { requireOperator } from '../../kernel/security/access.js'
import type { ListedCampaign } from '../../storage/campaigns.js'
import type { ModuleDeps } from '../deps.js'
import { definitionEventNames, pseudonymizeRule, registerReferencedNames, ruleEventNames } from './rules.js'
import { audited, nowStamp, toApiError } from './shared.js'
import { nameMatches } from './views.js'

const SEGMENT_CURSOR_PATTERN = /^s1\.([0-9]{1,4})$/

function segmentTarget(segment: Pick<Segment, 'id' | 'name'>): { type: string; id: string; label: string } {
  return { type: 'segment', id: segment.id, label: segment.name }
}

function byName(left: Segment, right: Segment): number {
  const a = normalizeSegmentName(left.name)
  const b = normalizeSegmentName(right.name)
  if (a !== b) return a < b ? -1 : 1
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

function offsetOf(cursor: string | undefined): number {
  if (cursor === undefined) return 0
  const match = SEGMENT_CURSOR_PATTERN.exec(cursor)
  if (match?.[1] === undefined) throw validationFailed('cursor', 'is not a valid cursor')
  return Number(match[1])
}

function referencesSegment(item: ListedCampaign, id: string): boolean {
  const segments = item.record.campaign.definition.targeting.segments
  return segments.include.includes(id) || segments.exclude.includes(id)
}

function usageOf(item: ListedCampaign, segment: Segment): SegmentUsage | null {
  const working = referencesSegment(item, segment.id)
  const frozen = item.record.snapshot?.segments
  const live = frozen !== undefined && Object.hasOwn(frozen, segment.id)
  if (!working && !live) return null
  const liveRuleDiffers = live && canonicalJson(frozen[segment.id] ?? null) !== canonicalJson(segment.rule)
  const campaign = item.record.campaign
  return {
    campaignId: campaign.id,
    name: campaign.name,
    status: campaign.status,
    working,
    live,
    liveRuleDiffers,
  }
}

export function createSegmentRoutes(deps: ModuleDeps): RouteDefinition[] {
  async function registerNames(names: readonly string[]): Promise<void> {
    try {
      await registerReferencedNames(deps, names)
    } catch (error) {
      throw toApiError(error)
    }
  }

  async function loadSegment(id: string): Promise<Segment> {
    const segment = await deps.repositories.segments.get(id)
    if (segment === null) throw new ApiError('not_found')
    return segment
  }

  async function list(c: ApiContext): Promise<Response> {
    const query = parseQuery(c, segmentListQuerySchema)
    const offset = offsetOf(query.cursor)
    const segments = (await deps.repositories.segments.list())
      .filter((segment) => nameMatches(segment.name, query.q))
      .sort(byName)
    const items = segments.slice(offset, offset + query.limit)
    const end = offset + items.length
    return json(c, page(items, end < segments.length ? `s1.${String(end)}` : null))
  }

  async function read(c: ApiContext): Promise<Response> {
    const segment = await loadSegment(parseParam(c, 'id', segmentIdSchema))
    const usedBy: SegmentUsage[] = []
    for (const item of await deps.repositories.campaigns.listAll({ archived: false })) {
      const usage = usageOf(item, segment)
      if (usage !== null) usedBy.push(usage)
    }
    return json(c, { segment, usedBy })
  }

  async function create(c: ApiContext): Promise<Response> {
    const input = parseBody(c, segmentCreateRequestSchema)
    const principal = getOperator(c)
    const rule = await pseudonymizeRule(deps, input.rule, 'rule')
    const now = nowStamp(deps)
    const segment: Segment = {
      id: createId('seg', deps.clock, deps.random),
      name: input.name,
      ...(input.description === undefined ? {} : { description: input.description }),
      rule,
      createdAt: now,
      updatedAt: now,
      createdBy: principal.operatorId,
      updatedBy: principal.operatorId,
      version: 1,
    }
    const subject = { action: 'segment.create', target: segmentTarget(segment) }
    const created = await audited(deps, c, subject, async () => {
      await registerNames(ruleEventNames(rule))
      return deps.repositories.segments.create(segment)
    })
    return json(c, { segment: created }, 201)
  }

  async function update(c: ApiContext): Promise<Response> {
    const id = parseParam(c, 'id', segmentIdSchema)
    const input = parseBody(c, segmentUpdateRequestSchema)
    const existing = await loadSegment(id)
    if (existing.version !== input.version) throw new ApiError('version_conflict')
    const principal = getOperator(c)
    const rule = await pseudonymizeRule(deps, input.rule, 'rule')
    const { description: _description, ...rest } = existing
    const segment: Segment = {
      ...rest,
      name: input.name,
      ...(input.description === undefined ? {} : { description: input.description }),
      rule,
      updatedAt: nowStamp(deps),
      updatedBy: principal.operatorId,
    }
    const subject = { action: 'segment.update', target: segmentTarget(segment) }
    const updated = await audited(deps, c, subject, async () => {
      await registerNames(ruleEventNames(rule))
      return deps.repositories.segments.update(segment, input.version)
    })
    return json(c, { segment: updated })
  }

  async function remove(c: ApiContext): Promise<Response> {
    const id = parseParam(c, 'id', segmentIdSchema)
    const { version } = parseQuery(c, segmentDeleteQuerySchema)
    const segment = await loadSegment(id)
    if (segment.version !== version) throw new ApiError('version_conflict')
    const users = (await deps.repositories.campaigns.listAll({ archived: false }))
      .filter((item) => referencesSegment(item, id))
      .map((item) => ({ path: 'campaigns', message: item.record.campaign.id }))
    if (users.length > 0) throw new ApiError('segment_in_use', { details: users })
    const subject = { action: 'segment.delete', target: segmentTarget(segment) }
    await audited(deps, c, subject, () => deps.repositories.segments.remove(id, version))
    return noContent(c)
  }

  async function listNames(c: ApiContext): Promise<Response> {
    const names = await deps.repositories.eventNames.list()
    names.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    return json(c, { items: names })
  }

  async function referencedNames(): Promise<Set<string>> {
    const names = new Set<string>()
    for (const segment of await deps.repositories.segments.list()) {
      for (const name of ruleEventNames(segment.rule)) names.add(name)
    }
    for (const item of await deps.repositories.campaigns.listAll({ archived: false })) {
      for (const name of definitionEventNames(item.record.campaign.definition)) names.add(name)
      const snapshot = item.record.snapshot
      if (snapshot === undefined) continue
      for (const name of definitionEventNames(snapshot.definition)) names.add(name)
      for (const rule of Object.values(snapshot.segments)) {
        if (rule !== null) for (const name of ruleEventNames(rule)) names.add(name)
      }
    }
    return names
  }

  async function removeName(c: ApiContext): Promise<Response> {
    const name = parseParam(c, 'name', customEventNameSchema)
    const registered = await deps.repositories.eventNames.list()
    if (!registered.some((entry) => entry.name === name)) throw new ApiError('not_found')
    if ((await referencedNames()).has(name)) throw new ApiError('segment_in_use')
    const subject = { action: 'event_name.delete', target: { type: 'event_name', id: name } }
    await audited(deps, c, subject, () => deps.repositories.eventNames.remove(name))
    return noContent(c)
  }

  const readAccess = requireOperator('segment:read', { apiKey: true })
  const writeAccess = requireOperator('segment:write')
  return [
    { method: 'GET', path: '/v1/admin/segments', access: readAccess, handler: list },
    { method: 'POST', path: '/v1/admin/segments', access: writeAccess, body: 'json', handler: create },
    { method: 'GET', path: '/v1/admin/segments/:id', access: readAccess, handler: read },
    { method: 'PUT', path: '/v1/admin/segments/:id', access: writeAccess, body: 'json', handler: update },
    { method: 'DELETE', path: '/v1/admin/segments/:id', access: writeAccess, handler: remove },
    { method: 'GET', path: '/v1/admin/event-names', access: readAccess, handler: listNames },
    { method: 'DELETE', path: '/v1/admin/event-names/:name', access: writeAccess, handler: removeName },
  ]
}
