import {
  MAX_CAMPAIGN_BODY_BYTES,
  MAX_SEGMENTS,
  definitionHash,
  exportRequestSchema,
  formatTimestamp,
  importBundleSchema,
  importQuerySchema,
  normalizeSegmentName,
  utf8Encode,
} from '@ayumi-cx/core'
import type {
  BundleCampaign,
  BundleSegment,
  Campaign,
  Definition,
  ErrorDetail,
  ImportBundle,
  ImportResult,
  RuleGroup,
  SanitizationReport,
  Segment,
} from '@ayumi-cx/core'
import { getOperator } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError } from '../../kernel/http/errors.js'
import { json, parseBody, parseQuery } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { createId } from '../../kernel/ports/random.js'
import { requireOperator } from '../../kernel/security/access.js'
import { MAX_ACTIVE_CAMPAIGNS } from '../../storage/campaigns.js'
import type { ModuleDeps } from '../deps.js'
import { NEW_VARIANT_IDS, prepareDefinition, saveProblems } from './content.js'
import { unstoredImages } from './images.js'
import { campaignTarget } from './lifecycle.js'
import { definitionEventNames, pseudonymizeRule, registerReferencedNames, ruleEventNames } from './rules.js'
import { audited, nowStamp, referencedSegmentIds, segmentRulesFor } from './shared.js'

interface SegmentPlan {
  readonly bundle: BundleSegment
  readonly action: 'create' | 'reuse'
  readonly id: string
  readonly rule: RuleGroup
}

interface CampaignPlan {
  readonly bundle: BundleCampaign
  readonly definition: Definition | null
  readonly sanitization: SanitizationReport[]
  readonly problems: ErrorDetail[]
}

function bundleBytes(bundle: ImportBundle): number {
  return utf8Encode(JSON.stringify(bundle)).length
}

function exportedCampaign(campaign: Campaign): BundleCampaign {
  const { variants, ...definition } = campaign.definition
  return {
    name: campaign.name,
    ...(campaign.description === undefined ? {} : { description: campaign.description }),
    definition: { ...definition, variants: variants.map(({ id: _id, ...variant }) => variant) },
  }
}

function exportedSegment(segment: Segment): BundleSegment {
  return {
    ref: segment.id,
    name: segment.name,
    ...(segment.description === undefined ? {} : { description: segment.description }),
    rule: segment.rule,
  }
}

function problemsOf(error: unknown): ErrorDetail[] {
  if (error instanceof ApiError && error.code === 'validation_failed') return [...error.details]
  throw error
}

