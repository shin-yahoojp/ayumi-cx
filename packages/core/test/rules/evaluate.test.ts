import { describe, expect, it } from 'vitest'
import type { Condition, Operand, Rule, ValueOperator } from '../../src/model/index.js'
import { VALUE_OPERATORS } from '../../src/model/index.js'
import { evaluateRule, eventKeyOf } from '../../src/rules/index.js'
import { TOKYO, at, counter, group, makeProfile } from './helpers.js'

const HASH_A = `k1.${'a'.repeat(43)}`
const HASH_B = `k1.${'b'.repeat(43)}`
const NOW = at('2026-03-10T03:00:00.000Z')
const ctx = { now: NOW, timezone: TOKYO }

function profileCondition(operator: ValueOperator, value?: Operand | Operand[]): Condition {
  return value === undefined
    ? { kind: 'profile', key: 'field', operator }
    : { kind: 'profile', key: 'field', operator, value }
}

const SINGLE_OPERANDS: Record<string, Operand> = {
  eq: 'gold',
  neq: 'gold',
  gt: 5,
  gte: 5,
  lt: 5,
  lte: 5,
  contains: 'ol',
  not_contains: 'ol',
  starts_with: 'go',
  ends_with: 'ld',
}

function conditionFor(operator: ValueOperator): Condition {
  if (operator === 'exists' || operator === 'not_exists') return profileCondition(operator)
  if (operator === 'in' || operator === 'not_in') return profileCondition(operator, ['gold', 5])
  return profileCondition(operator, SINGLE_OPERANDS[operator])
}

function hashedConditionFor(operator: ValueOperator): Condition {
  if (operator === 'exists' || operator === 'not_exists') return profileCondition(operator)
  if (operator === 'in' || operator === 'not_in') return profileCondition(operator, [{ hashed: HASH_A }])
  return profileCondition(operator, { hashed: HASH_A })
}

function evaluate(rule: Rule, properties: Record<string, unknown>): boolean {
  return evaluateRule(rule, makeProfile({ properties: properties as never }), ctx)
}

