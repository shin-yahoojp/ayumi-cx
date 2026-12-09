import {
  canonicalJson,
  constantTimeEqual,
  formatTimestamp,
  isWellFormed,
  parseTimestamp,
  truncateUnits,
} from '../conventions/index.js'
import { checkLink } from '../content/url.js'
import { resolvePolicy } from '../content/policy.js'
import { sha256Hex } from '../crypto/index.js'
import type {
  ErrorCode,
  ErrorDetail,
  Profile,
  PushApproval,
  PushCampaign,
  PushContent,
  PushDefinition,
  PushPlatform,
  RuleGroup,
  Scalar,
} from '../model/index.js'
import {
  MAX_ERROR_DETAILS,
  MAX_NAME_UNITS,
  MAX_PUSH_BODY_LINE_BREAKS,
  MAX_PUSH_BODY_UNITS,
  MAX_PUSH_LINK_UNITS,
  MAX_PUSH_TITLE_UNITS,
  createSafeMap,
  errorStatus,
  noteSchema,
  pushCampaignIdSchema,
  pushDefinitionSchema,
  sha256HexSchema,
} from '../model/index.js'
import { detectPii } from '../privacy/index.js'
import { type RuleContext, type SegmentRules, evaluateRule } from '../rules/index.js'
import { frozenRule } from './signature.js'
import type { TransitionActor } from './transition.js'
import { approvalModeOf } from './transition.js'

const MINUTE_MS = 60_000
const MAX_SEND_AHEAD_MS = 30 * 86_400_000
const COPY_SUFFIX = ' (copy)'
const TEMPLATE_MARKER = '{{'

export interface PushLinkPolicy {
  linkSchemes: readonly string[]
  allowHttpLinks: boolean
}

export type PushContentProblemCode =
  | 'required'
  | 'too_long'
  | 'line_break'
  | 'control_character'
  | 'bidi_control'
  | 'malformed_text'
  | 'template'
  | 'personal_data'
  | 'link'

export interface PushContentProblem {
  path: string
  code: PushContentProblemCode
  message: string
}

const PROBLEM_MESSAGES: Readonly<Record<PushContentProblemCode, string>> = {
  required: 'is required',
  too_long: 'is too long',
  line_break: 'has too many line breaks',
  control_character: 'contains a control character',
  bidi_control: 'contains a bidirectional control character',
  malformed_text: 'is not well-formed text',
  template: 'cannot insert values with {{ }} in push notifications',
  personal_data: 'contains what looks like an e-mail address or a card number',
  link: 'is not an allowed absolute link',
}

function problem(path: string, code: PushContentProblemCode): PushContentProblem {
  return { path, code, message: PROBLEM_MESSAGES[code] }
}

function isBidiControl(unit: number): boolean {
  return (unit >= 0x202a && unit <= 0x202e) || (unit >= 0x2066 && unit <= 0x2069)
}

function isDisallowedControl(unit: number, allowLineFeed: boolean): boolean {
  if (unit === 0x0a) return !allowLineFeed
  return unit <= 0x1f || (unit >= 0x7f && unit <= 0x9f)
}

function lineBreaks(text: string): number {
  let count = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 0x0a) count += 1
  }
  return count
}

function textProblems(path: string, raw: string, max: number, multiline: boolean): PushContentProblem[] {
  const text = raw.trim()
  if (text.length === 0) return [problem(path, 'required')]
  const found: PushContentProblem[] = []
  if (text.length > max) found.push(problem(path, 'too_long'))
  if (!isWellFormed(text)) found.push(problem(path, 'malformed_text'))
  let control = false
  let bidi = false
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index)
    if (isDisallowedControl(unit, multiline)) control = true
    if (isBidiControl(unit)) bidi = true
  }
  if (control) found.push(problem(path, 'control_character'))
  if (bidi) found.push(problem(path, 'bidi_control'))
  if (multiline && lineBreaks(text) > MAX_PUSH_BODY_LINE_BREAKS) found.push(problem(path, 'line_break'))
  if (text.includes(TEMPLATE_MARKER)) found.push(problem(path, 'template'))
  if (detectPii(text) !== null) found.push(problem(path, 'personal_data'))
  return found
}

function linkProblems(link: string | undefined, policy: PushLinkPolicy): PushContentProblem[] {
  if (link === undefined) return []
  return serializedLink(link, policy) === null ? [problem('definition.content.link', 'link')] : []
}

