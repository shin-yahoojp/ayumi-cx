import type { Permission } from '../access/index.js'
import { canonicalJson, constantTimeEqual, formatTimestamp, truncateUnits } from '../conventions/index.js'
import type {
  ApprovalMode,
  Campaign,
  CampaignReview,
  Definition,
  ErrorCode,
  ErrorDetail,
  LiveInfo,
  RevisionInfo,
  Scalar,
} from '../model/index.js'
import {
  MAX_ALLOCATION,
  MAX_ERROR_DETAILS,
  MAX_NAME_UNITS,
  MAX_REVISION,
  MAX_REVISIONS,
  campaignIdSchema,
  createSafeMap,
  errorStatus,
  noteSchema,
  segmentIdSchema,
  sha256HexSchema,
  variantIdSchema,
} from '../model/index.js'
import { MAX_LIVE_EVENT_KEYS } from '../rules/index.js'
import { experimentSignature } from './signature.js'
import type { DefinitionProblem, DefinitionValidation } from './validate.js'

export type CampaignAction =
  | { type: 'save'; version: number; name: string; description?: string | undefined; definition: Definition }
  | { type: 'submit' | 'withdraw' | 'approve' | 'publish' | 'pause' | 'archive'; version: number }
  | { type: 'reject'; version: number; note: string }
  | { type: 'duplicate'; id: string; variantIds: readonly string[] }

export type CampaignActionType = CampaignAction['type']

export interface TransitionActor {
  id: string
  permissions: readonly Permission[]
}

export interface TransitionContext {
  actor: TransitionActor
  approval: 'required' | 'off'
  now: number
  definitionHash: string
  validation: DefinitionValidation
  missingSegments: readonly string[]
  activeApprovers: number
  recentlyAuthenticated: boolean
  previousSignature: string | null
  liveEventKeys: number
}

export type TransitionEffect =
  | { type: 'store_live_snapshot' }
  | { type: 'set_live_status'; status: 'published' | 'paused' | 'in_review' }
  | { type: 'remove_live_entry' }
  | { type: 'move_to_archive' }
  | { type: 'create_campaign' }
  | { type: 'invalidate_decision_cache' }

export interface TransitionAudit {
  action: string
  details: Record<string, Scalar>
  credentialsRelated?: { approver: string; counterparts: string[] }
}

export interface TransitionSuccess {
  ok: true
  campaign: Campaign
  effects: TransitionEffect[]
  audit: TransitionAudit
}

export interface TransitionFailure {
  ok: false
  status: number
  code: ErrorCode
  message: string
  details?: ErrorDetail[]
}

export type TransitionResult = TransitionSuccess | TransitionFailure

export interface CredentialHolder {
  id: string
  credentialsIssuedBy?: string | undefined
}

const COPY_SUFFIX = ' (copy)'

const MESSAGES: Partial<Record<ErrorCode, string>> = {
  forbidden: 'You do not have the permission this action needs.',
  version_conflict: 'The campaign was changed in the meantime. Reload it and try again.',
  invalid_state: 'This action is not possible in the current status of the campaign.',
  approval_required: 'This change needs approval before it can be published.',
  self_approval: 'A campaign cannot be approved by somebody who submitted or edited it.',
  review_outdated: 'The campaign or a segment it uses changed after it was submitted. Submit it again.',
  reauth_required: 'Confirm your password to approve your own submission.',
  validation_failed: 'The campaign cannot be accepted as it is.',
  limit_exceeded: 'A limit of this environment would be exceeded.',
}

const PERMISSION_BY_ACTION: Readonly<Record<Exclude<CampaignActionType, 'withdraw'>, Permission>> = {
  save: 'campaign:write',
  submit: 'campaign:submit',
  approve: 'campaign:approve',
  reject: 'campaign:approve',
  publish: 'campaign:publish',
  pause: 'campaign:publish',
  archive: 'campaign:archive',
  duplicate: 'campaign:write',
}

const REQUIRED_PERMISSION: ReadonlyMap<string, Permission> = new Map(Object.entries(PERMISSION_BY_ACTION))

function failure(code: ErrorCode, message?: string, details?: ErrorDetail[]): TransitionFailure {
  const result: TransitionFailure = {
    ok: false,
    status: errorStatus(code),
    code,
    message: message ?? MESSAGES[code] ?? 'The request cannot be carried out.',
  }
  if (details !== undefined && details.length > 0) result.details = details.slice(0, MAX_ERROR_DETAILS)
  return result
}

