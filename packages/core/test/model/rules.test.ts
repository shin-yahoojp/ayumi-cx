import { describe, expect, it } from 'vitest'
import {
  NUMERIC_OPERATORS,
  VALUE_OPERATORS,
  conditionSchema,
  countConditions,
  eventSelectorSchema,
  operandSchema,
  ruleGroupSchema,
  ruleSchema,
} from '../../src/model/rules.js'
import type { Rule } from '../../src/model/rules.js'
import { minimalRule, validRule } from './fixtures.js'
import { accepts, rejects, rejectsUnknownKey } from './helpers.js'

function group(children: unknown[]): Record<string, unknown> {
  return { kind: 'group', op: 'and', children }
}

function nested(depth: number): Record<string, unknown> {
  let rule = group([])
  for (let level = 1; level < depth; level += 1) rule = group([rule])
  return rule
}

const identity = { kind: 'identity', value: 'anonymous' }

function conditions(count: number): unknown[] {
  return Array.from({ length: count }, () => identity)
}

describe('ruleGroupSchema', () => {
  it('accepts a complete rule and an empty group', () => {
    expect(accepts(ruleGroupSchema, validRule())).toEqual(validRule())
    expect(accepts(ruleGroupSchema, minimalRule())).toEqual(minimalRule())
  })

  it('rejects unknown keys in groups and conditions', () => {
    rejectsUnknownKey(ruleGroupSchema, minimalRule())
    rejects(ruleGroupSchema, group([{ ...identity, extra: 1 }]))
    rejects(ruleGroupSchema, group([{ ...group([]), extra: 1 }]))
  })

  it('accepts four levels of groups and rejects five', () => {
    accepts(ruleGroupSchema, nested(4))
    rejects(ruleGroupSchema, nested(5))
  })

  it('rejects very deep nesting without exhausting the stack', () => {
    expect(ruleGroupSchema.safeParse(nested(20_000)).success).toBe(false)
  })

  it('accepts 50 conditions and rejects 51, wherever they sit', () => {
    accepts(ruleGroupSchema, group(conditions(50)))
    rejects(ruleGroupSchema, group(conditions(51)))
    accepts(ruleGroupSchema, group([group(conditions(25)), group([group(conditions(25))])]))
    rejects(ruleGroupSchema, group([group(conditions(25)), group([group(conditions(26))])]))
  })

  it('rejects a condition as the root and other malformed groups', () => {
    rejects(ruleGroupSchema, identity)
    rejects(ruleGroupSchema, { kind: 'group', op: 'xor', children: [] })
    rejects(ruleGroupSchema, { kind: 'group', op: 'and' })
    rejects(ruleGroupSchema, { kind: 'group', op: 'and', not: 'yes', children: [] })
    rejects(ruleGroupSchema, group([{ kind: 'unknown' }]))
    rejects(ruleGroupSchema, null)
  })

  it('counts conditions through nested groups', () => {
    const rule = accepts(ruleGroupSchema, group([identity, group([identity, group([identity])]), group([])]))
    expect(countConditions(rule)).toBe(3)
    expect(countConditions(accepts(ruleGroupSchema, minimalRule()))).toBe(0)
  })
})

describe('ruleSchema', () => {
  it('accepts a group or a single condition', () => {
    const parsed: Rule = accepts(ruleSchema, identity)
    expect(parsed).toEqual(identity)
    accepts(ruleSchema, validRule())
    rejects(ruleSchema, { kind: 'nothing' })
  })
})

