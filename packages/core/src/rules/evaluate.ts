import { constantTimeEqual, parseTimestamp } from '../conventions/index.js'
import type {
  Condition,
  DeviceType,
  EventCounter,
  EventSelector,
  NumericOperator,
  Operand,
  Platform,
  Profile,
  ProfileValue,
  RecencyOperator,
  Rule,
  RuleGroup,
  ValueOperator,
} from '../model/index.js'
import { DAY_MS, MAX_EVENT_WINDOW_DAYS, MAX_RULE_DEPTH, isForbiddenKey } from '../model/index.js'
import { recentDays } from './days.js'

export interface RuleContext {
  now: number
  timezone: string
  platform?: Platform | undefined
  deviceType?: DeviceType | undefined
  outsideVisit?: boolean | undefined
}

type ProfileCondition = Extract<Condition, { kind: 'profile' }>

const TRUE_WHEN_MISSING: readonly ValueOperator[] = ['not_exists', 'neq', 'not_in', 'not_contains']

export function eventKeyOf(selector: EventSelector): string {
  return selector.type === 'custom' ? `custom:${selector.name ?? ''}` : selector.type
}

function isHashed(value: unknown): value is { hashed: string } {
  return (
    typeof value === 'object' && value !== null && typeof (value as { hashed?: unknown }).hashed === 'string'
  )
}

function sameValue(actual: ProfileValue, operand: unknown): boolean {
  if (isHashed(actual)) return isHashed(operand) && constantTimeEqual(actual.hashed, operand.hashed)
  return !isHashed(operand) && actual === operand
}

function inList(actual: ProfileValue, operands: unknown): boolean {
  if (!Array.isArray(operands)) return false
  let found = false
  for (const operand of operands as unknown[]) {
    if (sameValue(actual, operand)) found = true
  }
  return found
}

function compareNumbers(operator: NumericOperator, actual: number, expected: number): boolean {
  switch (operator) {
    case 'eq':
      return actual === expected
    case 'neq':
      return actual !== expected
    case 'gt':
      return actual > expected
    case 'gte':
      return actual >= expected
    case 'lt':
      return actual < expected
    case 'lte':
      return actual <= expected
    default:
      return false
  }
}

function compareText(operator: ValueOperator, actual: string, expected: string): boolean {
  if (operator === 'contains') return actual.includes(expected)
  if (operator === 'not_contains') return !actual.includes(expected)
  if (operator === 'starts_with') return actual.startsWith(expected)
  return actual.endsWith(expected)
}

function compareValue(
  operator: ValueOperator,
  actual: ProfileValue,
  operand: Operand | Operand[] | undefined,
): boolean {
  switch (operator) {
    case 'exists':
      return true
    case 'not_exists':
      return false
    case 'eq':
      return sameValue(actual, operand)
    case 'neq':
      return !sameValue(actual, operand)
    case 'in':
      return inList(actual, operand)
    case 'not_in':
      return Array.isArray(operand) && !inList(actual, operand)
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      return (
        typeof actual === 'number' && typeof operand === 'number' && compareNumbers(operator, actual, operand)
      )
    case 'contains':
    case 'not_contains':
    case 'starts_with':
    case 'ends_with':
      return (
        typeof actual === 'string' && typeof operand === 'string' && compareText(operator, actual, operand)
      )
    default:
      return false
  }
}

function readProperty(profile: Profile, key: string): ProfileValue | undefined {
  if (isForbiddenKey(key) || !Object.hasOwn(profile.properties, key)) return undefined
  return profile.properties[key]
}

function profileConditionHolds(condition: ProfileCondition, profile: Profile): boolean {
  const actual = readProperty(profile, condition.key)
  if (actual === undefined) return TRUE_WHEN_MISSING.includes(condition.operator)
  return compareValue(condition.operator, actual, condition.value)
}

function counterOf(profile: Profile, selector: EventSelector): EventCounter | undefined {
  const key = eventKeyOf(selector)
  return Object.hasOwn(profile.counters, key) ? profile.counters[key] : undefined
}

function bucketCount(counter: EventCounter, day: string): number {
  if (!Object.hasOwn(counter.days, day)) return 0
  const count = counter.days[day]
  return typeof count === 'number' && count > 0 ? count : 0
}

function countWithin(counter: EventCounter | undefined, days: number, ctx: RuleContext): number {
  if (counter === undefined) return 0
  let total = 0
  const span = Math.min(days, MAX_EVENT_WINDOW_DAYS)
  for (const day of recentDays(ctx.now, ctx.timezone, span)) total += bucketCount(counter, day)
  return total
}

function eventCount(
  condition: Extract<Condition, { kind: 'event_count' }>,
  profile: Profile,
  ctx: RuleContext,
) {
  const counter = counterOf(profile, condition.event)
  if (condition.withinDays !== undefined) return countWithin(counter, condition.withinDays, ctx)
  return counter === undefined ? 0 : counter.total
}

function recency(operator: RecencyOperator, within: boolean): boolean {
  return operator === 'within_days' ? within : !within
}

function seenWithin(
  timestamp: string | undefined,
  operator: RecencyOperator,
  days: number,
  now: number,
): boolean {
  if (timestamp === undefined || !Number.isFinite(now)) return false
  const at = parseTimestamp(timestamp)
  if (at === null) return false
  return recency(operator, now - at < days * DAY_MS)
}

function lastSeenOf(profile: Profile, ctx: RuleContext): string | undefined {
  return ctx.outsideVisit === true ? profile.lastSeenAt : profile.previousSeenAt
}

function platformMatches(platforms: readonly Platform[], profile: Profile, ctx: RuleContext): boolean {
  if (ctx.platform !== undefined) return platforms.includes(ctx.platform)
  return profile.platforms.some((platform) => platforms.includes(platform))
}

function conditionHolds(condition: Condition, profile: Profile, ctx: RuleContext): boolean {
  switch (condition.kind) {
    case 'profile':
      return profileConditionHolds(condition, profile)
    case 'event_count':
      return compareNumbers(condition.operator, eventCount(condition, profile, ctx), condition.value)
    case 'last_event':
      return recency(
        condition.operator,
        countWithin(counterOf(profile, condition.event), condition.value, ctx) > 0,
      )
    case 'first_seen':
      return seenWithin(profile.firstSeenAt, condition.operator, condition.value, ctx.now)
    case 'last_seen':
      return seenWithin(lastSeenOf(profile, ctx), condition.operator, condition.value, ctx.now)
    case 'session_count':
      return compareNumbers(condition.operator, profile.sessionCount, condition.value)
    case 'identity':
      return profile.kind === condition.value
    case 'platform':
      return platformMatches(condition.value, profile, ctx)
    default:
      return false
  }
}

function groupHolds(group: RuleGroup, profile: Profile, ctx: RuleContext, depth: number): boolean {
  if (depth > MAX_RULE_DEPTH) throw new RangeError('the rule is nested more deeply than the limit allows')
  const holds = (child: Rule): boolean => ruleHolds(child, profile, ctx, depth + 1)
  const result = group.op === 'and' ? group.children.every(holds) : group.children.some(holds)
  return group.not === true ? !result : result
}

function ruleHolds(rule: Rule, profile: Profile, ctx: RuleContext, depth: number): boolean {
  return rule.kind === 'group' ? groupHolds(rule, profile, ctx, depth) : conditionHolds(rule, profile, ctx)
}

export function evaluateRule(rule: Rule, profile: Profile, ctx: RuleContext): boolean {
  return ruleHolds(rule, profile, ctx, 1)
}
