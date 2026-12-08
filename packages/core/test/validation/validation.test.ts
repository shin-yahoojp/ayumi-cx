import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  isPropertyKey,
  truncateTitle,
  validateEventName,
  validateProperties,
  validateScreenName,
  validateUserId,
} from '../../src/validation/index.js'
import { isForbiddenKey } from '../../src/model/maps.js'

interface ValidationCase {
  name: string
  scope: 'all' | 'apps'
  input: { kind: 'eventName' | 'properties' | 'profile' | 'userId' | 'screenName' | 'title'; value: unknown }
  expected: { valid: boolean; value?: unknown }
}

const cases = JSON.parse(
  readFileSync(new URL('../../../clients/conformance/validation.json', import.meta.url), 'utf8'),
) as ValidationCase[]

function run(input: ValidationCase['input']): unknown {
  switch (input.kind) {
    case 'eventName':
      return validateEventName(input.value)
    case 'properties':
      return validateProperties(input.value, 'event')
    case 'profile':
      return validateProperties(input.value, 'profile')
    case 'userId':
      return validateUserId(input.value)
    case 'screenName':
      return validateScreenName(input.value)
    case 'title':
      return { valid: true, value: truncateTitle(input.value as string) }
  }
}

describe('conformance vectors (validation.json)', () => {
  it('covers both scopes and every kind', () => {
    expect(new Set(cases.map((entry) => entry.scope))).toEqual(new Set(['all', 'apps']))
    expect(new Set(cases.map((entry) => entry.input.kind))).toEqual(
      new Set(['eventName', 'properties', 'profile', 'userId', 'screenName', 'title']),
    )
  })

  it.each(cases)('[$scope] $name', ({ input, expected }) => {
    expect(run(input)).toEqual(expected)
  })
})

describe('validateEventName', () => {
  it.each(['ayumi', 'Ayumi_custom', 'AYUMI.x', 'aYuMi-1'])('reserves the prefix in %j', (name) => {
    expect(validateEventName(name)).toEqual({ valid: false })
  })

  it.each(['ayum', 'a.yumi', 'my_ayumi', 'x'.repeat(64)])('accepts %j', (name) => {
    expect(validateEventName(name)).toEqual({ valid: true })
  })

  it.each([
    '',
    '1abc',
    '_abc',
    'a b',
    'a\n',
    'é',
    'ａ',
    'x'.repeat(65),
    'x'.repeat(1_000_000),
    42,
    null,
    undefined,
    ['signup'],
    { name: 'signup' },
  ])('rejects %j', (name) => {
    expect(validateEventName(name)).toEqual({ valid: false })
  })
})

