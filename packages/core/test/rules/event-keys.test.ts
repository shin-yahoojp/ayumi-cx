import { describe, expect, it } from 'vitest'
import type { Definition, RuleGroup } from '../../src/model/index.js'
import { MAX_LIVE_EVENT_KEYS, referencedEventKeys } from '../../src/rules/index.js'
import { group, makeTargeting, safeMap } from './helpers.js'

const SEG_A = 'seg_01jd0000000000000000000001'
const SEG_B = 'seg_01jd0000000000000000000002'
const SEG_C = 'seg_01jd0000000000000000000003'

function definition(overrides: Partial<Definition> = {}): Definition {
  return {
    priority: 500,
    coexistence: 'exclusive',
    targeting: makeTargeting(),
    schedule: {},
    trigger: { type: 'immediate' },
    frequency: { stopAfterConversion: true },
    variants: [],
    ...overrides,
  }
}

const viewed: RuleGroup = group('and', [
  { kind: 'event_count', event: { type: 'page_view' }, operator: 'gte', value: 3, withinDays: 7 },
  group('or', [
    { kind: 'last_event', event: { type: 'custom', name: 'cart.add' }, operator: 'within_days', value: 3 },
    { kind: 'profile', key: 'tier', operator: 'eq', value: 'gold' },
  ]),
])
const purchased: RuleGroup = group('and', [
  { kind: 'event_count', event: { type: 'custom', name: 'purchase' }, operator: 'gt', value: 0 },
])

describe('referencedEventKeys', () => {
  it('is empty when nothing reads a counter', () => {
    expect(referencedEventKeys(definition(), {})).toEqual([])
    const trigger: Definition['trigger'] = { type: 'event', name: 'cart.add' }
    expect(referencedEventKeys(definition({ trigger }), {})).toEqual([])
  })

  it('collects the inline rule, the referenced segment rules and the goal, sorted and distinct', () => {
    const targeting = makeTargeting({
      rule: group('and', [
        { kind: 'last_event', event: { type: 'session_start' }, operator: 'within_days', value: 1 },
      ]),
      segments: { include: [SEG_A], includeMode: 'any', exclude: [SEG_B] },
    })
    const goal: Definition['goal'] = { event: { type: 'custom', name: 'purchase' }, window: '7d' }
    const keys = referencedEventKeys(
      definition({ targeting, goal }),
      safeMap({ [SEG_A]: viewed, [SEG_B]: purchased }),
    )
    expect(keys).toEqual(['custom:cart.add', 'custom:purchase', 'page_view', 'session_start'])
  })

  it('ignores segment rules that the targeting does not reference, and missing ones', () => {
    const targeting = makeTargeting({
      segments: { include: [SEG_A, SEG_C], includeMode: 'any', exclude: [] },
    })
    const rules = safeMap<RuleGroup | null>({ [SEG_A]: null, [SEG_B]: purchased })
    expect(referencedEventKeys(definition({ targeting }), rules)).toEqual([])
  })

  it('names a goal on a built-in event by its type', () => {
    const goal: Definition['goal'] = { event: { type: 'campaign_click' }, window: 'session' }
    expect(referencedEventKeys(definition({ goal }), {})).toEqual(['campaign_click'])
  })

  it('walks deep rules without recursion', () => {
    let rule: RuleGroup = purchased
    for (let depth = 0; depth < 20_000; depth += 1) rule = group('and', [rule])
    expect(referencedEventKeys(definition({ targeting: makeTargeting({ rule }) }), {})).toEqual([
      'custom:purchase',
    ])
  })

  it('states the limit of the live set', () => {
    expect(MAX_LIVE_EVENT_KEYS).toBe(40)
  })
})
