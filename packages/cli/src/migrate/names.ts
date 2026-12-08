import { isPropertyKey, validateEventName } from '@ayumi-cx/core'

const MAX_NAME_UNITS = 64
const FORBIDDEN_KEYS = ['__proto__', 'prototype', 'constructor']
const RESERVED_PREFIX = 'ayumi'

const RESERVED_IDENTIFIERS = new Set([
  'abstract',
  'actor',
  'any',
  'arguments',
  'as',
  'assert',
  'associatedtype',
  'async',
  'await',
  'base',
  'boolean',
  'break',
  'byte',
  'case',
  'catch',
  'char',
  'class',
  'companion',
  'const',
  'constructor',
  'continue',
  'covariant',
  'data',
  'default',
  'defer',
  'deinit',
  'delete',
  'do',
  'double',
  'dynamic',
  'else',
  'enum',
  'eval',
  'export',
  'extends',
  'extension',
  'external',
  'factory',
  'fallthrough',
  'false',
  'file',
  'fileprivate',
  'final',
  'finally',
  'float',
  'for',
  'fun',
  'func',
  'function',
  'get',
  'goto',
  'guard',
  'hide',
  'if',
  'implements',
  'import',
  'in',
  'indirect',
  'infix',
  'init',
  'inline',
  'inner',
  'inout',
  'instanceof',
  'int',
  'interface',
  'internal',
  'is',
  'late',
  'lateinit',
  'let',
  'library',
  'long',
  'mixin',
  'module',
  'mutating',
  'native',
  'new',
  'nil',
  'null',
  'object',
  'of',
  'on',
  'open',
  'operator',
  'optional',
  'out',
  'override',
  'package',
  'part',
  'private',
  'properties',
  'protected',
  'protocol',
  'public',
  'record',
  'repeat',
  'required',
  'rethrows',
  'return',
  'sealed',
  'self',
  'set',
  'short',
  'show',
  'some',
  'static',
  'struct',
  'subscript',
  'super',
  'suspend',
  'switch',
  'synchronized',
  'tailrec',
  'this',
  'throw',
  'throws',
  'transient',
  'true',
  'try',
  'typealias',
  'typeof',
  'val',
  'var',
  'vararg',
  'void',
  'volatile',
  'when',
  'where',
  'while',
  'with',
  'yield',
  'name',
  'event',
  'string',
  'number',
  'bool',
  'type',
  'undefined',
  'setUser',
  'setProfile',
  'page',
  'screen',
  'defineEvent',
  'hashCode',
  'equals',
  'toString',
  'copy',
  'Type',
  'Self',
  'Any',
  'Object',
  'String',
  'Int',
  'Double',
  'Bool',
  'Boolean',
  'Long',
  'Map',
  'List',
  'Ayumi',
  'AyumiEvent',
  'AyumiEvents',
  'AyumiValue',
])

function asciiWords(text: string): string[] {
  const words: string[] = []
  let current = ''
  let previousLower = false
  for (const character of text) {
    const upper = character >= 'A' && character <= 'Z'
    const lower = (character >= 'a' && character <= 'z') || (character >= '0' && character <= '9')
    if (!upper && !lower) {
      if (current !== '') words.push(current)
      current = ''
      previousLower = false
      continue
    }
    if (upper && previousLower && current !== '') {
      words.push(current)
      current = ''
    }
    current += character
    previousLower = lower
  }
  if (current !== '') words.push(current)
  return words
}

function replaceInvalid(text: string, valid: RegExp): string {
  let result = ''
  for (const character of text) result += valid.test(character) ? character : '_'
  return result
}

export function normalizeEventName(legacy: string): string {
  if (validateEventName(legacy).valid) return legacy
  let name = replaceInvalid(legacy.trim(), /^[A-Za-z0-9_.:-]$/).replace(/_+/g, '_')
  if (!/^[A-Za-z]/.test(name)) name = `event_${name}`
  if (name.slice(0, RESERVED_PREFIX.length).toLowerCase() === RESERVED_PREFIX) name = `event_${name}`
  name = name.slice(0, MAX_NAME_UNITS).replace(/_+$/, '')
  return validateEventName(name).valid ? name : 'event'
}

export function normalizePropertyKey(legacy: string): string {
  if (isPropertyKey(legacy)) return legacy
  let key = replaceInvalid(legacy.trim(), /^[A-Za-z0-9_]$/).replace(/_+/g, '_')
  if (FORBIDDEN_KEYS.includes(key) || key === '' || key === '_') key = `property${key}`
  if (/^[0-9]/.test(key)) key = `p_${key}`
  key = key.slice(0, MAX_NAME_UNITS)
  return isPropertyKey(key) ? key : 'property'
}

export function withSuffix(base: string, attempt: number, maxUnits: number): string {
  if (attempt <= 1) return base
  const suffix = `_${attempt}`
  return `${base.slice(0, maxUnits - suffix.length)}${suffix}`
}

export function uniqueName(base: string, taken: Set<string>, maxUnits: number, fold = false): string {
  for (let attempt = 1; ; attempt += 1) {
    const candidate = withSuffix(base, attempt, maxUnits)
    const key = fold ? candidate.toLowerCase() : candidate
    if (taken.has(key)) continue
    taken.add(key)
    return candidate
  }
}

export function lowerCamel(text: string, fallback: string): string {
  const words = asciiWords(text)
  if (words.length === 0) return fallback
  const [first = '', ...rest] = words
  let name =
    first.toLowerCase() +
    rest.map((word) => `${word.slice(0, 1).toUpperCase()}${word.slice(1).toLowerCase()}`).join('')
  if (/^[0-9]/.test(name)) name = `${fallback}${name}`
  if (RESERVED_IDENTIFIERS.has(name)) name = `${name}Value`
  return name.slice(0, MAX_NAME_UNITS)
}

export function upperCamel(text: string): string {
  const lower = lowerCamel(text, 'event')
  return `${lower[0]?.toUpperCase() ?? 'E'}${lower.slice(1)}`
}

export function uniqueIdentifier(base: string, taken: Set<string>): string {
  for (let attempt = 1; ; attempt += 1) {
    const candidate = attempt === 1 ? base : `${base}${attempt}`
    if (taken.has(candidate) || RESERVED_IDENTIFIERS.has(candidate)) continue
    taken.add(candidate)
    return candidate
  }
}
