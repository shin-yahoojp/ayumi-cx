import {
  PrivacyError,
  cleanUrl,
  decide,
  explainRequestSchema,
  formatTimestamp,
  previewRequestSchema,
  userKey,
  validateDefinition,
} from '@ayumi-cx/core'
import type {
  ExplainRequest,
  ExplainResponse,
  LiveCampaign,
  Profile,
  ProfileRecord,
  Subject,
} from '@ayumi-cx/core'
import { getOperator } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError, validationFailed } from '../../kernel/http/errors.js'
import { json, parseBody } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { requireOperator } from '../../kernel/security/access.js'
import type { LoadedCampaign } from '../../storage/campaigns.js'
import { keyedHashHex } from '../../storage/documents.js'
import type { ModuleDeps } from '../deps.js'
import { campaignTarget } from './lifecycle.js'
import { audited, campaignIdParam, loadCampaign, segmentRulesFor } from './shared.js'

const LIVE_STATUSES: readonly string[] = ['published', 'paused', 'in_review']

interface FoundProfile {
  readonly profileId: string
  readonly profile: Profile | null
}

function profileOf(record: ProfileRecord | undefined): Profile | null {
  if (record === undefined || record.kind === 'link') return null
  return record
}

async function subjectProfileId(deps: ModuleDeps, subject: Subject): Promise<string> {
  if ('visitorId' in subject) return `v:${subject.visitorId}`
  try {
    return `u:${await userKey(deps.secrets.keys, subject.userId)}`
  } catch (error) {
    if (error instanceof PrivacyError) throw validationFailed('subject.userId', 'is not a valid user id')
    throw error
  }
}

async function findProfile(deps: ModuleDeps, profileId: string): Promise<FoundProfile> {
  const record = (await deps.repositories.profiles.read(profileId))?.value
  if (record?.kind !== 'link') return { profileId, profile: profileOf(record) }
  const linked = profileOf((await deps.repositories.profiles.read(record.linkedTo))?.value)
  return { profileId: record.linkedTo, profile: linked ?? record.pending ?? null }
}

function cleanLocation(deps: ModuleDeps, location: ExplainRequest['location']): ExplainRequest['location'] {
  if (location.kind !== 'page') return location
  const url = cleanUrl(location.page.url, { queryAllowlist: deps.config.urlQueryAllowlist })
  if (url === null) throw validationFailed('location.page.url', 'is not a valid page address')
  return { kind: 'page', page: { ...location.page, url } }
}

async function evaluatedCampaign(
  deps: ModuleDeps,
  loaded: LoadedCampaign,
  target: 'live' | 'working',
): Promise<LiveCampaign | null> {
  const { campaign, snapshot } = loaded
  if (target === 'live') {
    if (snapshot === null || campaign.live === undefined || !LIVE_STATUSES.includes(campaign.status)) {
      return null
    }
    return {
      campaignId: campaign.id,
      name: campaign.name,
      status: campaign.status as LiveCampaign['status'],
      live: campaign.live,
      definition: snapshot.definition,
      segments: snapshot.segments,
      requiredVariables: validateDefinition(snapshot.definition, deps.contentPolicy).requiredVariables,
    }
  }
  return {
    campaignId: campaign.id,
    name: campaign.name,
    status: 'published',
    live: {
      definitionHash: campaign.definitionHash,
      experimentRevision: campaign.live?.experimentRevision ?? 1,
      publishedAt: campaign.updatedAt,
      publishedBy: campaign.updatedBy,
    },
    definition: campaign.definition,
    segments: await segmentRulesFor(deps, campaign.definition.targeting),
    requiredVariables: validateDefinition(campaign.definition, deps.contentPolicy).requiredVariables,
  }
}

async function explainFor(
  deps: ModuleDeps,
  loaded: LoadedCampaign,
  input: ExplainRequest,
  found: FoundProfile,
): Promise<ExplainResponse> {
  if (found.profile === null) return { outcome: 'skipped', reason: 'profile_not_found' }
  const target = input.target ?? (loaded.snapshot === null ? 'working' : 'live')
  const live = await evaluatedCampaign(deps, loaded, target)
  if (live === null) return { outcome: 'skipped', reason: 'not_published' }
  const result = await decide({
    profile: found.profile,
    live: [live],
    platform: input.platform,
    ...(input.deviceType === undefined ? {} : { deviceType: input.deviceType }),
    location: cleanLocation(deps, input.location),
    now: deps.clock.now(),
    timezone: deps.config.timezone,
    assignKey: deps.secrets.keys.assign,
  })
  const selected = result.selected[0]
  if (selected !== undefined) return { outcome: 'eligible', arm: selected.arm }
  const skipped = result.skipped[0]
  if (skipped === undefined) return { outcome: 'skipped', reason: 'not_published' }
  return {
    outcome: 'skipped',
    reason: skipped.reason,
    ...(skipped.detail === undefined ? {} : { detail: skipped.detail }),
  }
}

export function createPreviewRoutes(deps: ModuleDeps): RouteDefinition[] {
  async function bindPreview(c: ApiContext): Promise<Response> {
    const loaded = await loadCampaign(deps, campaignIdParam(c))
    const input = parseBody(c, previewRequestSchema)
    if (loaded.archived) throw new ApiError('invalid_state')
    if (!loaded.campaign.definition.variants.some((variant) => variant.id === input.variantId)) {
      throw validationFailed('variantId', 'is not a variant of this campaign')
    }
    const subject = {
      action: 'campaign.preview',
      target: campaignTarget(loaded.campaign),
      details: { variantId: input.variantId },
    }
    const bound = await audited(deps, c, subject, () =>
      deps.repositories.previewCodes.bind(input.code, {
        campaignId: loaded.campaign.id,
        variantId: input.variantId,
        boundBy: getOperator(c).operatorId,
      }),
    )
    return json(c, { expiresAt: formatTimestamp(bound.expiresAtMs) })
  }

  async function explain(c: ApiContext): Promise<Response> {
    const loaded = await loadCampaign(deps, campaignIdParam(c))
    const input = parseBody(c, explainRequestSchema)
    const profileId = await subjectProfileId(deps, input.subject)
    const subject = {
      action: 'campaign.explain',
      target: { type: 'profile', id: await keyedHashHex(deps.secrets.keys.auditTarget, profileId) },
      details: { campaignId: loaded.campaign.id },
    }
    const response = await audited(deps, c, subject, async () =>
      explainFor(deps, loaded, input, await findProfile(deps, profileId)),
    )
    return json(c, response)
  }

  return [
    {
      method: 'POST',
      path: '/v1/admin/campaigns/:id/preview',
      access: requireOperator('campaign:preview'),
      body: 'json',
      handler: bindPreview,
    },
    {
      method: 'POST',
      path: '/v1/admin/campaigns/:id/explain',
      access: requireOperator(['campaign:read', 'profile:read']),
      body: 'json',
      handler: explain,
    },
  ]
}