function serializedLink(link: string, policy: PushLinkPolicy): string | null {
  const resolved = resolvePolicy({
    assetOrigins: [],
    linkSchemes: [...policy.linkSchemes],
    allowHttpLinks: policy.allowHttpLinks,
  })
  const checked = checkLink(link, resolved)
  if (!checked.ok || checked.relative || checked.href.length > MAX_PUSH_LINK_UNITS) return null
  return checked.href
}

export function pushContentProblems(content: PushContent, policy: PushLinkPolicy): PushContentProblem[] {
  return [
    ...textProblems('definition.content.title', content.title, MAX_PUSH_TITLE_UNITS, false),
    ...textProblems('definition.content.body', content.body, MAX_PUSH_BODY_UNITS, true),
    ...linkProblems(content.link, policy),
  ]
}

export function normalizedPushContent(content: PushContent, policy: PushLinkPolicy): PushContent {
  const normalized: PushContent = { title: content.title.trim(), body: content.body.trim() }
  if (content.link === undefined) return normalized
  const link = serializedLink(content.link, policy)
  if (link === null) throw new TypeError('the link of push content is not allowed')
  normalized.link = link
  return normalized
}

export function isWholeMinute(timestamp: string): boolean {
  const epochMs = parseTimestamp(timestamp)
  return epochMs !== null && epochMs % MINUTE_MS === 0
}

export function sendAtProblem(sendAt: string | null, now: number): string | null {
  if (sendAt === null) return null
  const epochMs = parseTimestamp(sendAt)
  if (epochMs === null || epochMs % MINUTE_MS !== 0) return 'must be a whole minute'
  if (epochMs < now + MINUTE_MS) return 'must be at least one minute from now'
  if (epochMs > now + MAX_SEND_AHEAD_MS) return 'must be at most 30 days from now'
  return null
}

function referencedSegments(definition: PushDefinition): string[] {
  return [...new Set([...definition.segments.include, ...definition.segments.exclude])]
}

export function pushSegmentSnapshot(
  definition: PushDefinition,
  segmentRules: SegmentRules,
): Record<string, RuleGroup | null> {
  const segments = createSafeMap<RuleGroup | null>()
  for (const id of referencedSegments(definition)) segments[id] = frozenRule(segmentRules, id)
  return segments
}

export function missingPushSegments(definition: PushDefinition, segmentRules: SegmentRules): string[] {
  const snapshot = pushSegmentSnapshot(definition, segmentRules)
  return Object.keys(snapshot).filter((id) => snapshot[id] === null)
}

export async function pushDefinitionHash(
  definition: PushDefinition,
  segmentRules: SegmentRules,
): Promise<string> {
  const parsed = pushDefinitionSchema.safeParse(definition)
  if (!parsed.success) throw new TypeError('the push definition is not valid')
  const segments = pushSegmentSnapshot(parsed.data, segmentRules)
  return sha256Hex(canonicalJson({ definition: parsed.data, segments }))
}

export interface PushAudienceContext {
  now: number
  timezone: string
}

function inSegment(segmentRules: SegmentRules, id: string, profile: Profile, ctx: RuleContext): boolean {
  const rule = frozenRule(segmentRules, id)
  return rule !== null && evaluateRule(rule, profile, ctx)
}

function segmentsAllow(
  definition: PushDefinition,
  segmentRules: SegmentRules,
  profile: Profile,
  ctx: RuleContext,
): boolean {
  const { include, includeMode, exclude } = definition.segments
  // A missing excluded segment cannot be evaluated, so nobody is known to be outside it: fail closed.
  if (exclude.some((id) => frozenRule(segmentRules, id) === null)) return false
  const matches = (id: string): boolean => inSegment(segmentRules, id, profile, ctx)
  if (include.length > 0) {
    const included = includeMode === 'all' ? include.every(matches) : include.some(matches)
    if (!included) return false
  }
  return !exclude.some(matches)
}

