import { ConventionError } from './errors.js'
import { isWellFormed } from './text.js'

const MAX_DEPTH = 64

function fail(message: string): never {
  throw new ConventionError('not_canonicalizable', message)
}

function serializeString(text: string): string {
  if (!isWellFormed(text)) fail('a string contains a lone surrogate')
  return JSON.stringify(text)
}

function serializeNumber(value: number): string {
  if (!Number.isFinite(value)) fail('a number is not finite')
  return Object.is(value, -0) ? '0' : String(value)
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

function serializeArray(items: readonly unknown[], depth: number): string {
  const parts: string[] = []
  for (let index = 0; index < items.length; index += 1) {
    parts.push(serialize(items[index], depth + 1))
  }
  return `[${parts.join(',')}]`
}

function serializeObject(value: Record<string, unknown>, depth: number): string {
  const parts: string[] = []
  for (const key of Object.keys(value).sort()) {
    const item = value[key]
    if (item === undefined) continue
    parts.push(`${serializeString(key)}:${serialize(item, depth + 1)}`)
  }
  return `{${parts.join(',')}}`
}

function serialize(value: unknown, depth: number): string {
  if (depth > MAX_DEPTH) fail('the value is nested too deeply or is cyclic')
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return serializeNumber(value)
  if (typeof value === 'string') return serializeString(value)
  if (typeof value !== 'object') return fail(`a value of type ${typeof value} has no JSON form`)
  if (Array.isArray(value)) return serializeArray(value, depth)
  if (!isPlainRecord(value)) return fail('only plain objects and arrays are supported')
  return serializeObject(value, depth)
}

export function canonicalJson(value: unknown): string {
  return serialize(value, 0)
}