describe('evaluateRule: profile conditions, every operator', () => {
  const table: [ValueOperator, { missing: boolean; wrongType: boolean; plain: boolean; hashed: boolean }][] =
    [
      ['eq', { missing: false, wrongType: false, plain: true, hashed: true }],
      ['neq', { missing: true, wrongType: true, plain: false, hashed: false }],
      ['gt', { missing: false, wrongType: false, plain: true, hashed: false }],
      ['gte', { missing: false, wrongType: false, plain: true, hashed: false }],
      ['lt', { missing: false, wrongType: false, plain: true, hashed: false }],
      ['lte', { missing: false, wrongType: false, plain: true, hashed: false }],
      ['contains', { missing: false, wrongType: false, plain: true, hashed: false }],
      ['not_contains', { missing: true, wrongType: false, plain: false, hashed: false }],
      ['starts_with', { missing: false, wrongType: false, plain: true, hashed: false }],
      ['ends_with', { missing: false, wrongType: false, plain: true, hashed: false }],
      ['in', { missing: false, wrongType: false, plain: true, hashed: true }],
      ['not_in', { missing: true, wrongType: true, plain: false, hashed: false }],
      ['exists', { missing: false, wrongType: true, plain: true, hashed: true }],
      ['not_exists', { missing: true, wrongType: false, plain: false, hashed: false }],
    ]

  const PLAIN_VALUES: Record<string, string | number> = {
    eq: 'gold',
    neq: 'gold',
    gt: 6,
    gte: 5,
    lt: 4,
    lte: 5,
    contains: 'gold',
    not_contains: 'gold',
    starts_with: 'gold',
    ends_with: 'gold',
    in: 'gold',
    not_in: 'gold',
    exists: 'gold',
    not_exists: 'gold',
  }

  const WRONG_TYPE_VALUES: Record<string, string | number | boolean> = {
    eq: 5,
    neq: 5,
    gt: '6',
    gte: '5',
    lt: true,
    lte: '5',
    contains: 5,
    not_contains: 5,
    starts_with: 5,
    ends_with: true,
    in: '5',
    not_in: '5',
    exists: 5,
    not_exists: 5,
  }

  it('covers every operator of the language', () => {
    expect(table.map(([operator]) => operator).sort()).toEqual([...VALUE_OPERATORS].sort())
  })

  it.each(table)('%s on a missing property', (operator, expected) => {
    expect(evaluate(conditionFor(operator), {})).toBe(expected.missing)
  })

  it.each(table)('%s on a value of another type', (operator, expected) => {
    expect(evaluate(conditionFor(operator), { field: WRONG_TYPE_VALUES[operator] })).toBe(expected.wrongType)
  })

  it.each(table)('%s on a plain value that satisfies the positive form', (operator, expected) => {
    expect(evaluate(conditionFor(operator), { field: PLAIN_VALUES[operator] })).toBe(expected.plain)
  })

  it.each(table)('%s on a pseudonymized value with the same pseudonym as operand', (operator, expected) => {
    expect(evaluate(hashedConditionFor(operator), { field: { hashed: HASH_A } })).toBe(expected.hashed)
  })

  it.each(table)('%s on a pseudonymized value with a plain operand', (operator) => {
    const result = evaluate(conditionFor(operator), { field: { hashed: HASH_A } })
    expect(result).toBe(operator === 'neq' || operator === 'not_in' || operator === 'exists')
  })

  it('compares pseudonyms for equality only', () => {
    const stored = { field: { hashed: HASH_A } }
    expect(evaluate(profileCondition('eq', { hashed: HASH_B }), stored)).toBe(false)
    expect(evaluate(profileCondition('neq', { hashed: HASH_B }), stored)).toBe(true)
    expect(evaluate(profileCondition('in', [{ hashed: HASH_B }, { hashed: HASH_A }]), stored)).toBe(true)
    expect(evaluate(profileCondition('in', [{ hashed: HASH_B }]), stored)).toBe(false)
    expect(evaluate(profileCondition('not_in', [{ hashed: HASH_B }]), stored)).toBe(true)
    expect(evaluate(profileCondition('not_in', [{ hashed: HASH_B }, { hashed: HASH_A }]), stored)).toBe(false)
    expect(evaluate(profileCondition('eq', HASH_A), stored)).toBe(false)
    expect(evaluate(profileCondition('contains', 'k1.'), stored)).toBe(false)
    expect(evaluate(profileCondition('starts_with', 'k1.'), stored)).toBe(false)
  })

  it('never matches a plain value against a pseudonymized operand', () => {
    const stored = { field: HASH_A }
    expect(evaluate(profileCondition('eq', { hashed: HASH_A }), stored)).toBe(false)
    expect(evaluate(profileCondition('neq', { hashed: HASH_A }), stored)).toBe(true)
    expect(evaluate(profileCondition('in', [{ hashed: HASH_A }]), stored)).toBe(false)
    expect(evaluate(profileCondition('not_in', [{ hashed: HASH_A }]), stored)).toBe(true)
  })

  it('compares without coercion', () => {
    expect(evaluate(profileCondition('eq', 1), { field: '1' })).toBe(false)
    expect(evaluate(profileCondition('eq', 1), { field: true })).toBe(false)
    expect(evaluate(profileCondition('eq', 0), { field: false })).toBe(false)
    expect(evaluate(profileCondition('eq', ''), { field: false })).toBe(false)
    expect(evaluate(profileCondition('eq', 1), { field: 1.0 })).toBe(true)
    expect(evaluate(profileCondition('eq', false), { field: false })).toBe(true)
    expect(evaluate(profileCondition('in', ['1', true]), { field: 1 })).toBe(false)
    expect(evaluate(profileCondition('in', ['1', true, 1]), { field: 1 })).toBe(true)
    expect(evaluate(profileCondition('gt', 1), { field: '2' })).toBe(false)
    expect(evaluate(profileCondition('gt', 1), { field: true })).toBe(false)
  })

  it('applies the numeric comparisons at their boundaries', () => {
    expect(evaluate(profileCondition('gt', 5), { field: 5 })).toBe(false)
    expect(evaluate(profileCondition('gte', 5), { field: 5 })).toBe(true)
    expect(evaluate(profileCondition('lt', 5), { field: 5 })).toBe(false)
    expect(evaluate(profileCondition('lte', 5), { field: 5 })).toBe(true)
    expect(evaluate(profileCondition('lt', 5), { field: 4.999 })).toBe(true)
    expect(evaluate(profileCondition('gt', -1), { field: 0 })).toBe(true)
  })

  it('matches text case-sensitively by UTF-16 code units', () => {
    expect(evaluate(profileCondition('contains', 'OL'), { field: 'gold' })).toBe(false)
    expect(evaluate(profileCondition('starts_with', 'Go'), { field: 'gold' })).toBe(false)
    expect(evaluate(profileCondition('ends_with', 'LD'), { field: 'gold' })).toBe(false)
    expect(evaluate(profileCondition('not_contains', 'OL'), { field: 'gold' })).toBe(true)
    expect(evaluate(profileCondition('contains', ''), { field: 'gold' })).toBe(true)
    expect(evaluate(profileCondition('eq', 'é'), { field: 'é' })).toBe(false)
  })

  it('reads own properties only', () => {
    for (const key of ['toString', 'constructor', '__proto__', 'prototype', 'hasOwnProperty']) {
      const exists: Condition = { kind: 'profile', key, operator: 'exists' }
      const notExists: Condition = { kind: 'profile', key, operator: 'not_exists' }
      expect(evaluateRule(exists, makeProfile(), ctx)).toBe(false)
      expect(evaluateRule(notExists, makeProfile(), ctx)).toBe(true)
    }
    const plain = makeProfile()
    plain.properties = JSON.parse('{"__proto__":"x","constructor":"y"}') as never
    expect(evaluateRule({ kind: 'profile', key: '__proto__', operator: 'exists' }, plain, ctx)).toBe(false)
    expect(
      evaluateRule({ kind: 'profile', key: 'constructor', operator: 'eq', value: 'y' }, plain, ctx),
    ).toBe(false)
  })

  it('is false for an operator outside the language', () => {
    const odd = { kind: 'profile', key: 'field', operator: 'matches', value: 'gold' } as unknown as Condition
    expect(evaluate(odd, { field: 'gold' })).toBe(false)
  })

  it('handles operands of the wrong shape without matching', () => {
    const listForEq = { kind: 'profile', key: 'field', operator: 'eq', value: ['gold'] } as Condition
    const scalarForIn = { kind: 'profile', key: 'field', operator: 'in', value: 'gold' } as Condition
    const scalarForNotIn = { kind: 'profile', key: 'field', operator: 'not_in', value: 'gold' } as Condition
    const noValue = { kind: 'profile', key: 'field', operator: 'eq' } as Condition
    expect(evaluate(listForEq, { field: 'gold' })).toBe(false)
    expect(evaluate(scalarForIn, { field: 'gold' })).toBe(false)
    expect(evaluate(scalarForNotIn, { field: 'silver' })).toBe(false)
    expect(evaluate(noValue, { field: 'gold' })).toBe(false)
  })
})