function sameHash(a: string, b: string): boolean {
  return constantTimeEqual(a, b)
}

function requireContext(ctx: TransitionContext): void {
  if (!sha256HexSchema.safeParse(ctx.definitionHash).success) {
    throw new TypeError('ctx.definitionHash must be a SHA-256 in lower-case hexadecimal')
  }
  if (typeof ctx.actor.id !== 'string' || ctx.actor.id.length === 0)
    throw new TypeError('ctx.actor.id is required')
  const approval: string = ctx.approval
  if (approval !== 'required' && approval !== 'off') throw new TypeError('ctx.approval is not valid')
  const permissions: unknown = ctx.actor.permissions
  if (!Array.isArray(permissions)) throw new TypeError('ctx.actor.permissions must be a list')
}

function holds(ctx: TransitionContext, permission: Permission): boolean {
  return ctx.actor.permissions.includes(permission)
}

function isPermitted(campaign: Campaign, action: CampaignAction, ctx: TransitionContext): boolean {
  if (action.type !== 'withdraw') {
    const required = REQUIRED_PERMISSION.get(action.type)
    return required !== undefined && holds(ctx, required)
  }
  return holds(ctx, 'campaign:approve') || campaign.review?.submittedBy === ctx.actor.id
}

function details(fromStatus: string, toStatus: string, ctx: TransitionContext): Record<string, Scalar> {
  const map = createSafeMap<Scalar>()
  map.fromStatus = fromStatus
  map.toStatus = toStatus
  map.definitionHash = ctx.definitionHash
  return map
}

function stamped(campaign: Campaign, ctx: TransitionContext): Campaign {
  return {
    ...campaign,
    definitionHash: ctx.definitionHash,
    updatedAt: formatTimestamp(ctx.now),
    updatedBy: ctx.actor.id,
  }
}

function withoutReview(campaign: Campaign): Campaign {
  const { review: _review, ...rest } = campaign
  return rest
}

function liveStatusEffects(
  campaign: Campaign,
  status: 'published' | 'paused' | 'in_review',
): TransitionEffect[] {
  if (campaign.live === undefined) return []
  return [{ type: 'set_live_status', status }, { type: 'invalidate_decision_cache' }]
}

function success(
  campaign: Campaign,
  action: string,
  auditDetails: Record<string, Scalar>,
  effects: TransitionEffect[],
): TransitionSuccess {
  return { ok: true, campaign, effects, audit: { action, details: auditDetails } }
}

function problemDetails(problems: readonly DefinitionProblem[]): ErrorDetail[] {
  return problems.map((problem) => ({ path: problem.path, message: problem.message }))
}

function segmentDetails(missing: readonly string[]): ErrorDetail[] {
  return missing.map((id) => ({
    path: 'definition.targeting.segments',
    message: segmentIdSchema.safeParse(id).success
      ? `the segment ${id} does not exist`
      : 'a referenced segment does not exist',
  }))
}

function publishChecks(ctx: TransitionContext): TransitionFailure | null {
  const found = [...problemDetails(ctx.validation.problems), ...segmentDetails(ctx.missingSegments)]
  return found.length === 0 ? null : failure('validation_failed', undefined, found)
}

function sameDefinition(a: Definition, b: Definition): boolean {
  try {
    return canonicalJson(a) === canonicalJson(b)
  } catch {
    return false
  }
}

function save(
  campaign: Campaign,
  action: Extract<CampaignAction, { type: 'save' }>,
  ctx: TransitionContext,
): TransitionResult {
  if (campaign.status === 'archived') return failure('invalid_state')
  const changed = !sameDefinition(action.definition, campaign.definition)
  const frozen = campaign.status === 'in_review' || campaign.status === 'published'
  if (frozen && changed) {
    return failure(
      'invalid_state',
      'Only the name and the description can change while a campaign is in review or published.',
    )
  }
  if (!frozen) {
    const blocking = ctx.validation.problems.filter((problem) => problem.blocks === 'save')
    if (blocking.length > 0) return failure('validation_failed', undefined, problemDetails(blocking))
  }
  const { description: _description, ...rest } = campaign
  const next: Campaign = { ...stamped(rest, ctx), name: action.name }
  if (action.description !== undefined) next.description = action.description
  if (changed) {
    next.definition = action.definition
    if (!campaign.editors.includes(ctx.actor.id)) next.editors = [...campaign.editors, ctx.actor.id]
  }
  const auditDetails = details(campaign.status, campaign.status, ctx)
  auditDetails.definitionChanged = changed
  return success(next, 'campaign.update', auditDetails, [])
}

