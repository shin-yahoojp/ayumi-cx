import { describe, expect, it } from 'vitest'
import { globMatch } from '../../src/rules/index.js'

describe('globMatch', () => {
  it.each([
    ['', '', true],
    ['', 'a', false],
    ['abc', 'abc', true],
    ['abc', 'abd', false],
    ['abc', 'ab', false],
    ['abc', 'abcd', false],
    ['ABC', 'abc', false],
    ['*', '', true],
    ['*', 'anything/at/all', true],
    ['**', '', true],
    ['a*', 'a', true],
    ['a*', 'abc', true],
    ['*c', 'abc', true],
    ['*c', 'abcd', false],
    ['a*c', 'ac', true],
    ['a*c', 'abbbc', true],
    ['a*c', 'abbbd', false],
    ['/products/*/reviews', '/products/42/reviews', true],
    ['/products/*/reviews', '/products/a/b/reviews', true],
    ['/products/*/reviews', '/products/reviews', false],
    ['?', '', false],
    ['?', 'a', true],
    ['?', 'ab', false],
    ['a?c', 'abc', true],
    ['a?c', 'ac', false],
    ['??', 'ab', true],
    ['*?', '', false],
    ['*?', 'a', true],
    ['?*?', 'a', false],
    ['?*?', 'ab', true],
    ['a*b*c', 'a-b-b-c', true],
    ['a*b*c', 'a-c-b', false],
    ['*.example.com/*', 'shop.example.com/cart', true],
  ])('pattern %j against %j is %j', (pattern, input, expected) => {
    expect(globMatch(pattern, input)).toBe(expected)
  })

  it('treats every other character as a literal', () => {
    expect(globMatch('a.c', 'abc')).toBe(false)
    expect(globMatch('a.c', 'a.c')).toBe(true)
    expect(globMatch('[a-z]+', 'b')).toBe(false)
    expect(globMatch('[a-z]+', '[a-z]+')).toBe(true)
    expect(globMatch('(a|b)', 'a')).toBe(false)
    expect(globMatch('a\\*', 'a*')).toBe(false)
    expect(globMatch('a\\*', 'a\\anything')).toBe(true)
    expect(globMatch('^$', '')).toBe(false)
  })

  it('counts one UTF-16 code unit for a question mark and compares without normalization', () => {
    expect(globMatch('?', 'é')).toBe(true)
    expect(globMatch('?', '😀')).toBe(false)
    expect(globMatch('??', '😀')).toBe(true)
    expect(globMatch('\u00e9', 'e\u0301')).toBe(false)
    expect(globMatch('??', 'e\u0301')).toBe(true)
    expect(globMatch('日本*', '日本語のページ')).toBe(true)
  })

  it('stays fast for patterns built to defeat backtracking matchers', () => {
    const input = 'a'.repeat(20_000)
    const patterns = [
      `${'a*'.repeat(256)}b`,
      `${'*a'.repeat(256)}b`,
      `${'*'.repeat(512)}b`,
      `${'?*'.repeat(256)}b`,
      `*${'a'.repeat(511)}`,
    ]
    const started = performance.now()
    for (const pattern of patterns.slice(0, 4)) expect(globMatch(pattern, input)).toBe(false)
    expect(globMatch(patterns[4] ?? '', `${input}b`)).toBe(false)
    expect(globMatch(patterns[4] ?? '', input)).toBe(true)
    expect(performance.now() - started).toBeLessThan(5_000)
  })

  it('performs a number of steps bounded by the product of the two lengths', () => {
    const pattern = `${'a*'.repeat(100)}b`
    const short = 'a'.repeat(2_000)
    const long = 'a'.repeat(8_000)
    const time = (input: string): number => {
      const started = performance.now()
      for (let round = 0; round < 3; round += 1) globMatch(pattern, input)
      return performance.now() - started
    }
    time(short)
    const shortTime = time(short)
    const longTime = time(long)
    expect(longTime).toBeLessThan(Math.max(shortTime, 1) * 80)
  })
})