export function pushAudienceMatches(
  definition: PushDefinition,
  segmentRules: SegmentRules,
  profile: Profile | null,
  platform: PushPlatform,
  ctx: PushAudienceContext,
): boolean {
  if (!definition.platforms.includes(platform)) return false
  const unconstrained =
    definition.audience === 'all' &&
    definition.segments.include.length === 0 &&
    definition.segments.exclude.length === 0
  if (profile === null) return unconstrained
  if (definition.audience !== 'all' && definition.audience !== profile.kind) return false
  if (unconstrained) return true
  const ruleContext: RuleContext = { now: ctx.now, timezone: ctx.timezone, platform, outsideVisit: true }
  return segmentsAllow(definition, segmentRules, profile, ruleContext)
}

export function needsProfile(definition: PushDefinition): boolean {
  return (
    definition.audience !== 'all' ||
    definition.segments.include.length > 0 ||
    definition.segments.exclude.length > 0
  )
}

export function frequencyCapped(count: number, frequency: PushDefinition['frequency']): boolean {
  if (!Number.isInteger(count) || count < 0) return true
  return count >= frequency.maxMessages
}

export type PushAction =
  | {
      type: 'save'
      version: number
      name: string
      description?: string | undefined
      definition: PushDefinition
    }
  | { type: 'submit' | 'withdraw' | 'approve' | 'publish' | 'cancel' | 'stop' | 'archive'; version: number }
  | { type: 'reject'; version: number; note: string }
  | { type: 'duplicate'; id: string }

export type PushActionType = PushAction['type']

export interface PushTransitionContext {
  actor: TransitionActor
  approval: 'required' | 'off'
  now: number
  configured: boolean
  definitionHash: string
  problems: readonly ErrorDetail[]
  segmentRules: SegmentRules
  activeApprovers: number
  recentlyAuthenticated: boolean
}

export type PushTransitionEffect = 'write_due' | 'remove_due' | 'create' | 'move_to_archive'

export interface PushTransitionSuccess {
  ok: true
  pushCampaign: PushCampaign
  effects: PushTransitionEffect[]
  audit: {
    action: string
    details: Record<string, Scalar>
    credentialsRelated?: { approver: string; counterparts: string[] }
  }
}

export interface PushTransitionFailure {
  ok: false
  status: number
  code: ErrorCode
  message: string
  details?: ErrorDetail[]
}

export type PushTransitionResult = PushTransitionSuccess | PushTransitionFailure

const MESSAGES: Partial<Record<ErrorCode, string>> = {
  forbidden: 'You do not have the permission this action needs.',
  version_conflict: 'The push notification was changed in the meantime. Reload it and try again.',
  invalid_state: 'This action is not possible in the current status of the push notification.',
  approval_required: 'This push notification needs approval before it can be sent.',
  self_approval: 'A push notification cannot be approved by somebody who submitted or edited it.',
  review_outdated:
    'The push notification or a segment it uses changed after it was submitted. Submit it again.',
  reauth_required: 'Confirm your password to approve your own submission.',
  validation_failed: 'The push notification cannot be accepted as it is.',
}

const PERMISSIONS: Readonly<Record<Exclude<PushActionType, 'withdraw'>, string>> = {
  save: 'campaign:write',
  submit: 'campaign:submit',
  approve: 'campaign:approve',
  reject: 'campaign:approve',
  publish: 'campaign:publish',
  cancel: 'campaign:publish',
  stop: 'campaign:publish',
  archive: 'campaign:archive',
  duplicate: 'campaign:write',
}

const ARCHIVABLE: readonly string[] = ['draft', 'sent', 'stopped', 'failed']

function failure(code: ErrorCode, message?: string, details?: readonly ErrorDetail[]): PushTransitionFailure {
  const result: PushTransitionFailure = {
    ok: false,
    status: errorStatus(code),
    code,
    message: message ?? MESSAGES[code] ?? 'The request cannot be carried out.',
  }
  if (details !== undefined && details.length > 0) result.details = details.slice(0, MAX_ERROR_DETAILS)
  return result
}

function requireContext(ctx: PushTransitionContext): void {
  if (!sha256HexSchema.safeParse(ctx.definitionHash).success) {
    throw new TypeError('ctx.definitionHash must be a SHA-256 in lower-case hexadecimal')
  }
  if (typeof ctx.actor.id !== 'string' || ctx.actor.id.length === 0)
    throw new TypeError('ctx.actor.id is required')
  const approval: string = ctx.approval
  if (approval !== 'required' && approval !== 'off') throw new TypeError('ctx.approval is not valid')
  if (!Number.isSafeInteger(ctx.now) || ctx.now < 0) throw new TypeError('ctx.now must be epoch milliseconds')
}