function submit(campaign: Campaign, ctx: TransitionContext): TransitionResult {
  if (campaign.status !== 'draft' && campaign.status !== 'paused') return failure('invalid_state')
  if (ctx.approval === 'off') {
    return failure(
      'invalid_state',
      'Approval is switched off in this environment. Publish the campaign directly.',
    )
  }
  const invalid = publishChecks(ctx)
  if (invalid !== null) return invalid
  const review: CampaignReview = {
    submittedBy: ctx.actor.id,
    submittedAt: formatTimestamp(ctx.now),
    definitionHash: ctx.definitionHash,
    fromStatus: campaign.status,
  }
  const next: Campaign = { ...stamped(campaign, ctx), status: 'in_review', review }
  return success(
    next,
    'campaign.submit',
    details(campaign.status, 'in_review', ctx),
    liveStatusEffects(campaign, 'in_review'),
  )
}

// A campaign with a live snapshot is never a draft again, whatever the review recorded.
function statusBeforeReview(campaign: Campaign): 'draft' | 'paused' {
  return campaign.live === undefined ? 'draft' : 'paused'
}

function leaveReview(
  campaign: Campaign,
  ctx: TransitionContext,
  action: 'withdraw' | 'reject',
): TransitionSuccess {
  const target = statusBeforeReview(campaign)
  const next: Campaign = { ...withoutReview(stamped(campaign, ctx)), status: target }
  return success(
    next,
    `campaign.${action}`,
    details(campaign.status, target, ctx),
    liveStatusEffects(campaign, 'paused'),
  )
}

function withdraw(campaign: Campaign, ctx: TransitionContext): TransitionResult {
  if (campaign.status !== 'in_review' || campaign.review === undefined) return failure('invalid_state')
  return leaveReview(campaign, ctx, 'withdraw')
}

function reject(campaign: Campaign, note: string, ctx: TransitionContext): TransitionResult {
  if (campaign.status !== 'in_review' || campaign.review === undefined) return failure('invalid_state')
  const parsed = noteSchema.safeParse(note)
  if (!parsed.success) {
    return failure('validation_failed', undefined, [
      { path: 'note', message: 'a note of 1 to 500 characters is required' },
    ])
  }
  const result = leaveReview(campaign, ctx, 'reject')
  result.campaign.lastRejection = { by: ctx.actor.id, at: formatTimestamp(ctx.now), note: parsed.data }
  return result
}

function armsOf(definition: Definition): RevisionInfo['arms'] {
  return definition.variants.map((variant) => ({
    id: variant.id,
    name: variant.name,
    allocation: variant.allocation,
    enabled: variant.enabled,
  }))
}

function newRevision(definition: Definition, revision: number, ctx: TransitionContext): RevisionInfo {
  const allocated = definition.variants.reduce((total, variant) => total + variant.allocation, 0)
  const info: RevisionInfo = {
    revision,
    startedAt: formatTimestamp(ctx.now),
    arms: armsOf(definition),
    holdout: Math.max(0, MAX_ALLOCATION - allocated),
  }
  if (definition.goal !== undefined) info.goal = definition.goal
  return info
}

function continuesExperiment(campaign: Campaign, ctx: TransitionContext): boolean {
  const current = campaign.revisions.at(-1)
  if (campaign.live === undefined || current === undefined || ctx.previousSignature === null) return false
  if (current.revision !== campaign.live.experimentRevision || current.endedAt !== undefined) return false
  return experimentSignature(campaign.definition) === ctx.previousSignature
}

function nextRevisions(campaign: Campaign, ctx: TransitionContext): RevisionInfo[] | null {
  const earlier = campaign.revisions.slice(0, -1)
  const current = campaign.revisions.at(-1)
  if (current !== undefined && continuesExperiment(campaign, ctx)) {
    return [...earlier, { ...current, arms: armsOf(campaign.definition) }]
  }
  const revision = Math.max(campaign.live?.experimentRevision ?? 0, current?.revision ?? 0) + 1
  if (revision > MAX_REVISION || campaign.revisions.length >= MAX_REVISIONS) return null
  const closed =
    current === undefined
      ? []
      : [current.endedAt === undefined ? { ...current, endedAt: formatTimestamp(ctx.now) } : current]
  return [...earlier, ...closed, newRevision(campaign.definition, revision, ctx)]
}

