import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { FORBIDDEN_KEYS } from '../../src/model/limits.js'
import { createSafeMap, isForbiddenKey, safeRecord } from '../../src/model/maps.js'
import { accepts, fromJson, rejects } from './helpers.js'

const numbers = safeRecord(z.number(), { keyPattern: /^[a-z]+$/, maxKeys: 2 })

describe('safeRecord', () => {
  it('builds the result without a prototype', () => {
    const parsed = accepts(numbers, { a: 1, b: 2 })
    expect(Object.getPrototypeOf(parsed)).toBeNull()
    expect({ ...parsed }).toEqual({ a: 1, b: 2 })
    expect('toString' in parsed).toBe(false)
  })

  it('accepts an empty object and an input that has no prototype itself', () => {
    expect(Object.keys(accepts(numbers, {}))).toEqual([])
    const input = createSafeMap<number>()
    input.a = 1
    expect({ ...accepts(numbers, input) }).toEqual({ a: 1 })
  })

  it.each(FORBIDDEN_KEYS)('rejects the key %s', (key) => {
    const open = safeRecord(z.number())
    rejects(open, fromJson(`{"${key}":1}`))
    rejects(open, fromJson(`{"ok":1,"${key}":1}`))
  })

  it('rejects a forbidden key even when its value is null and null means absent', () => {
    const lenient = safeRecord(z.number(), { nullAsAbsent: true })
    rejects(lenient, fromJson('{"__proto__":null}'))
    rejects(lenient, fromJson('{"constructor":null}'))
    rejects(lenient, fromJson('{"prototype":null}'))
  })

  it('never lets a parsed __proto__ key change the prototype of the result', () => {
    const open = safeRecord(z.unknown())
    const result = open.safeParse(fromJson('{"__proto__":{"polluted":true}}'))
    expect(result.success).toBe(false)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('rejects everything that is not a plain object', () => {
    class Custom {
      a = 1
    }
    for (const input of [null, undefined, 1, 'a', true, [], [1], new Map(), new Date(0), new Custom()]) {
      rejects(numbers, input)
    }
  })

  it('rejects an object whose prototype was replaced', () => {
    rejects(numbers, Object.create({ inherited: 1 }))
    rejects(numbers, { __proto__: { a: 1 } })
  })

  it('applies the key pattern and the key limit', () => {
    rejects(numbers, { A: 1 })
    accepts(numbers, { a: 1, b: 2 })
    rejects(numbers, { a: 1, b: 2, c: 3 })
  })

  it('validates every value and reports the key in the path', () => {
    const result = numbers.safeParse({ a: 'text' })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.path).toEqual(['a'])
  })

  it('treats null as absent only when asked to, and does not count it', () => {
    rejects(numbers, { a: null })
    const lenient = safeRecord(z.number(), { keyPattern: /^[a-z]+$/, maxKeys: 2, nullAsAbsent: true })
    const parsed = accepts(lenient, { a: 1, b: null, c: 2, 'not a key': null })
    expect({ ...parsed }).toEqual({ a: 1, c: 2 })
  })

  it('works as an optional field of an object', () => {
    const schema = z.strictObject({ map: numbers.optional() })
    expect(accepts(schema, {})).toEqual({})
    rejects(schema, { map: 1 })
    const required = z.strictObject({ map: numbers })
    rejects(required, {})
  })
})

describe('isForbiddenKey', () => {
  it('knows the three prototype keys and nothing else', () => {
    expect(FORBIDDEN_KEYS.every(isForbiddenKey)).toBe(true)
    expect(isForbiddenKey('toString')).toBe(false)
    expect(isForbiddenKey('__PROTO__')).toBe(false)
  })
})
