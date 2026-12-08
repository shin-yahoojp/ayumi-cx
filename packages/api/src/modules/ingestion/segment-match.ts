import { PrivacyError, evaluateRule, segmentMatchRequestSchema, userKey } from '@ayumi-cx/core'
import type {
  LiveCampaign,
  Profile,
  RuleContext,
  RuleGroup,
  SegmentMatch,
  SegmentMatchResponse,
  Subject,
} from '@ayumi-cx/core'
import { getApiKey, getClientAddress } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError, validationFailed } from '../../kernel/http/errors.js'
import { json, parseBody } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { requireApiKey } from '../../kernel/security/access.js'
import type { ModuleDeps } from '../deps.js'
import type { IngestionLimits } from './limits.js'

const SUBJECTS_IN_PARALLEL = 10

const UNKNOWN: SegmentMatch = Object.freeze({ known: false, matched: [] })

interface SegmentRule {
  readonly id: string
  readonly rule: RuleGroup
}

type ProfileRef = { readonly visitorId: string } | { readonly userKey: string }

function refKey(ref: ProfileRef): string {
  return 'visitorId' in ref ? `v:${ref.visitorId}` : `u:${ref.userKey}`
}

function holds(rule: RuleGroup, profile: Profile, ctx: RuleContext): boolean {
  try {
    return evaluateRule(rule, profile, ctx)
  } catch {
    return false
  }
}

export function createSegmentMatchRoutes(
  deps: ModuleDeps,
  parts: { readonly limits: IngestionLimits },
): RouteDefinition[] {
  const { profiles, segments } = deps.repositories
  const { limits } = parts

  function limitAddress(c: ApiContext): void {
    limits.takeAddressRequest(getClientAddress(c).limiterKey)
  }

  async function rulesOf(ids: readonly string[]): Promise<SegmentRule[]> {
    const found = await Promise.all(ids.map((id) => segments.get(id)))
    const rules: SegmentRule[] = []
    const missing: { path: string; message: string }[] = []
    found.forEach((segment, index) => {
      if (segment === null) missing.push({ path: `segments.${index}`, message: 'is not a segment' })
      else rules.push({ id: segment.id, rule: segment.rule })
    })
    if (missing.length > 0) throw new ApiError('validation_failed', { details: missing })
    return rules
  }

  async function refOf(subject: Subject, index: number): Promise<ProfileRef> {
    if ('visitorId' in subject) return { visitorId: subject.visitorId }
    try {
      return { userKey: await userKey(deps.secrets.keys, subject.userId) }
    } catch (error) {
      if (error instanceof PrivacyError) {
        throw validationFailed(`subjects.${index}.userId`, 'is not a valid user id')
      }
      throw error
    }
  }

  async function profileOf(ref: ProfileRef, live: readonly LiveCampaign[]): Promise<Profile | null> {
    const resolved =
      'visitorId' in ref
        ? await profiles.resolveVisitor(ref.visitorId, { live })
        : await profiles.resolveUser(ref.userKey)
    return resolved.profile
  }

  async function answersOf(
    refs: readonly ProfileRef[],
    rules: readonly SegmentRule[],
  ): Promise<Map<string, SegmentMatch>> {
    const pending = new Map(refs.map((ref) => [refKey(ref), ref]))
    const live = refs.some((ref) => 'visitorId' in ref) ? (await deps.liveSet.get()).campaigns : []
    const ctx: RuleContext = { now: deps.clock.now(), timezone: deps.config.timezone, outsideVisit: true }
    const answers = new Map<string, SegmentMatch>()
    const entries = [...pending.entries()]
    for (let start = 0; start < entries.length; start += SUBJECTS_IN_PARALLEL) {
      const chunk = entries.slice(start, start + SUBJECTS_IN_PARALLEL)
      const matches = await Promise.all(
        chunk.map(async ([, ref]): Promise<SegmentMatch> => {
          const profile = await profileOf(ref, live)
          if (profile === null) return UNKNOWN
          const matched = rules.filter(({ rule }) => holds(rule, profile, ctx)).map(({ id }) => id)
          return { known: true, matched }
        }),
      )
      chunk.forEach(([key], offset) => answers.set(key, matches[offset] ?? UNKNOWN))
    }
    return answers
  }

  async function match(c: ApiContext): Promise<Response> {
    const request = parseBody(c, segmentMatchRequestSchema)
    limits.takeMatchSubjects(getApiKey(c).keyId, request.subjects.length)
    const refs = await Promise.all(request.subjects.map(refOf))
    const rules = await rulesOf(request.segments)
    const answers = await answersOf(refs, rules)
    const response: SegmentMatchResponse = {
      results: refs.map((ref) => answers.get(refKey(ref)) ?? UNKNOWN),
    }
    return json(c, response)
  }

  return [
    {
      method: 'POST',
      path: '/v1/server/segments/match',
      access: requireApiKey('segment:match'),
      body: 'json',
      before: limitAddress,
      handler: match,
    },
  ]
}
