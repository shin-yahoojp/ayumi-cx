import { campaignIdSchema, formatTimestamp } from '@ayumi-cx/core'
import type { RuleGroup, Scalar, Targeting } from '@ayumi-cx/core'
import { getOperator, getRequestId } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError } from '../../kernel/http/errors.js'
import { parseParam } from '../../kernel/http/responses.js'
import { ConditionFailedError } from '../../kernel/ports/document-store.js'
import { describeError } from '../../kernel/ports/logger.js'
import { REAUTH_WINDOW_MS } from '../../kernel/security/access.js'
import type { OperatorPrincipal } from '../../kernel/security/principal.js'
import type { AuditInput } from '../../storage/audit-log.js'
import { IncompleteCommitError } from '../../storage/campaigns.js'
import type { LoadedCampaign } from '../../storage/campaigns.js'
import { StorageLimitError, nullMap } from '../../storage/documents.js'
import { SegmentNameTakenError } from '../../storage/segments.js'
import type { ModuleDeps } from '../deps.js'

export type SegmentRules = Record<string, RuleGroup | null>

export interface AuditSubject {
  readonly action: string
  readonly target?: { type: string; id: string; label?: string }
  readonly details?: Record<string, Scalar>
}

export function nowStamp(deps: ModuleDeps): string {
  return formatTimestamp(deps.clock.now())
}

export function isRecentlyAuthenticated(principal: OperatorPrincipal, now: number): boolean {
  const at = principal.authenticatedAt
  return at !== null && at <= now && now - at < REAUTH_WINDOW_MS
}

export function campaignIdParam(c: ApiContext): string {
  return parseParam(c, 'id', campaignIdSchema)
}

export async function loadCampaign(deps: ModuleDeps, id: string): Promise<LoadedCampaign> {
  const loaded = await deps.repositories.campaigns.get(id)
  if (loaded === null) throw new ApiError('not_found')
  return loaded
}

export function referencedSegmentIds(targeting: Targeting): string[] {
  return [...new Set([...targeting.segments.include, ...targeting.segments.exclude])]
}

export async function segmentRulesFor(deps: ModuleDeps, targeting: Targeting): Promise<SegmentRules> {
  const rules = nullMap<RuleGroup | null>()
  for (const id of referencedSegmentIds(targeting)) {
    const segment = await deps.repositories.segments.get(id)
    rules[id] = segment === null ? null : segment.rule
  }
  return rules
}

export function toApiError(error: unknown): unknown {
  if (error instanceof ApiError || error instanceof IncompleteCommitError) return error
  if (error instanceof ConditionFailedError) return new ApiError('version_conflict')
  if (error instanceof StorageLimitError) return new ApiError('limit_exceeded')
  if (error instanceof SegmentNameTakenError) {
    return new ApiError('already_exists', { details: [{ path: 'name', message: error.segmentId }] })
  }
  return error
}

function auditBase(c: ApiContext, subject: AuditSubject): Omit<AuditInput, 'outcome'> {
  const principal = getOperator(c)
  return {
    actor: { type: 'operator', id: principal.operatorId, label: principal.operatorId },
    action: subject.action,
    requestId: getRequestId(c),
    ...(subject.target === undefined ? {} : { target: subject.target }),
    ...(subject.details === undefined ? {} : { details: subject.details }),
  }
}

async function appendOrRefuse(deps: ModuleDeps, entry: AuditInput): Promise<void> {
  try {
    await deps.auditLog.append(entry)
  } catch (error) {
    deps.logger.error('audit_append_failed', describeError(error))
    throw new ApiError('unavailable')
  }
}

export async function audited<T>(
  deps: ModuleDeps,
  c: ApiContext,
  subject: AuditSubject,
  change: () => Promise<T>,
): Promise<T> {
  const base = auditBase(c, subject)
  await appendOrRefuse(deps, { ...base, outcome: 'success' })
  try {
    return await change()
  } catch (error) {
    if (!(error instanceof IncompleteCommitError)) {
      await deps.auditLog.append({ ...base, outcome: 'failure' }).catch((failure: unknown) => {
        deps.logger.error('audit_append_failed', describeError(failure))
      })
    }
    throw toApiError(error)
  }
}

export async function auditDenied(deps: ModuleDeps, c: ApiContext, subject: AuditSubject): Promise<void> {
  await deps.denials.record(auditBase(c, subject), subject.action).catch((error: unknown) => {
    deps.logger.error('audit_append_failed', describeError(error))
  })
}