function holds(ctx: PushTransitionContext, permission: string): boolean {
  return (ctx.actor.permissions as readonly string[]).includes(permission)
}

function isPermitted(pushCampaign: PushCampaign, action: PushAction, ctx: PushTransitionContext): boolean {
  if (action.type === 'withdraw') {
    return holds(ctx, 'campaign:approve') || pushCampaign.review?.submittedBy === ctx.actor.id
  }
  return holds(ctx, PERMISSIONS[action.type])
}

function stamped(pushCampaign: PushCampaign, ctx: PushTransitionContext): PushCampaign {
  return {
    ...pushCampaign,
    definitionHash: ctx.definitionHash,
    updatedAt: formatTimestamp(ctx.now),
    updatedBy: ctx.actor.id,
  }
}

function details(from: string, to: string, ctx: PushTransitionContext): Record<string, Scalar> {
  const map = createSafeMap<Scalar>()
  map.fromStatus = from
  map.toStatus = to
  map.definitionHash = ctx.definitionHash
  return map
}

function success(
  pushCampaign: PushCampaign,
  action: string,
  auditDetails: Record<string, Scalar>,
  effects: PushTransitionEffect[] = [],
): PushTransitionSuccess {
  return { ok: true, pushCampaign, effects, audit: { action, details: auditDetails } }
}

function sameDefinition(a: PushDefinition, b: PushDefinition): boolean {
  try {
    return canonicalJson(a) === canonicalJson(b)
  } catch {
    return false
  }
}

function sendChecks(pushCampaign: PushCampaign, ctx: PushTransitionContext): PushTransitionFailure | null {
  if (!ctx.configured) {
    return failure('validation_failed', 'Push notifications are not configured for this environment.')
  }
  const found: ErrorDetail[] = [...ctx.problems]
  for (const id of missingPushSegments(pushCampaign.definition, ctx.segmentRules)) {
    found.push({ path: 'definition.segments', message: `the segment ${id} does not exist` })
  }
  const timing = sendAtProblem(pushCampaign.definition.sendAt, ctx.now)
  if (timing !== null) found.push({ path: 'definition.sendAt', message: timing })
  return found.length === 0 ? null : failure('validation_failed', undefined, found)
}

function save(
  pushCampaign: PushCampaign,
  action: Extract<PushAction, { type: 'save' }>,
  ctx: PushTransitionContext,
): PushTransitionResult {
  if (pushCampaign.status === 'archived') return failure('invalid_state')
  const changed = !sameDefinition(action.definition, pushCampaign.definition)
  if (pushCampaign.status !== 'draft' && changed) {
    return failure('invalid_state', 'Only the name and the description can change in this status.')
  }
  if (changed) {
    const found = [...ctx.problems]
    if (action.definition.sendAt !== null && !isWholeMinute(action.definition.sendAt)) {
      found.push({ path: 'definition.sendAt', message: 'must be a whole minute' })
    }
    if (found.length > 0) return failure('validation_failed', undefined, found)
  }
  const { description: _description, ...rest } = pushCampaign
  const next: PushCampaign = { ...stamped(rest, ctx), name: action.name }
  if (!changed) next.definitionHash = pushCampaign.definitionHash
  if (action.description !== undefined) next.description = action.description
  if (changed) {
    next.definition = action.definition
    if (!pushCampaign.editors.includes(ctx.actor.id)) next.editors = [...pushCampaign.editors, ctx.actor.id]
  }
  const auditDetails = details(pushCampaign.status, pushCampaign.status, ctx)
  auditDetails.definitionChanged = changed
  return success(next, 'push.update', auditDetails)
}

function submit(pushCampaign: PushCampaign, ctx: PushTransitionContext): PushTransitionResult {
  if (pushCampaign.status !== 'draft') return failure('invalid_state')
  if (ctx.approval === 'off') {
    return failure('invalid_state', 'Approval is switched off in this environment. Publish it directly.')
  }
  const invalid = sendChecks(pushCampaign, ctx)
  if (invalid !== null) return invalid
  const next: PushCampaign = {
    ...stamped(pushCampaign, ctx),
    status: 'in_review',
    review: {
      submittedBy: ctx.actor.id,
      submittedAt: formatTimestamp(ctx.now),
      definitionHash: ctx.definitionHash,
    },
  }
  return success(next, 'push.submit', details('draft', 'in_review', ctx))
}

