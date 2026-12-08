import { MAX_ALLOCATION, canonicalJson, missingSegments } from '@ayumi-cx/core'
import type { Campaign, CampaignSummary, CampaignWarning, RuleGroup } from '@ayumi-cx/core'
import type { CampaignRecord, LoadedCampaign } from '../../storage/campaigns.js'
import { sameSanitizer } from '../../storage/content-policy.js'
import type { ModuleDeps } from '../deps.js'
import { segmentRulesFor } from './shared.js'

async function currentRule(
  deps: ModuleDeps,
  cache: Map<string, RuleGroup | null>,
  id: string,
): Promise<RuleGroup | null> {
  const known = cache.get(id)
  if (known !== undefined) return known
  const segment = await deps.repositories.segments.get(id)
  const rule = segment === null ? null : segment.rule
  cache.set(id, rule)
  return rule
}

export async function campaignWarnings(deps: ModuleDeps, loaded: LoadedCampaign): Promise<CampaignWarning[]> {
  if (loaded.archived) return []
  const { campaign, snapshot } = loaded
  const warnings: CampaignWarning[] = []
  const working = await segmentRulesFor(deps, campaign.definition.targeting)
  const cache = new Map<string, RuleGroup | null>(Object.entries(working))
  for (const id of missingSegments(campaign.definition.targeting, working)) {
    warnings.push({ code: 'segment_missing', detail: id })
  }
  if (snapshot !== null) {
    for (const id of Object.keys(snapshot.segments).sort()) {
      const current = await currentRule(deps, cache, id)
      if (canonicalJson(current) !== canonicalJson(snapshot.segments[id] ?? null)) {
        warnings.push({ code: 'segment_changed', detail: id })
      }
    }
  }
  const stamp = await deps.sanitizerStamp()
  if (!sameSanitizer(campaign.sanitizer, stamp)) {
    warnings.push({ code: 'content_resanitized', detail: 'working' })
  }
  if (snapshot !== null && !sameSanitizer(snapshot.sanitizer, stamp)) {
    warnings.push({ code: 'content_resanitized', detail: 'live' })
  }
  return warnings
}

export async function campaignView(deps: ModuleDeps, loaded: LoadedCampaign): Promise<Campaign> {
  return { ...loaded.campaign, warnings: await campaignWarnings(deps, loaded) }
}

export function summaryOf(record: CampaignRecord, version: number): CampaignSummary {
  const campaign = record.campaign
  const definition = campaign.definition
  const allocated = definition.variants.reduce((total, variant) => total + variant.allocation, 0)
  const summary: CampaignSummary = {
    id: campaign.id,
    name: campaign.name,
    status: campaign.status,
    priority: definition.priority,
    platforms: definition.targeting.platforms,
    triggerType: definition.trigger.type,
    variantCount: definition.variants.length,
    holdout: Math.max(0, MAX_ALLOCATION - allocated),
    position: definition.variants.find((variant) => variant.enabled)?.content.layout.position ?? null,
    hasUnpublishedChanges:
      campaign.live !== undefined && campaign.live.definitionHash !== campaign.definitionHash,
    updatedAt: campaign.updatedAt,
    updatedBy: campaign.updatedBy,
    version,
  }
  if (campaign.description !== undefined) summary.description = campaign.description
  if (campaign.live !== undefined) summary.live = campaign.live
  if (campaign.review !== undefined) summary.review = campaign.review
  return summary
}

function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32))
}

export function nameMatches(name: string, query: string | undefined): boolean {
  if (query === undefined || query.length === 0) return true
  return asciiLower(name).includes(asciiLower(query))
}