interface Publication {
  action: 'campaign.approve' | 'campaign.publish'
  publishedBy: string
  approvedBy?: string
  solo?: boolean
}

function published(campaign: Campaign, ctx: TransitionContext): Campaign {
  const { review: _review, lastRejection: _lastRejection, ...rest } = stamped(campaign, ctx)
  return { ...rest, status: 'published', editors: [] }
}

function publish(campaign: Campaign, ctx: TransitionContext, publication: Publication): TransitionResult {
  if (
    !Number.isInteger(ctx.liveEventKeys) ||
    ctx.liveEventKeys < 0 ||
    ctx.liveEventKeys > MAX_LIVE_EVENT_KEYS
  ) {
    return failure('limit_exceeded', 'The live campaigns together may reference at most 40 different events.')
  }
  const revisions = nextRevisions(campaign, ctx)
  const newest = revisions?.at(-1)
  if (revisions === null || newest === undefined) {
    return failure('limit_exceeded', 'This campaign has reached its maximum number of experiment revisions.')
  }
  const live: LiveInfo = {
    definitionHash: ctx.definitionHash,
    experimentRevision: newest.revision,
    publishedAt: formatTimestamp(ctx.now),
    publishedBy: publication.publishedBy,
  }
  if (publication.approvedBy !== undefined) live.approvedBy = publication.approvedBy
  if (publication.solo === true) live.solo = true
  const auditDetails = details(campaign.status, 'published', ctx)
  auditDetails.experimentRevision = newest.revision
  auditDetails.resumed = false
  if (publication.approvedBy !== undefined) auditDetails.solo = publication.solo === true
  return success({ ...published(campaign, ctx), live, revisions }, publication.action, auditDetails, [
    { type: 'store_live_snapshot' },
    { type: 'set_live_status', status: 'published' },
    { type: 'invalidate_decision_cache' },
  ])
}

function resume(campaign: Campaign, live: LiveInfo, ctx: TransitionContext): TransitionSuccess {
  const auditDetails = details(campaign.status, 'published', ctx)
  auditDetails.experimentRevision = live.experimentRevision
  auditDetails.resumed = true
  return success(published(campaign, ctx), 'campaign.publish', auditDetails, [
    { type: 'set_live_status', status: 'published' },
    { type: 'invalidate_decision_cache' },
  ])
}

function isSingleApprover(activeApprovers: number): boolean {
  return Number.isInteger(activeApprovers) && activeApprovers >= 0 && activeApprovers < 2
}

export function approvalModeOf(approval: 'required' | 'off', activeApprovers: number): ApprovalMode {
  if (approval === 'off') return 'off'
  return isSingleApprover(activeApprovers) ? 'solo' : 'two_person'
}

function approve(campaign: Campaign, ctx: TransitionContext): TransitionResult {
  const review = campaign.review
  if (campaign.status !== 'in_review' || review === undefined) return failure('invalid_state')
  const involved = review.submittedBy === ctx.actor.id || campaign.editors.includes(ctx.actor.id)
  if (involved && !isSingleApprover(ctx.activeApprovers)) return failure('self_approval')
  if (involved && !ctx.recentlyAuthenticated) return failure('reauth_required')
  if (!sameHash(ctx.definitionHash, review.definitionHash)) return failure('review_outdated')
  const invalid = publishChecks(ctx)
  if (invalid !== null) return invalid
  const result = publish(campaign, ctx, {
    action: 'campaign.approve',
    publishedBy: review.submittedBy,
    approvedBy: ctx.actor.id,
    solo: involved,
  })
  if (!result.ok) return result
  const counterparts = [...new Set([review.submittedBy, ...campaign.editors])].filter(
    (id) => id !== ctx.actor.id,
  )
  result.audit.credentialsRelated = { approver: ctx.actor.id, counterparts }
  return result
}

function publishDirectly(campaign: Campaign, ctx: TransitionContext): TransitionResult {
  if (campaign.status === 'published' || campaign.status === 'archived') return failure('invalid_state')
  const live = campaign.live
  const unchanged =
    campaign.status === 'paused' && live !== undefined && sameHash(ctx.definitionHash, live.definitionHash)
  if (ctx.approval === 'required' && !unchanged) return failure('approval_required')
  const invalid = publishChecks(ctx)
  if (invalid !== null) return invalid
  if (unchanged) return resume(campaign, live, ctx)
  return publish(campaign, ctx, { action: 'campaign.publish', publishedBy: ctx.actor.id })
}