function withoutReview(pushCampaign: PushCampaign): PushCampaign {
  const { review: _review, ...rest } = pushCampaign
  return rest
}

function withdraw(pushCampaign: PushCampaign, ctx: PushTransitionContext): PushTransitionResult {
  if (pushCampaign.status !== 'in_review') return failure('invalid_state')
  const next: PushCampaign = { ...withoutReview(stamped(pushCampaign, ctx)), status: 'draft' }
  return success(next, 'push.withdraw', details('in_review', 'draft', ctx))
}

function reject(pushCampaign: PushCampaign, note: string, ctx: PushTransitionContext): PushTransitionResult {
  if (pushCampaign.status !== 'in_review') return failure('invalid_state')
  const parsed = noteSchema.safeParse(note)
  if (!parsed.success) {
    return failure('validation_failed', undefined, [
      { path: 'note', message: 'a note of 1 to 500 characters is required' },
    ])
  }
  const next: PushCampaign = {
    ...withoutReview(stamped(pushCampaign, ctx)),
    status: 'draft',
    lastRejection: { by: ctx.actor.id, at: formatTimestamp(ctx.now), note: parsed.data },
  }
  return success(next, 'push.reject', details('in_review', 'draft', ctx))
}

function frozenSegments(pushCampaign: PushCampaign, ctx: PushTransitionContext): Record<string, RuleGroup> {
  const segments = createSafeMap<RuleGroup>()
  const snapshot = pushSegmentSnapshot(pushCampaign.definition, ctx.segmentRules)
  for (const id of Object.keys(snapshot)) {
    const rule = snapshot[id]
    if (rule === null || rule === undefined) throw new TypeError('a referenced segment is missing')
    segments[id] = rule
  }
  return segments
}

interface Publication {
  action: 'push.approve' | 'push.publish'
  publishedBy: string
  approvedBy?: string
  solo?: boolean
}

function schedule(
  pushCampaign: PushCampaign,
  ctx: PushTransitionContext,
  publication: Publication,
): PushTransitionSuccess {
  const approved: PushApproval = {
    definition: structuredClone(pushCampaign.definition),
    segments: frozenSegments(pushCampaign, ctx),
    definitionHash: ctx.definitionHash,
    publishedAt: formatTimestamp(ctx.now),
    publishedBy: publication.publishedBy,
  }
  if (publication.approvedBy !== undefined) approved.approvedBy = publication.approvedBy
  if (publication.solo === true) approved.solo = true
  const { review: _review, lastRejection: _lastRejection, send: _send, ...rest } = stamped(pushCampaign, ctx)
  const next: PushCampaign = {
    ...rest,
    status: 'scheduled',
    editors: [],
    approved,
    send: { dueAt: pushCampaign.definition.sendAt ?? formatTimestamp(ctx.now) },
  }
  const auditDetails = details(pushCampaign.status, 'scheduled', ctx)
  auditDetails.dueAt = next.send?.dueAt ?? ''
  if (publication.approvedBy !== undefined) auditDetails.solo = publication.solo === true
  return success(next, publication.action, auditDetails, ['write_due'])
}

function isSingleApprover(activeApprovers: number): boolean {
  return approvalModeOf('required', activeApprovers) === 'solo'
}

function approve(pushCampaign: PushCampaign, ctx: PushTransitionContext): PushTransitionResult {
  const review = pushCampaign.review
  if (pushCampaign.status !== 'in_review' || review === undefined) return failure('invalid_state')
  const involved = review.submittedBy === ctx.actor.id || pushCampaign.editors.includes(ctx.actor.id)
  if (involved && !isSingleApprover(ctx.activeApprovers)) return failure('self_approval')
  if (involved && !ctx.recentlyAuthenticated) return failure('reauth_required')
  if (!constantTimeEqual(ctx.definitionHash, review.definitionHash)) return failure('review_outdated')
  const invalid = sendChecks(pushCampaign, ctx)
  if (invalid !== null) return invalid
  const result = schedule(pushCampaign, ctx, {
    action: 'push.approve',
    publishedBy: review.submittedBy,
    approvedBy: ctx.actor.id,
    solo: involved,
  })
  const counterparts = [...new Set([review.submittedBy, ...pushCampaign.editors])].filter(
    (id) => id !== ctx.actor.id,
  )
  result.audit.credentialsRelated = { approver: ctx.actor.id, counterparts }
  return result
}

