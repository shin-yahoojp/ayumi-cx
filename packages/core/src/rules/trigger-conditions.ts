import type { PropertyCondition, Scalar } from '../model/index.js'
import { isForbiddenKey } from '../model/index.js'

function compareNumbers(operator: 'gt' | 'gte' | 'lt' | 'lte', actual: number, expected: number): boolean {
  if (operator === 'gt') return actual > expected
  if (operator === 'gte') return actual >= expected
  if (operator === 'lt') return actual < expected
  return actual <= expected
}

function isScalar(value: unknown): value is Scalar {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

function readProperty(properties: Readonly<Record<string, unknown>>, key: string): Scalar | undefined {
  if (isForbiddenKey(key) || !Object.hasOwn(properties, key)) return undefined
  const value = properties[key]
  return isScalar(value) ? value : undefined
}

function conditionHolds(
  condition: PropertyCondition,
  properties: Readonly<Record<string, unknown>>,
): boolean {
  const actual = readProperty(properties, condition.property)
  const expected: unknown = condition.value
  const operator: string = condition.operator
  switch (operator) {
    case 'exists':
      return actual !== undefined
    case 'not_exists':
      return actual === undefined
    case 'eq':
      return isScalar(expected) && actual === expected
    case 'neq':
      return !isScalar(expected) || actual !== expected
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      return (
        typeof actual === 'number' &&
        typeof expected === 'number' &&
        compareNumbers(operator, actual, expected)
      )
    case 'contains':
      return typeof actual === 'string' && typeof expected === 'string' && actual.includes(expected)
    default:
      return false
  }
}

export function evaluateTriggerConditions(
  conditions: readonly PropertyCondition[],
  properties: Readonly<Record<string, unknown>>,
): boolean {
  return conditions.every((condition) => conditionHolds(condition, properties))
}