describe('evaluateRule: groups', () => {
  const yes: Condition = { kind: 'identity', value: 'anonymous' }
  const no: Condition = { kind: 'identity', value: 'identified' }
  const profile = makeProfile()

  it('is true for an empty and, false for an empty or', () => {
    expect(evaluateRule(group('and', []), profile, ctx)).toBe(true)
    expect(evaluateRule(group('or', []), profile, ctx)).toBe(false)
  })

  it('inverts with not, also for empty groups', () => {
    expect(evaluateRule(group('and', [], true), profile, ctx)).toBe(false)
    expect(evaluateRule(group('or', [], true), profile, ctx)).toBe(true)
    expect(evaluateRule(group('and', [yes], true), profile, ctx)).toBe(false)
    expect(evaluateRule(group('and', [yes], false), profile, ctx)).toBe(true)
    expect(evaluateRule(group('or', [no], true), profile, ctx)).toBe(true)
  })

  it('requires all children for and, any child for or', () => {
    expect(evaluateRule(group('and', [yes, yes]), profile, ctx)).toBe(true)
    expect(evaluateRule(group('and', [yes, no]), profile, ctx)).toBe(false)
    expect(evaluateRule(group('or', [no, yes]), profile, ctx)).toBe(true)
    expect(evaluateRule(group('or', [no, no]), profile, ctx)).toBe(false)
  })

  it('evaluates nested groups to the allowed depth', () => {
    const nested = group('and', [group('or', [no, group('and', [yes, group('or', [yes], true)], true)])])
    expect(evaluateRule(nested, profile, ctx)).toBe(true)
  })

  it('accepts a bare condition as a rule', () => {
    expect(evaluateRule(yes, profile, ctx)).toBe(true)
    expect(evaluateRule(no, profile, ctx)).toBe(false)
  })

  it('refuses a rule nested beyond the limit instead of guessing', () => {
    let rule: Rule = yes
    for (let depth = 0; depth < 5; depth += 1) rule = group('and', [rule])
    expect(() => evaluateRule(rule, profile, ctx)).toThrow(RangeError)
    let deep: Rule = yes
    for (let depth = 0; depth < 50_000; depth += 1) deep = group('or', [deep], true)
    expect(() => evaluateRule(deep, profile, ctx)).toThrow(RangeError)
  })
})