function publish(pushCampaign: PushCampaign, ctx: PushTransitionContext): PushTransitionResult {
  if (pushCampaign.status !== 'draft' && pushCampaign.status !== 'in_review') return failure('invalid_state')
  if (ctx.approval === 'required') return failure('approval_required')
  const invalid = sendChecks(pushCampaign, ctx)
  if (invalid !== null) return invalid
  return schedule(pushCampaign, ctx, { action: 'push.publish', publishedBy: ctx.actor.id })
}

function cancel(pushCampaign: PushCampaign, ctx: PushTransitionContext): PushTransitionResult {
  if (pushCampaign.status !== 'scheduled') return failure('invalid_state')
  const { send: _send, ...rest } = stamped(pushCampaign, ctx)
  return success({ ...rest, status: 'draft' }, 'push.cancel', details('scheduled', 'draft', ctx), [
    'remove_due',
  ])
}

function stop(pushCampaign: PushCampaign, ctx: PushTransitionContext): PushTransitionResult {
  if (pushCampaign.status !== 'sending') return failure('invalid_state')
  return success(
    { ...stamped(pushCampaign, ctx), status: 'stopped' },
    'push.stop',
    details('sending', 'stopped', ctx),
  )
}

function archive(pushCampaign: PushCampaign, ctx: PushTransitionContext): PushTransitionResult {
  if (!ARCHIVABLE.includes(pushCampaign.status)) return failure('invalid_state')
  const next: PushCampaign = { ...withoutReview(stamped(pushCampaign, ctx)), status: 'archived' }
  return success(next, 'push.archive', details(pushCampaign.status, 'archived', ctx), ['move_to_archive'])
}

function copyName(name: string): string {
  return `${truncateUnits(name, MAX_NAME_UNITS - COPY_SUFFIX.length).trimEnd()}${COPY_SUFFIX}`
}

function duplicate(pushCampaign: PushCampaign, id: string, ctx: PushTransitionContext): PushTransitionResult {
  if (!pushCampaignIdSchema.safeParse(id).success || id === pushCampaign.id) {
    throw new TypeError('the id of the copy must be a new push campaign id')
  }
  const now = formatTimestamp(ctx.now)
  const copy: PushCampaign = {
    id,
    name: copyName(pushCampaign.name),
    status: 'draft',
    definition: structuredClone(pushCampaign.definition),
    definitionHash: ctx.definitionHash,
    editors: [ctx.actor.id],
    createdAt: now,
    updatedAt: now,
    createdBy: ctx.actor.id,
    updatedBy: ctx.actor.id,
    version: 1,
  }
  if (pushCampaign.description !== undefined) copy.description = pushCampaign.description
  const auditDetails = createSafeMap<Scalar>()
  auditDetails.source = pushCampaign.id
  auditDetails.definitionHash = ctx.definitionHash
  return success(copy, 'push.duplicate', auditDetails, ['create'])
}

export function pushTransition(
  pushCampaign: PushCampaign,
  action: PushAction,
  ctx: PushTransitionContext,
): PushTransitionResult {
  requireContext(ctx)
  if (!isPermitted(pushCampaign, action, ctx)) return failure('forbidden')
  if (action.type === 'duplicate') return duplicate(pushCampaign, action.id, ctx)
  if (action.version !== pushCampaign.version) return failure('version_conflict')
  switch (action.type) {
    case 'save':
      return save(pushCampaign, action, ctx)
    case 'submit':
      return submit(pushCampaign, ctx)
    case 'withdraw':
      return withdraw(pushCampaign, ctx)
    case 'approve':
      return approve(pushCampaign, ctx)
    case 'reject':
      return reject(pushCampaign, action.note, ctx)
    case 'publish':
      return publish(pushCampaign, ctx)
    case 'cancel':
      return cancel(pushCampaign, ctx)
    case 'stop':
      return stop(pushCampaign, ctx)
    case 'archive':
      return archive(pushCampaign, ctx)
    default:
      return failure('invalid_state')
  }
}
