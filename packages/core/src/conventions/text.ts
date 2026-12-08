import { ConventionError } from './errors.js'

export function isControlUnit(unit: number): boolean {
  return unit <= 0x1f || (unit >= 0x7f && unit <= 0x9f)
}

export function isDigit(unit: number): boolean {
  return unit >= 0x30 && unit <= 0x39
}

export function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    if (isControlUnit(text.charCodeAt(index))) return true
  }
  return false
}

export function truncateUnits(text: string, max: number): string {
  if (!Number.isInteger(max) || max < 0) {
    throw new ConventionError('invalid_argument', 'max must be a non-negative integer')
  }
  if (text.length <= max) return text
  if (max === 0) return ''
  const last = text.charCodeAt(max - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? max - 1 : max
  return text.slice(0, end)
}

export function isWellFormed(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index)
    if (unit < 0xd800 || unit > 0xdfff) continue
    if (unit > 0xdbff) return false
    const next = text.charCodeAt(index + 1)
    if (!(next >= 0xdc00 && next <= 0xdfff)) return false
    index += 1
  }
  return true
}

function unitAt(value: string | Uint8Array, index: number): number {
  if (index >= value.length) return 0
  return typeof value === 'string' ? value.charCodeAt(index) : (value[index] ?? 0)
}

export function constantTimeEqual(a: string, b: string): boolean
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean
export function constantTimeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
  if (typeof a !== typeof b) return false
  const length = Math.max(a.length, b.length)
  let difference = a.length ^ b.length
  for (let index = 0; index < length; index += 1) {
    difference |= unitAt(a, index) ^ unitAt(b, index)
  }
  return difference === 0
}
