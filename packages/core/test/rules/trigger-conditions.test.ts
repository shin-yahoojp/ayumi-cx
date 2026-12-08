import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { PropertyCondition } from '../../src/model/index.js'
import { evaluateTriggerConditions } from '../../src/rules/index.js'

interface Vector {
  name: string
  input: { conditions: PropertyCondition[]; properties: Record<string, unknown> }
  expected: boolean
}

const vectors = JSON.parse(
  readFileSync(new URL('../../../clients/conformance/trigger-conditions.json', import.meta.url), 'utf8'),
) as Vector[]

const properties = { plan: 'pro', seats: 3, trial: false, note: '' }

function holds(condition: Record<string, unknown>, values: Record<string, unknown> = properties): boolean {
  return evaluateTriggerConditions([condition as unknown as PropertyCondition], values)
}

describe('evaluateTriggerConditions', () => {
  it('has conformance vectors to check', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(40)
  })

  it.each(vectors.map((vector) => [vector.name, vector] as const))('conformance: %s', (_name, vector) => {
    expect(evaluateTriggerConditions(vector.input.conditions, vector.input.properties)).toBe(vector.expected)
  })

  it('is true without conditions and requires every condition', () => {
    expect(evaluateTriggerConditions([], {})).toBe(true)
    const both: PropertyCondition[] = [
      { property: 'plan', operator: 'eq', value: 'pro' },
      { property: 'seats', operator: 'gte', value: 3 },
    ]
    expect(evaluateTriggerConditions(both, properties)).toBe(true)
    expect(evaluateTriggerConditions(both, { ...properties, seats: 2 })).toBe(false)
  })

  it('never coerces between types', () => {
    expect(holds({ property: 'seats', operator: 'eq', value: '3' })).toBe(false)
    expect(holds({ property: 'seats', operator: 'neq', value: '3' })).toBe(true)
    expect(holds({ property: 'trial', operator: 'eq', value: 0 })).toBe(false)
    expect(holds({ property: 'trial', operator: 'lt', value: 1 })).toBe(false)
    expect(holds({ property: 'plan', operator: 'gt', value: 'a' })).toBe(false)
    expect(holds({ property: 'seats', operator: 'contains', value: '3' })).toBe(false)
  })

  it('treats a missing value as false, and as true for neq', () => {
    for (const operator of ['eq', 'gt', 'gte', 'lt', 'lte', 'contains']) {
      expect(holds({ property: 'plan', operator })).toBe(false)
      expect(holds({ property: 'plan', operator, value: null })).toBe(false)
    }
    expect(holds({ property: 'plan', operator: 'neq' })).toBe(true)
    expect(holds({ property: 'plan', operator: 'neq', value: null })).toBe(true)
  })

  it('finds an empty value in every string', () => {
    expect(holds({ property: 'note', operator: 'contains', value: '' })).toBe(true)
    expect(holds({ property: 'plan', operator: 'contains', value: '' })).toBe(true)
    expect(holds({ property: 'plan', operator: 'contains', value: 'PRO' })).toBe(false)
  })

  it('is false for an operator it does not know', () => {
    expect(holds({ property: 'plan', operator: 'matches', value: 'pro' })).toBe(false)
    expect(holds({ property: 'plan', operator: 'constructor', value: 'pro' })).toBe(false)
  })

  it('reads own properties only and never the prototype chain', () => {
    expect(holds({ property: 'toString', operator: 'exists' }, {})).toBe(false)
    expect(holds({ property: 'constructor', operator: 'exists' }, {})).toBe(false)
    expect(holds({ property: '__proto__', operator: 'exists' }, {})).toBe(false)
    expect(holds({ property: '__proto__', operator: 'not_exists' }, {})).toBe(true)
    const hostile = JSON.parse('{"__proto__":"x","constructor":"y","prototype":"z"}') as Record<
      string,
      unknown
    >
    expect(holds({ property: '__proto__', operator: 'exists' }, hostile)).toBe(false)
    expect(holds({ property: 'constructor', operator: 'eq', value: 'y' }, hostile)).toBe(false)
    expect(holds({ property: 'prototype', operator: 'exists' }, hostile)).toBe(false)
  })

  it('treats a value that is not a scalar as absent', () => {
    const odd = { empty: null, list: [1], nested: { a: 1 } }
    for (const property of Object.keys(odd)) {
      expect(holds({ property, operator: 'exists' }, odd)).toBe(false)
      expect(holds({ property, operator: 'not_exists' }, odd)).toBe(true)
    }
  })
})