describe('validateProperties', () => {
  it('returns a map without a prototype', () => {
    const result = validateProperties({ plan: 'pro', seats: 3, trial: false }, 'event')
    expect(result).toEqual({ valid: true, value: { plan: 'pro', seats: 3, trial: false } })
    if (!result.valid) throw new Error('expected a valid result')
    expect(Object.getPrototypeOf(result.value)).toBeNull()
    expect('toString' in result.value).toBe(false)
  })

  it('does not alias the input', () => {
    const input = { plan: 'pro' }
    const result = validateProperties(input, 'event')
    if (!result.valid) throw new Error('expected a valid result')
    expect(result.value).not.toBe(input)
  })

  it.each(['__proto__', 'prototype', 'constructor'])('rejects the key %s', (key) => {
    const input = JSON.parse(`{"${key}":"x"}`) as unknown
    expect(validateProperties(input, 'event')).toEqual({ valid: false })
    expect(validateProperties(input, 'profile')).toEqual({ valid: false })
    expect(Object.prototype).not.toHaveProperty('x')
  })

  it('treats null as absent before it looks at the key', () => {
    const input = JSON.parse('{"__proto__":null,"bad key":null,"plan":"pro"}') as unknown
    expect(validateProperties(input, 'event')).toEqual({ valid: true, value: { plan: 'pro' } })
  })

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['an unsafe integer', 9_007_199_254_740_992],
    ['a negative unsafe integer', -9_007_199_254_740_992],
    ['a huge integer', 1e300],
    ['a nested object', { a: 1 }],
    ['an array', [1]],
    ['undefined', undefined],
    ['a bigint', 1n],
    ['a symbol', Symbol('s')],
    ['a function', () => 1],
    ['a Date', new Date(0)],
  ])('rejects a property whose value is %s', (_name, item) => {
    expect(validateProperties({ key: item }, 'event')).toEqual({ valid: false })
  })

  it('accepts the largest safe integers and any finite fraction', () => {
    const input = {
      max: 9_007_199_254_740_991,
      min: -9_007_199_254_740_991,
      small: 5e-324,
      fraction: -1234.5678,
    }
    expect(validateProperties(input, 'profile')).toEqual({ valid: true, value: input })
  })

  it('applies the limits of the kind', () => {
    const many = (count: number): Record<string, number> =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [`k${index}`, index]))
    expect(validateProperties(many(32), 'event').valid).toBe(true)
    expect(validateProperties(many(33), 'event').valid).toBe(false)
    expect(validateProperties(many(50), 'profile').valid).toBe(true)
    expect(validateProperties(many(51), 'profile').valid).toBe(false)
    expect(validateProperties({ text: 'x'.repeat(1024) }, 'event').valid).toBe(true)
    expect(validateProperties({ text: 'x'.repeat(1025) }, 'event').valid).toBe(false)
    expect(validateProperties({ text: 'x'.repeat(256) }, 'profile').valid).toBe(true)
    expect(validateProperties({ text: 'x'.repeat(257) }, 'profile').valid).toBe(false)
  })

  it('does not count absent values', () => {
    const input: Record<string, number | null> = {}
    for (let index = 0; index < 32; index += 1) input[`k${index}`] = index
    for (let index = 0; index < 100; index += 1) input[`n${index}`] = null
    expect(validateProperties(input, 'event').valid).toBe(true)
  })

  it.each([
    null,
    undefined,
    'text',
    7,
    true,
    [],
    [['a', 1]],
    new Map(),
    new Date(0),
    Object.create({ a: 1 }),
  ])('rejects the input %j', (input) => {
    expect(validateProperties(input, 'event')).toEqual({ valid: false })
  })

  it('accepts an input without a prototype', () => {
    const input = Object.assign(Object.create(null) as Record<string, unknown>, { plan: 'pro' })
    expect(validateProperties(input, 'event')).toEqual({ valid: true, value: { plan: 'pro' } })
  })

  it('ignores inherited and non-enumerable properties', () => {
    const input = { plan: 'pro' }
    Object.defineProperty(input, 'hidden', { value: { nested: true }, enumerable: false })
    expect(validateProperties(input, 'event')).toEqual({ valid: true, value: { plan: 'pro' } })
  })
})

describe('property keys', () => {
  it('accepts the documented pattern only', () => {
    for (const key of ['a', '_', '_a1', 'A_b_9', 'x'.repeat(64)]) expect(isPropertyKey(key)).toBe(true)
    for (const key of [
      '',
      '1a',
      'a-b',
      'a.b',
      'a b',
      'é',
      'x'.repeat(65),
      'constructor',
      'prototype',
      '__proto__',
    ]) {
      expect(isPropertyKey(key)).toBe(false)
    }
  })

  it('names the forbidden keys', () => {
    expect(['__proto__', 'prototype', 'constructor'].every(isForbiddenKey)).toBe(true)
    expect(isForbiddenKey('toString')).toBe(false)
  })
})

describe('validateUserId', () => {
  it('trims and returns the trimmed value', () => {
    expect(validateUserId('  user-123\t\n')).toEqual({ valid: true, value: 'user-123' })
    expect(validateUserId(' ﻿user 123 ')).toEqual({ valid: true, value: 'user 123' })
  })

  it('measures the length after trimming', () => {
    expect(validateUserId(` ${'u'.repeat(256)} `)).toEqual({ valid: true, value: 'u'.repeat(256) })
    expect(validateUserId('u'.repeat(257))).toEqual({ valid: false })
  })

  it.each(['', '   ', 'a\nb', 'a\u0000b', 'a\u007fb', 'a\u0085b', 42, null, undefined, {}, ['u']])(
    'rejects %j',
    (userId) => {
      expect(validateUserId(userId)).toEqual({ valid: false })
    },
  )
})

describe('validateScreenName and truncateTitle', () => {
  it('truncates without splitting a surrogate pair', () => {
    expect(validateScreenName('s'.repeat(200))).toEqual({ valid: true, value: 's'.repeat(128) })
    expect(validateScreenName(`${'s'.repeat(127)}😀`)).toEqual({ valid: true, value: 's'.repeat(127) })
    expect(truncateTitle(`${'t'.repeat(255)}😀`)).toBe('t'.repeat(255))
    expect(truncateTitle('t'.repeat(300))).toBe('t'.repeat(256))
    expect(truncateTitle('')).toBe('')
  })

  it.each(['', 'Home\nScreen', 'a\u009f', 7, null, undefined])('rejects the screen name %j', (name) => {
    expect(validateScreenName(name)).toEqual({ valid: false })
  })

  it('keeps surrounding white space of a screen name', () => {
    expect(validateScreenName(' Home ')).toEqual({ valid: true, value: ' Home ' })
  })
})
