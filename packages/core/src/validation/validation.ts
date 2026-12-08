import { isPlainRecord, truncateUnits } from '../conventions/index.js'
import { hasControlCharacter } from '../conventions/text.js'
import {
  CUSTOM_EVENT_NAME_PATTERN,
  MAX_EVENT_PROPERTIES,
  MAX_EVENT_PROPERTY_UNITS,
  MAX_PROFILE_PROPERTIES,
  MAX_PROFILE_PROPERTY_UNITS,
  MAX_SAFE_INTEGER_MAGNITUDE,
  MAX_SCREEN_NAME_UNITS,
  MAX_TITLE_UNITS,
  MAX_USER_ID_UNITS,
  PROPERTY_KEY_PATTERN,
  RESERVED_EVENT_NAME_PREFIX,
} from '../model/limits.js'
import { isForbiddenKey } from '../model/maps.js'
import type { Scalar } from '../model/primitives.js'

export type PropertyKind = 'event' | 'profile'
export type NameValidation = { valid: true } | { valid: false }
export type ValueValidation<T> = { valid: true; value: T } | { valid: false }

const INVALID = { valid: false } as const
const MAX_KEY_UNITS = 64

interface PropertyLimits {
  readonly count: number
  readonly units: number
}

const PROPERTY_LIMITS: Readonly<Record<PropertyKind, PropertyLimits>> = {
  event: { count: MAX_EVENT_PROPERTIES, units: MAX_EVENT_PROPERTY_UNITS },
  profile: { count: MAX_PROFILE_PROPERTIES, units: MAX_PROFILE_PROPERTY_UNITS },
}

export function isPropertyKey(key: string): boolean {
  return key.length <= MAX_KEY_UNITS && PROPERTY_KEY_PATTERN.test(key) && !isForbiddenKey(key)
}

export function validateEventName(name: unknown): NameValidation {
  if (typeof name !== 'string' || name.length > MAX_KEY_UNITS) return INVALID
  if (!CUSTOM_EVENT_NAME_PATTERN.test(name)) return INVALID
  const prefix = name.slice(0, RESERVED_EVENT_NAME_PREFIX.length).toLowerCase()
  return prefix === RESERVED_EVENT_NAME_PREFIX ? INVALID : { valid: true }
}

function isScalar(item: unknown, maxUnits: number): item is Scalar {
  if (typeof item === 'string') return item.length <= maxUnits
  if (typeof item === 'boolean') return true
  if (typeof item !== 'number' || !Number.isFinite(item)) return false
  return !Number.isInteger(item) || Math.abs(item) <= MAX_SAFE_INTEGER_MAGNITUDE
}

export function validateProperties(
  input: unknown,
  kind: PropertyKind,
): ValueValidation<Record<string, Scalar>> {
  if (!isPlainRecord(input)) return INVALID
  const limits = PROPERTY_LIMITS[kind]
  const value = Object.create(null) as Record<string, Scalar>
  let count = 0
  for (const key of Object.keys(input)) {
    const item = input[key]
    if (item === null) continue
    if (!isPropertyKey(key) || !isScalar(item, limits.units)) return INVALID
    count += 1
    if (count > limits.count) return INVALID
    value[key] = item
  }
  return { valid: true, value }
}

export function validateUserId(userId: unknown): ValueValidation<string> {
  if (typeof userId !== 'string') return INVALID
  const value = userId.trim()
  if (value.length < 1 || value.length > MAX_USER_ID_UNITS || hasControlCharacter(value)) return INVALID
  return { valid: true, value }
}

export function validateScreenName(name: unknown): ValueValidation<string> {
  if (typeof name !== 'string' || name.length < 1 || hasControlCharacter(name)) return INVALID
  return { valid: true, value: truncateUnits(name, MAX_SCREEN_NAME_UNITS) }
}

export function truncateTitle(title: string): string {
  return truncateUnits(title, MAX_TITLE_UNITS)
}