describe('profile conditions', () => {
  const base = { kind: 'profile', key: 'plan' }

  it.each(VALUE_OPERATORS.filter((operator) => !['in', 'not_in', 'exists', 'not_exists'].includes(operator)))(
    '%s takes exactly one operand',
    (operator) => {
      accepts(conditionSchema, { ...base, operator, value: 'pro' })
      accepts(conditionSchema, { ...base, operator, value: 3 })
      accepts(conditionSchema, { ...base, operator, value: false })
      accepts(conditionSchema, {
        ...base,
        operator,
        value: { hashed: 'k1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
      })
      rejects(conditionSchema, { ...base, operator })
      rejects(conditionSchema, { ...base, operator, value: ['pro'] })
    },
  )

  it.each(['in', 'not_in'])('%s takes a list of 1-50 operands', (operator) => {
    accepts(conditionSchema, { ...base, operator, value: ['pro'] })
    accepts(conditionSchema, { ...base, operator, value: Array.from({ length: 50 }, (_, index) => index) })
    rejects(conditionSchema, { ...base, operator, value: Array.from({ length: 51 }, (_, index) => index) })
    rejects(conditionSchema, { ...base, operator, value: [] })
    rejects(conditionSchema, { ...base, operator, value: 'pro' })
    rejects(conditionSchema, { ...base, operator })
  })

  it.each(['exists', 'not_exists'])('%s takes no value', (operator) => {
    accepts(conditionSchema, { ...base, operator })
    rejects(conditionSchema, { ...base, operator, value: 'pro' })
    rejects(conditionSchema, { ...base, operator, value: [] })
  })

  it('validates the key and the operator', () => {
    rejects(conditionSchema, { kind: 'profile', key: 'bad-key', operator: 'exists' })
    rejects(conditionSchema, { kind: 'profile', key: '__proto__', operator: 'exists' })
    rejects(conditionSchema, { kind: 'profile', key: 'constructor', operator: 'exists' })
    rejects(conditionSchema, { kind: 'profile', key: 'plan', operator: 'matches', value: 'x' })
    rejects(conditionSchema, { kind: 'profile', operator: 'exists' })
    rejectsUnknownKey(conditionSchema, { kind: 'profile', key: 'plan', operator: 'exists' })
  })

  it('bounds operands like profile property values', () => {
    accepts(operandSchema, 'x'.repeat(256))
    rejects(operandSchema, 'x'.repeat(257))
    rejects(operandSchema, 9_007_199_254_740_992)
    rejects(operandSchema, null)
    rejects(operandSchema, { hashed: 'k1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', extra: 1 })
    rejects(operandSchema, { value: 1 })
  })
})

describe('event conditions', () => {
  const event = { type: 'custom', name: 'purchase' }

  it('bounds event_count', () => {
    const base = { kind: 'event_count', event, operator: 'gte', value: 1 }
    for (const operator of NUMERIC_OPERATORS) accepts(conditionSchema, { ...base, operator })
    accepts(conditionSchema, { ...base, value: 0 })
    accepts(conditionSchema, { ...base, withinDays: 1 })
    accepts(conditionSchema, { ...base, withinDays: 30 })
    rejects(conditionSchema, { ...base, withinDays: 0 })
    rejects(conditionSchema, { ...base, withinDays: 31 })
    rejects(conditionSchema, { ...base, withinDays: 1.5 })
    rejects(conditionSchema, { ...base, value: -1 })
    rejects(conditionSchema, { ...base, value: 1.5 })
    rejects(conditionSchema, { ...base, operator: 'contains' })
    rejects(conditionSchema, { kind: 'event_count', operator: 'gte', value: 1 })
    rejectsUnknownKey(conditionSchema, base)
  })

  it('bounds last_event to 1-30 days', () => {
    const base = { kind: 'last_event', event, operator: 'within_days', value: 1 }
    accepts(conditionSchema, base)
    accepts(conditionSchema, { ...base, operator: 'not_within_days', value: 30 })
    rejects(conditionSchema, { ...base, value: 0 })
    rejects(conditionSchema, { ...base, value: 31 })
    rejects(conditionSchema, { ...base, operator: 'eq' })
    rejectsUnknownKey(conditionSchema, base)
  })

  it.each(['first_seen', 'last_seen'])('bounds %s to 1-3650 days', (kind) => {
    const base = { kind, operator: 'within_days', value: 1 }
    accepts(conditionSchema, base)
    accepts(conditionSchema, { ...base, operator: 'not_within_days', value: 3650 })
    rejects(conditionSchema, { ...base, value: 0 })
    rejects(conditionSchema, { ...base, value: 3651 })
    rejects(conditionSchema, { ...base, value: 2.5 })
    rejectsUnknownKey(conditionSchema, base)
  })

  it('validates session_count, identity and platform', () => {
    accepts(conditionSchema, { kind: 'session_count', operator: 'lt', value: 0 })
    rejects(conditionSchema, { kind: 'session_count', operator: 'lt', value: -1 })
    rejects(conditionSchema, { kind: 'session_count', operator: 'within_days', value: 1 })
    rejectsUnknownKey(conditionSchema, { kind: 'session_count', operator: 'lt', value: 3 })
    accepts(conditionSchema, { kind: 'identity', value: 'identified' })
    rejects(conditionSchema, { kind: 'identity', value: 'all' })
    rejectsUnknownKey(conditionSchema, { kind: 'identity', value: 'identified' })
    accepts(conditionSchema, { kind: 'platform', value: ['web', 'ios', 'android'] })
    accepts(conditionSchema, { kind: 'platform', value: [] })
    rejects(conditionSchema, { kind: 'platform', value: ['web', 'ios', 'android', 'web'] })
    rejects(conditionSchema, { kind: 'platform', value: ['flutter'] })
    rejects(conditionSchema, { kind: 'platform', value: ['server'] })
    rejects(conditionSchema, { kind: 'platform', value: 'web' })
    rejectsUnknownKey(conditionSchema, { kind: 'platform', value: ['web'] })
  })
})

describe('eventSelectorSchema', () => {
  it('requires a name exactly for custom events', () => {
    accepts(eventSelectorSchema, { type: 'custom', name: 'purchase' })
    accepts(eventSelectorSchema, { type: 'page_view' })
    rejects(eventSelectorSchema, { type: 'custom' })
    rejects(eventSelectorSchema, { type: 'page_view', name: 'purchase' })
    rejects(eventSelectorSchema, { type: 'custom', name: 'ayumi_reserved' })
    rejects(eventSelectorSchema, { type: 'custom', name: 'not a name' })
    rejects(eventSelectorSchema, { type: 'purchase' })
    rejectsUnknownKey(eventSelectorSchema, { type: 'page_view' })
  })
})
