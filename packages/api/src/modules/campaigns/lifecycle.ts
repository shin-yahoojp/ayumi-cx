import {
  campaignTransition,
  credentialsRelated,
  definitionHash,
  experimentSignature,
  missingSegments,
  permissionsOf,
  referencedEventKeys,
  segmentSnapshot,
  validateDefinition,
} from '@ayumi-cx/core'
import type {
  Campaign,
  CampaignAction,
  Definition,
  Scalar,
  TransitionContext,
  TransitionSuccess,
} from '@ayumi-cx/core'
import { getOperator } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError } from '../../kernel/http/errors.js'
import type { LoadedCampaign } from '../../storage/campaigns.js'
import type { ModuleDeps } from '../deps.js'
import { auditDenied, isRecentlyAuthenticated } from './shared.js'
import type { AuditSubject, SegmentRules } from './shared.js'

const PUBLISHING_ACTIONS: readonly CampaignAction['type'][] = ['approve', 'publish']

async function liveEventKeyCount(
  deps: ModuleDeps,
  campaignId: string,
  definition: Definition,
  rules: SegmentRules,
): Promise<number> {
  deps.liveSet.invalidate()
  const live = await deps.liveSet.get()
  const eventKeys = new Set(referencedEventKeys(definition, rules))
  for (const campaign of live.campaigns) {
    if (campaign.campaignId === campaignId) continue
    for (const key of referencedEventKeys(campaign.definition, campaign.segments)) eventKeys.add(key)
  }
  return eventKeys.size
}

export async function transitionContext(
  deps: ModuleDeps,
  c: ApiContext,
  loaded: LoadedCampaign | null,
  campaignId: string,
  definition: Definition,
  rules: SegmentRules,
  action: CampaignAction['type'],
): Promise<TransitionContext> {
  const principal = getOperator(c)
  const now = deps.clock.now()
  const publishing = PUBLISHING_ACTIONS.includes(action)
  return {
    actor: { id: principal.operatorId, permissions: permissionsOf(principal.role) },
    approval: deps.config.publishApproval,
    now,
    definitionHash: await definitionHash(definition, rules),
    validation: validateDefinition(definition, deps.contentPolicy),
    missingSegments: missingSegments(definition.targeting, rules),
    activeApprovers: action === 'approve' ? (await deps.repositories.operators.counts()).activeApprovers : 0,
    recentlyAuthenticated: isRecentlyAuthenticated(principal, now),
    previousSignature:
      loaded === null || loaded.snapshot === null ? null : experimentSignature(loaded.snapshot.definition),
    liveEventKeys: publishing ? await liveEventKeyCount(deps, campaignId, definition, rules) : 0,
  }
}

export function campaignTarget(campaign: Pick<Campaign, 'id' | 'name'>): NonNullable<AuditSubject['target']> {
  return { type: 'campaign', id: campaign.id, label: campaign.name }
}

async function credentialHolder(
  deps: ModuleDeps,
  id: string,
): Promise<{ id: string; credentialsIssuedBy?: string }> {
  const stored = await deps.repositories.operators.get(id)
  const issuedBy = stored?.operator.credentialsIssuedBy
  return issuedBy === undefined ? { id } : { id, credentialsIssuedBy: issuedBy }
}

export async function auditDetailsOf(
  deps: ModuleDeps,
  result: Pick<TransitionSuccess, 'audit'>,
): Promise<Record<string, Scalar>> {
  const details: Record<string, Scalar> = { ...result.audit.details }
  const related = result.audit.credentialsRelated
  if (related === undefined) return details
  const approver = await credentialHolder(deps, related.approver)
  const counterparts = []
  for (const id of related.counterparts) counterparts.push(await credentialHolder(deps, id))
  details.credentialsRelated = credentialsRelated(approver, counterparts)
  return details
}

export async function transitionOrFail(
  deps: ModuleDeps,
  c: ApiContext,
  campaign: Campaign,
  action: CampaignAction,
  ctx: TransitionContext,
): Promise<TransitionSuccess> {
  const result = campaignTransition(campaign, action, ctx)
  if (result.ok) return result
  if (result.code === 'forbidden' || result.code === 'reauth_required') {
    await auditDenied(deps, c, { action: `campaign.${action.type}`, target: campaignTarget(campaign) })
  }
  throw new ApiError(result.code, result.details === undefined ? {} : { details: result.details })
}

export function snapshotRules(definition: Definition, rules: SegmentRules): SegmentRules {
  return segmentSnapshot(definition, rules)
}