describe('evaluateRule: event conditions at day boundaries in the reporting time zone', () => {
  const selector = { type: 'page_view' } as const
  const custom = { type: 'custom', name: 'signup.done' } as const
  const profile = makeProfile({
    counters: {
      page_view: counter({ '20260311': 2, '20260310': 3, '20260305': 4, '20260209': 5 }, 40),
      'custom:signup.done': counter({ '20260310': 1 }),
    },
  })
  const justBeforeMidnight = { now: at('2026-03-10T14:59:59.999Z'), timezone: TOKYO }
  const atMidnight = { now: at('2026-03-10T15:00:00.000Z'), timezone: TOKYO }

  function count(withinDays: number | undefined, value: number, context: typeof ctx): boolean {
    const condition: Condition =
      withinDays === undefined
        ? { kind: 'event_count', event: selector, operator: 'eq', value }
        : { kind: 'event_count', event: selector, operator: 'eq', value, withinDays }
    return evaluateRule(condition, profile, context)
  }

  it('derives the event key from the selector', () => {
    expect(eventKeyOf(selector)).toBe('page_view')
    expect(eventKeyOf(custom)).toBe('custom:signup.done')
  })

  it('uses the lifetime total without a window', () => {
    expect(count(undefined, 40, atMidnight)).toBe(true)
    expect(count(undefined, 14, atMidnight)).toBe(false)
  })

  it('sums today and the previous days of the window in local days', () => {
    expect(count(1, 3, justBeforeMidnight)).toBe(true)
    expect(count(1, 2, atMidnight)).toBe(true)
    expect(count(2, 3, justBeforeMidnight)).toBe(true)
    expect(count(2, 5, atMidnight)).toBe(true)
    expect(count(6, 7, justBeforeMidnight)).toBe(true)
    expect(count(6, 5, atMidnight)).toBe(true)
    expect(count(6, 9, atMidnight)).toBe(false)
    expect(count(7, 9, atMidnight)).toBe(true)
    const nextDay = { now: at('2026-03-11T15:00:00.000Z'), timezone: TOKYO }
    expect(count(7, 5, nextDay)).toBe(true)
    expect(count(8, 9, nextDay)).toBe(true)
  })

  it('reaches exactly thirty days back', () => {
    expect(count(30, 9, { now: at('2026-03-10T15:00:00.000Z'), timezone: TOKYO })).toBe(true)
    expect(count(30, 14, { now: at('2026-03-10T14:59:59.999Z'), timezone: TOKYO })).toBe(false)
    expect(count(30, 12, { now: at('2026-03-10T14:59:59.999Z'), timezone: TOKYO })).toBe(true)
    expect(count(29, 7, { now: at('2026-03-10T14:59:59.999Z'), timezone: TOKYO })).toBe(true)
  })

  it('reads a different day in another reporting time zone at the same instant', () => {
    const utc = { now: at('2026-03-10T15:00:00.000Z'), timezone: 'UTC' }
    expect(count(1, 3, utc)).toBe(true)
    const newYork = { now: at('2026-03-11T03:59:59.999Z'), timezone: 'America/New_York' }
    expect(count(1, 3, newYork)).toBe(true)
    expect(count(1, 2, { ...newYork, now: at('2026-03-11T04:00:00.000Z') })).toBe(true)
  })

  it('never looks further back than thirty days, whatever the rule asks for', () => {
    const huge = {
      kind: 'event_count',
      event: selector,
      operator: 'eq',
      value: 9,
      withinDays: 1e12,
    } as Condition
    const started = performance.now()
    expect(evaluateRule(huge, profile, atMidnight)).toBe(true)
    expect(performance.now() - started).toBeLessThan(1_000)
    const odd = {
      kind: 'event_count',
      event: selector,
      operator: 'eq',
      value: 0,
      withinDays: -3,
    } as Condition
    expect(evaluateRule(odd, profile, atMidnight)).toBe(true)
  })

  it('refuses a reporting time zone it does not know instead of guessing a day', () => {
    const condition: Condition = {
      kind: 'event_count',
      event: selector,
      operator: 'gte',
      value: 0,
      withinDays: 1,
    }
    expect(() =>
      evaluateRule(condition, profile, { now: atMidnight.now, timezone: 'Mars/Olympus' }),
    ).toThrow()
  })

  it('counts zero for an event without a counter', () => {
    const none: Condition = {
      kind: 'event_count',
      event: { type: 'session_start' },
      operator: 'eq',
      value: 0,
    }
    const some: Condition = {
      kind: 'event_count',
      event: { type: 'session_start' },
      operator: 'gte',
      value: 1,
    }
    expect(evaluateRule(none, profile, ctx)).toBe(true)
    expect(evaluateRule({ ...none, withinDays: 7 }, profile, ctx)).toBe(true)
    expect(evaluateRule(some, profile, ctx)).toBe(false)
  })

  it.each([
    ['eq', 3, true],
    ['eq', 4, false],
    ['neq', 4, true],
    ['neq', 3, false],
    ['gt', 2, true],
    ['gt', 3, false],
    ['gte', 3, true],
    ['gte', 4, false],
    ['lt', 4, true],
    ['lt', 3, false],
    ['lte', 3, true],
    ['lte', 2, false],
  ] as const)('event_count %s %i against a count of three', (operator, value, expected) => {
    const condition: Condition = { kind: 'event_count', event: selector, operator, value, withinDays: 1 }
    expect(evaluateRule(condition, profile, justBeforeMidnight)).toBe(expected)
  })

  it('selects custom events by name', () => {
    const condition: Condition = { kind: 'event_count', event: custom, operator: 'eq', value: 1 }
    const other: Condition = {
      kind: 'event_count',
      event: { type: 'custom', name: 'signup.started' },
      operator: 'eq',
      value: 0,
    }
    expect(evaluateRule(condition, profile, ctx)).toBe(true)
    expect(evaluateRule(other, profile, ctx)).toBe(true)
  })

  it('last_event looks for a non-empty bucket inside the window', () => {
    const within = (value: number, context: typeof ctx): boolean =>
      evaluateRule({ kind: 'last_event', event: custom, operator: 'within_days', value }, profile, context)
    const notWithin = (value: number, context: typeof ctx): boolean =>
      evaluateRule(
        { kind: 'last_event', event: custom, operator: 'not_within_days', value },
        profile,
        context,
      )
    expect(within(1, justBeforeMidnight)).toBe(true)
    expect(within(1, atMidnight)).toBe(false)
    expect(notWithin(1, atMidnight)).toBe(true)
    expect(within(2, atMidnight)).toBe(true)
    expect(notWithin(2, atMidnight)).toBe(false)
    expect(within(30, { now: at('2026-04-08T14:59:59.999Z'), timezone: TOKYO })).toBe(true)
    expect(within(30, { now: at('2026-04-08T15:00:00.000Z'), timezone: TOKYO })).toBe(false)
  })

  it('last_event ignores empty buckets and missing counters', () => {
    const empty = makeProfile({ counters: { page_view: counter({ '20260310': 0 }, 9) } })
    const within: Condition = { kind: 'last_event', event: selector, operator: 'within_days', value: 5 }
    const notWithin: Condition = {
      kind: 'last_event',
      event: selector,
      operator: 'not_within_days',
      value: 5,
    }
    expect(evaluateRule(within, empty, justBeforeMidnight)).toBe(false)
    expect(evaluateRule(notWithin, empty, justBeforeMidnight)).toBe(true)
    expect(evaluateRule(within, makeProfile(), justBeforeMidnight)).toBe(false)
    expect(evaluateRule(notWithin, makeProfile(), justBeforeMidnight)).toBe(true)
  })

  it('crosses month and year ends by calendar days', () => {
    const yearEnd = makeProfile({ counters: { page_view: counter({ '20251231': 1, '20260228': 2 }) } })
    const within = (value: number, now: string): boolean =>
      evaluateRule({ kind: 'last_event', event: selector, operator: 'within_days', value }, yearEnd, {
        now: at(now),
        timezone: TOKYO,
      })
    expect(within(2, '2026-01-01T03:00:00.000Z')).toBe(true)
    expect(within(1, '2026-01-01T03:00:00.000Z')).toBe(false)
    expect(within(2, '2026-03-01T03:00:00.000Z')).toBe(true)
    expect(within(1, '2026-03-01T03:00:00.000Z')).toBe(false)
  })
})