export function createBundleRoutes(deps: ModuleDeps): RouteDefinition[] {
  async function loadForExport(
    ids: readonly string[],
  ): Promise<{ campaigns: Campaign[]; segments: Map<string, Segment> }> {
    const campaigns: Campaign[] = []
    const segments = new Map<string, Segment>()
    for (const [index, id] of ids.entries()) {
      const loaded = await deps.repositories.campaigns.get(id)
      if (loaded === null) {
        throw new ApiError('not_found', { details: [{ path: `campaignIds.${String(index)}`, message: id }] })
      }
      for (const segmentId of referencedSegmentIds(loaded.campaign.definition.targeting)) {
        if (segments.has(segmentId)) continue
        const segment = await deps.repositories.segments.get(segmentId)
        if (segment === null) {
          const path = `campaignIds.${String(index)}`
          throw new ApiError('invalid_state', {
            details: [{ path, message: 'references a segment that no longer exists' }],
          })
        }
        segments.set(segmentId, segment)
      }
      campaigns.push(loaded.campaign)
    }
    return { campaigns, segments }
  }

  function buildBundle(campaigns: readonly Campaign[], segments: ReadonlyMap<string, Segment>): ImportBundle {
    const used = new Set(campaigns.flatMap((campaign) => referencedSegmentIds(campaign.definition.targeting)))
    return {
      format: 'ayumi-import',
      version: 1,
      generatedAt: nowStamp(deps),
      segments: [...segments.values()].filter((segment) => used.has(segment.id)).map(exportedSegment),
      campaigns: campaigns.map(exportedCampaign),
    }
  }

  function fittingCount(campaigns: readonly Campaign[], segments: ReadonlyMap<string, Segment>): number {
    let fitting = 0
    for (let count = 1; count <= campaigns.length; count += 1) {
      if (bundleBytes(buildBundle(campaigns.slice(0, count), segments)) > MAX_CAMPAIGN_BODY_BYTES) break
      fitting = count
    }
    return fitting
  }

  async function exportBundle(c: ApiContext): Promise<Response> {
    const input = parseBody(c, exportRequestSchema)
    const { campaigns, segments } = await loadForExport(input.campaignIds)
    const subject = {
      action: 'campaign.export',
      details: { campaigns: campaigns.length, segments: segments.size },
    }
    const bundle = await audited(deps, c, subject, () => {
      const built = buildBundle(campaigns, segments)
      if (bundleBytes(built) <= MAX_CAMPAIGN_BODY_BYTES) return Promise.resolve(built)
      const fit = String(fittingCount(campaigns, segments))
      return Promise.reject(
        new ApiError('limit_exceeded', { details: [{ path: 'campaignIds', message: fit }] }),
      )
    })
    return json(c, bundle)
  }

  async function planSegments(bundle: ImportBundle): Promise<SegmentPlan[]> {
    const known = new Map<string, string>()
    for (const segment of await deps.repositories.segments.list()) {
      known.set(normalizeSegmentName(segment.name), segment.id)
    }
    const plans: SegmentPlan[] = []
    for (const [index, segment] of bundle.segments.entries()) {
      const normalized = normalizeSegmentName(segment.name)
      const existing = known.get(normalized)
      const rule = await pseudonymizeRule(deps, segment.rule, `segments.${String(index)}.rule`)
      if (existing !== undefined) {
        plans.push({ bundle: segment, action: 'reuse', id: existing, rule })
        continue
      }
      const id = createId('seg', deps.clock, deps.random)
      known.set(normalized, id)
      plans.push({ bundle: segment, action: 'create', id, rule })
    }
    return plans
  }

  async function planCampaign(
    campaign: BundleCampaign,
    refs: ReadonlyMap<string, string>,
  ): Promise<CampaignPlan> {
    const mapRefs = (list: readonly string[]): string[] => list.map((ref) => refs.get(ref) ?? ref)
    const segments = campaign.definition.targeting.segments
    const input = {
      ...campaign.definition,
      targeting: {
        ...campaign.definition.targeting,
        segments: { ...segments, include: mapRefs(segments.include), exclude: mapRefs(segments.exclude) },
      },
    }
    try {
      const prepared = await prepareDefinition(deps, input, NEW_VARIANT_IDS)
      const unstored = await unstoredImages(deps, prepared.definition)
      const problems = [
        ...saveProblems(deps, prepared.definition),
        ...unstored.map((id) => ({ path: 'images', message: id })),
      ]
      const definition = problems.length === 0 ? prepared.definition : null
      return { bundle: campaign, definition, sanitization: prepared.sanitization, problems }
    } catch (error) {
      return { bundle: campaign, definition: null, sanitization: [], problems: problemsOf(error) }
    }
  }

  async function assertRoom(
    segmentPlans: readonly SegmentPlan[],
    campaignPlans: readonly CampaignPlan[],
  ): Promise<void> {
    const newSegments = segmentPlans.filter((plan) => plan.action === 'create').length
    const newCampaigns = campaignPlans.filter((plan) => plan.definition !== null).length
    const segmentCount = (await deps.repositories.segments.list()).length
    if (newSegments > 0 && segmentCount + newSegments > MAX_SEGMENTS) throw new ApiError('limit_exceeded')
    const campaignCount = await deps.repositories.campaigns.countActive()
    if (newCampaigns > 0 && campaignCount + newCampaigns > MAX_ACTIVE_CAMPAIGNS) {
      throw new ApiError('limit_exceeded')
    }
  }

  async function createSegment(c: ApiContext, plan: SegmentPlan): Promise<void> {
    const actor = getOperator(c).operatorId
    const now = nowStamp(deps)
    const segment: Segment = {
      id: plan.id,
      name: plan.bundle.name,
      ...(plan.bundle.description === undefined ? {} : { description: plan.bundle.description }),
      rule: plan.rule,
      createdAt: now,
      updatedAt: now,
      createdBy: actor,
      updatedBy: actor,
      version: 1,
    }
    const subject = {
      action: 'segment.create',
      target: { type: 'segment', id: segment.id, label: segment.name },
      details: { source: 'import' },
    }
    await audited(deps, c, subject, async () => {
      await registerReferencedNames(deps, ruleEventNames(plan.rule))
      return deps.repositories.segments.create(segment)
    })
  }

  async function createCampaign(c: ApiContext, plan: CampaignPlan, definition: Definition): Promise<string> {
    const actor = getOperator(c).operatorId
    const now = formatTimestamp(deps.clock.now())
    const rules = await segmentRulesFor(deps, definition.targeting)
    const campaign: Campaign = {
      id: createId('cmp', deps.clock, deps.random),
      name: plan.bundle.name,
      ...(plan.bundle.description === undefined ? {} : { description: plan.bundle.description }),
      status: 'draft',
      definition,
      definitionHash: await definitionHash(definition, rules),
      revisions: [],
      editors: [actor],
      sanitizer: await deps.sanitizerStamp(),
      warnings: [],
      createdAt: now,
      updatedAt: now,
      createdBy: actor,
      updatedBy: actor,
      version: 1,
    }
    const subject = {
      action: 'campaign.create',
      target: campaignTarget(campaign),
      details: { toStatus: 'draft', definitionHash: campaign.definitionHash, source: 'import' },
    }
    await audited(deps, c, subject, async () => {
      await registerReferencedNames(deps, definitionEventNames(definition))
      return deps.repositories.campaigns.create(campaign)
    })
    return campaign.id
  }

  async function importBundle(c: ApiContext): Promise<Response> {
    const dryRun = parseQuery(c, importQuerySchema).dryRun ?? false
    const bundle = parseBody(c, importBundleSchema)
    const segmentPlans = await planSegments(bundle)
    const refs = new Map(segmentPlans.map((plan) => [plan.bundle.ref, plan.id]))
    const campaignPlans: CampaignPlan[] = []
    for (const campaign of bundle.campaigns) campaignPlans.push(await planCampaign(campaign, refs))
    await assertRoom(segmentPlans, campaignPlans)
    const result: ImportResult = {
      dryRun,
      segments: segmentPlans.map((plan) => ({
        ref: plan.bundle.ref,
        name: plan.bundle.name,
        action: plan.action,
        ...(plan.action === 'reuse' || !dryRun ? { id: plan.id } : {}),
      })),
      campaigns: campaignPlans.map((plan) => ({
        name: plan.bundle.name,
        sanitization: plan.sanitization,
        problems: plan.problems,
      })),
    }
    if (dryRun) return json(c, result)
    const subject = {
      action: 'campaign.import',
      details: {
        segmentsCreated: segmentPlans.filter((plan) => plan.action === 'create').length,
        campaignsCreated: campaignPlans.filter((plan) => plan.definition !== null).length,
      },
    }
    await audited(deps, c, subject, async () => {
      for (const plan of segmentPlans) if (plan.action === 'create') await createSegment(c, plan)
      for (const [index, plan] of campaignPlans.entries()) {
        if (plan.definition === null) continue
        const id = await createCampaign(c, plan, plan.definition)
        const entry = result.campaigns[index]
        if (entry !== undefined) entry.id = id
      }
    })
    return json(c, result)
  }

  return [
    {
      method: 'POST',
      path: '/v1/admin/export',
      access: requireOperator(['campaign:read', 'segment:read']),
      body: 'json',
      handler: exportBundle,
    },
    {
      method: 'POST',
      path: '/v1/admin/import',
      access: requireOperator(['campaign:write', 'segment:write']),
      body: 'large-json',
      handler: importBundle,
    },
  ]
}