function pause(campaign: Campaign, ctx: TransitionContext): TransitionResult {
  if (campaign.status !== 'published') return failure('invalid_state')
  const next: Campaign = { ...stamped(campaign, ctx), status: 'paused' }
  return success(next, 'campaign.pause', details('published', 'paused', ctx), [
    { type: 'set_live_status', status: 'paused' },
    { type: 'invalidate_decision_cache' },
  ])
}

function archive(campaign: Campaign, ctx: TransitionContext): TransitionResult {
  if (campaign.status === 'archived') return failure('invalid_state')
  const next: Campaign = { ...withoutReview(stamped(campaign, ctx)), status: 'archived' }
  const effects: TransitionEffect[] =
    campaign.live === undefined ? [] : [{ type: 'remove_live_entry' }, { type: 'invalidate_decision_cache' }]
  return success(next, 'campaign.archive', details(campaign.status, 'archived', ctx), [
    ...effects,
    { type: 'move_to_archive' },
  ])
}

function requireNewIds(definition: Definition, id: string, variantIds: readonly string[]): void {
  if (!campaignIdSchema.safeParse(id).success) throw new TypeError('the id of the copy is not a campaign id')
  const distinct = new Set(variantIds)
  const valid = variantIds.every((variantId) => variantIdSchema.safeParse(variantId).success)
  if (!valid || distinct.size !== variantIds.length || variantIds.length !== definition.variants.length) {
    throw new TypeError('the copy needs one new variant id for every variant')
  }
  if (definition.variants.some((variant) => distinct.has(variant.id))) {
    throw new TypeError('the variant ids of the copy must be new')
  }
}

export function duplicateDefinition(definition: Definition, variantIds: readonly string[]): Definition {
  const copy = structuredClone(definition)
  copy.variants = copy.variants.map((variant, index) => ({ ...variant, id: variantIds[index] ?? variant.id }))
  return copy
}

function copyName(name: string): string {
  return `${truncateUnits(name, MAX_NAME_UNITS - COPY_SUFFIX.length).trimEnd()}${COPY_SUFFIX}`
}

function duplicate(
  campaign: Campaign,
  action: Extract<CampaignAction, { type: 'duplicate' }>,
  ctx: TransitionContext,
): TransitionResult {
  requireNewIds(campaign.definition, action.id, action.variantIds)
  if (action.id === campaign.id) throw new TypeError('the id of the copy must be new')
  const now = formatTimestamp(ctx.now)
  const copy: Campaign = {
    id: action.id,
    name: copyName(campaign.name),
    status: 'draft',
    definition: duplicateDefinition(campaign.definition, action.variantIds),
    definitionHash: ctx.definitionHash,
    revisions: [],
    editors: [ctx.actor.id],
    sanitizer: { ...campaign.sanitizer },
    warnings: [],
    createdAt: now,
    updatedAt: now,
    createdBy: ctx.actor.id,
    updatedBy: ctx.actor.id,
    version: 1,
  }
  if (campaign.description !== undefined) copy.description = campaign.description
  const auditDetails = createSafeMap<Scalar>()
  auditDetails.source = campaign.id
  auditDetails.definitionHash = ctx.definitionHash
  return success(copy, 'campaign.duplicate', auditDetails, [{ type: 'create_campaign' }])
}

export function campaignTransition(
  campaign: Campaign,
  action: CampaignAction,
  ctx: TransitionContext,
): TransitionResult {
  requireContext(ctx)
  if (!isPermitted(campaign, action, ctx)) return failure('forbidden')
  if (action.type === 'duplicate') return duplicate(campaign, action, ctx)
  if (action.version !== campaign.version) return failure('version_conflict')
  switch (action.type) {
    case 'save':
      return save(campaign, action, ctx)
    case 'submit':
      return submit(campaign, ctx)
    case 'withdraw':
      return withdraw(campaign, ctx)
    case 'approve':
      return approve(campaign, ctx)
    case 'reject':
      return reject(campaign, action.note, ctx)
    case 'publish':
      return publishDirectly(campaign, ctx)
    case 'pause':
      return pause(campaign, ctx)
    case 'archive':
      return archive(campaign, ctx)
    default:
      return failure('invalid_state')
  }
}

export function credentialsRelated(
  approver: CredentialHolder,
  counterparts: readonly CredentialHolder[],
): boolean {
  return counterparts.some((other) => {
    if (other.id === approver.id) return false
    return approver.credentialsIssuedBy === other.id || other.credentialsIssuedBy === approver.id
  })
}