describe('evaluateRule: seen, session, identity and platform conditions', () => {
  const DAY = 86_400_000
  const seenAt = '2026-03-01T12:00:00.000Z'
  const seen = at(seenAt)

  it('first_seen is within n days while less than n times 24 hours have passed', () => {
    const profile = makeProfile({ firstSeenAt: seenAt })
    const within = (value: number, now: number): boolean =>
      evaluateRule({ kind: 'first_seen', operator: 'within_days', value }, profile, { now, timezone: TOKYO })
    const notWithin = (value: number, now: number): boolean =>
      evaluateRule({ kind: 'first_seen', operator: 'not_within_days', value }, profile, {
        now,
        timezone: TOKYO,
      })
    expect(within(1, seen)).toBe(true)
    expect(within(1, seen + DAY - 1)).toBe(true)
    expect(within(1, seen + DAY)).toBe(false)
    expect(notWithin(1, seen + DAY - 1)).toBe(false)
    expect(notWithin(1, seen + DAY)).toBe(true)
    expect(within(3650, seen + 3650 * DAY - 1)).toBe(true)
    expect(within(3650, seen + 3650 * DAY)).toBe(false)
    expect(within(7, seen - 1000)).toBe(true)
  })

  it('last_seen reads previousSeenAt and is false in both forms without it', () => {
    const returning = makeProfile({ previousSeenAt: seenAt, lastSeenAt: '2026-03-20T00:00:00.000Z' })
    const fresh = makeProfile({ lastSeenAt: '2026-03-20T00:00:00.000Z' })
    const rule = (operator: 'within_days' | 'not_within_days', value: number): Condition => ({
      kind: 'last_seen',
      operator,
      value,
    })
    const now = seen + 7 * DAY
    expect(evaluateRule(rule('within_days', 7), returning, { now: now - 1, timezone: TOKYO })).toBe(true)
    expect(evaluateRule(rule('within_days', 7), returning, { now, timezone: TOKYO })).toBe(false)
    expect(evaluateRule(rule('not_within_days', 7), returning, { now: now - 1, timezone: TOKYO })).toBe(false)
    expect(evaluateRule(rule('not_within_days', 7), returning, { now, timezone: TOKYO })).toBe(true)
    expect(evaluateRule(rule('within_days', 7), fresh, { now, timezone: TOKYO })).toBe(false)
    expect(evaluateRule(rule('not_within_days', 7), fresh, { now, timezone: TOKYO })).toBe(false)
  })

  it('last_seen reads lastSeenAt outside a visit, so a person who is back no longer counts as away', () => {
    const lastSeenAt = '2026-03-20T00:00:00.000Z'
    const back = makeProfile({ previousSeenAt: seenAt, lastSeenAt })
    const once = makeProfile({ lastSeenAt })
    const away: Condition = { kind: 'last_seen', operator: 'not_within_days', value: 3 }
    const here: Condition = { kind: 'last_seen', operator: 'within_days', value: 3 }
    const last = Date.parse(lastSeenAt)
    const outside = (now: number) => ({ now, timezone: TOKYO, outsideVisit: true })
    expect(evaluateRule(away, back, { now: last + DAY, timezone: TOKYO })).toBe(true)
    expect(evaluateRule(away, back, outside(last + DAY))).toBe(false)
    expect(evaluateRule(here, back, outside(last + DAY))).toBe(true)
    expect(evaluateRule(away, back, outside(last + 3 * DAY - 1))).toBe(false)
    expect(evaluateRule(away, back, outside(last + 3 * DAY))).toBe(true)
    expect(evaluateRule(away, once, outside(last + 3 * DAY))).toBe(true)
    expect(evaluateRule(here, once, outside(last + DAY))).toBe(true)
    expect(evaluateRule(away, back, { now: last + DAY, timezone: TOKYO, outsideVisit: false })).toBe(true)
  })

  it('is false in both forms when the clock cannot be read', () => {
    const profile = makeProfile({ previousSeenAt: '2026-03-01T12:00:00.000Z' })
    for (const kind of ['first_seen', 'last_seen'] as const) {
      for (const operator of ['within_days', 'not_within_days'] as const) {
        expect(
          evaluateRule({ kind, operator, value: 5 }, profile, { now: Number.NaN, timezone: TOKYO }),
        ).toBe(false)
      }
    }
  })

  it('is false in both forms for a timestamp that cannot be read', () => {
    const broken = makeProfile({ firstSeenAt: 'yesterday', previousSeenAt: '2026-13-01T00:00:00.000Z' })
    for (const kind of ['first_seen', 'last_seen'] as const) {
      expect(evaluateRule({ kind, operator: 'within_days', value: 5 }, broken, ctx)).toBe(false)
      expect(evaluateRule({ kind, operator: 'not_within_days', value: 5 }, broken, ctx)).toBe(false)
    }
  })

  it.each([
    ['eq', 3, true],
    ['neq', 3, false],
    ['gt', 2, true],
    ['gte', 4, false],
    ['lt', 3, false],
    ['lte', 3, true],
  ] as const)('session_count %s %i against three sessions', (operator, value, expected) => {
    const profile = makeProfile({ sessionCount: 3 })
    expect(evaluateRule({ kind: 'session_count', operator, value }, profile, ctx)).toBe(expected)
  })

  it('identity matches the profile kind', () => {
    expect(evaluateRule({ kind: 'identity', value: 'anonymous' }, makeProfile(), ctx)).toBe(true)
    expect(evaluateRule({ kind: 'identity', value: 'identified' }, makeProfile(), ctx)).toBe(false)
    expect(
      evaluateRule({ kind: 'identity', value: 'identified' }, makeProfile({ kind: 'identified' }), ctx),
    ).toBe(true)
  })

  it('platform reads the request platform when there is a request', () => {
    const profile = makeProfile({ platforms: ['ios', 'web'] })
    const rule: Condition = { kind: 'platform', value: ['ios'] }
    expect(evaluateRule(rule, profile, { ...ctx, platform: 'ios' })).toBe(true)
    expect(evaluateRule(rule, profile, { ...ctx, platform: 'web' })).toBe(false)
    expect(evaluateRule({ kind: 'platform', value: [] }, profile, { ...ctx, platform: 'web' })).toBe(false)
  })

  it('platform reads the platforms of the profile without a request', () => {
    const rule: Condition = { kind: 'platform', value: ['ios', 'android'] }
    expect(evaluateRule(rule, makeProfile({ platforms: ['web', 'ios'] }), ctx)).toBe(true)
    expect(evaluateRule(rule, makeProfile({ platforms: ['web'] }), ctx)).toBe(false)
    expect(evaluateRule(rule, makeProfile({ platforms: [] }), ctx)).toBe(false)
  })

  it('is false for a condition kind outside the language', () => {
    const odd = { kind: 'weather', value: 'rain' } as unknown as Condition
    expect(evaluateRule(odd, makeProfile(), ctx)).toBe(false)
  })

  it('does not change the profile', () => {
    const profile = makeProfile({
      properties: { field: 'gold' },
      counters: { page_view: counter({ '20260310': 1 }) },
    })
    const before = JSON.stringify(profile)
    evaluateRule(
      group('or', [
        conditionOf('eq'),
        { kind: 'event_count', event: { type: 'page_view' }, operator: 'gt', value: 0, withinDays: 30 },
      ]),
      profile,
      ctx,
    )
    expect(JSON.stringify(profile)).toBe(before)
  })
})

function conditionOf(operator: ValueOperator): Condition {
  return { kind: 'profile', key: 'field', operator, value: 'gold' }
}
