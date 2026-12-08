import type {
  DeviceType,
  Location,
  LocationRule,
  Platform,
  Profile,
  RuleGroup,
  Targeting,
} from '../model/index.js'
import { isForbiddenKey } from '../model/index.js'
import { type RuleContext, evaluateRule } from './evaluate.js'
import { globMatch } from './glob.js'

export interface TargetingRequest {
  platform: Platform
  deviceType?: DeviceType | undefined
  location: Location
}

export interface TargetingContext {
  now: number
  timezone: string
}

export type TargetingMismatch = 'platform' | 'audience' | 'device_type' | 'segment' | 'rule' | 'location'

export type TargetingResult =
  { matches: true } | { matches: false; reason: TargetingMismatch; detail?: string }

export type SegmentRules = Readonly<Record<string, RuleGroup | null | undefined>>

interface LocationValues {
  url?: string | undefined
  path?: string | undefined
  screen?: string | undefined
}

function segmentRule(segmentRules: SegmentRules, id: string): RuleGroup | null {
  if (isForbiddenKey(id) || !Object.hasOwn(segmentRules, id)) return null
  return segmentRules[id] ?? null
}

export function missingSegments(targeting: Targeting, segmentRules: SegmentRules): string[] {
  const referenced = [...targeting.segments.include, ...targeting.segments.exclude]
  return [...new Set(referenced)].filter((id) => segmentRule(segmentRules, id) === null)
}

function pathOf(url: string): string | undefined {
  try {
    return new URL(url).pathname
  } catch {
    return undefined
  }
}

function locationValues(location: Location): LocationValues {
  if (location.kind === 'screen') return { screen: location.screen.name }
  return { url: location.page.url, path: pathOf(location.page.url) }
}

function locationRuleMatches(rule: LocationRule, values: LocationValues): boolean {
  const input = values[rule.field]
  if (input === undefined) return false
  switch (rule.operator) {
    case 'equals':
      return input === rule.value
    case 'starts_with':
      return input.startsWith(rule.value)
    case 'ends_with':
      return input.endsWith(rule.value)
    case 'contains':
      return input.includes(rule.value)
    case 'glob':
      return globMatch(rule.value, input)
    default:
      return false
  }
}

function locationMatches(targeting: Targeting, request: TargetingRequest): boolean {
  const lists = request.platform === 'web' ? targeting.pages : targeting.screens
  const expectedKind = request.platform === 'web' ? 'page' : 'screen'
  const values = request.location.kind === expectedKind ? locationValues(request.location) : {}
  const matches = (rule: LocationRule): boolean => locationRuleMatches(rule, values)
  if (lists.include.length > 0 && !lists.include.some(matches)) return false
  return !lists.exclude.some(matches)
}

function segmentMismatch(
  targeting: Targeting,
  segmentRules: SegmentRules,
  profile: Profile,
  ctx: RuleContext,
): string | null {
  const inSegment = (id: string): boolean => {
    const rule = segmentRule(segmentRules, id)
    return rule !== null && evaluateRule(rule, profile, ctx)
  }
  const { include, includeMode, exclude } = targeting.segments
  const missing = missingSegments(targeting, segmentRules)
  // A missing excluded segment cannot be evaluated, so nobody is known to be outside it: fail closed.
  if (exclude.some((id) => missing.includes(id))) return 'an excluded segment no longer exists'
  if (include.length > 0) {
    const included = includeMode === 'all' ? include.every(inSegment) : include.some(inSegment)
    if (!included && include.some((id) => missing.includes(id))) return 'an included segment no longer exists'
    if (!included) return 'the profile is not in the included segments'
  }
  return exclude.some(inSegment) ? 'the profile is in an excluded segment' : null
}

function mismatch(reason: TargetingMismatch, detail?: string): TargetingResult {
  return detail === undefined ? { matches: false, reason } : { matches: false, reason, detail }
}

export function matchTargeting(
  targeting: Targeting,
  segmentRules: SegmentRules,
  profile: Profile,
  request: TargetingRequest,
  ctx: TargetingContext,
): TargetingResult {
  if (!targeting.platforms.includes(request.platform)) return mismatch('platform')
  if (targeting.audience !== 'all' && targeting.audience !== profile.kind) return mismatch('audience')
  if (targeting.deviceTypes !== undefined) {
    if (request.deviceType === undefined || !targeting.deviceTypes.includes(request.deviceType)) {
      return mismatch('device_type')
    }
  }
  const ruleContext: RuleContext = {
    now: ctx.now,
    timezone: ctx.timezone,
    platform: request.platform,
    deviceType: request.deviceType,
  }
  const segmentDetail = segmentMismatch(targeting, segmentRules, profile, ruleContext)
  if (segmentDetail !== null) return mismatch('segment', segmentDetail)
  if (targeting.rule !== undefined && !evaluateRule(targeting.rule, profile, ruleContext))
    return mismatch('rule')
  if (!locationMatches(targeting, request)) return mismatch('location')
  return { matches: true }
}
