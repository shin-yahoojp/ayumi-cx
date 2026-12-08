import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CARD_MARKER,
  DEFAULT_QUERY_ALLOWLIST,
  EMAIL_MARKER,
  cleanPath,
  cleanReferrer,
  cleanUrl,
  matchesPathPattern,
  redactPath,
  redactUrl,
} from '../../src/privacy/index.js'

interface UrlCase {
  name: string
  input: { kind: 'page' | 'referrer'; url: string }
  expected: string | null
}

const cases = JSON.parse(
  readFileSync(new URL('../../../clients/conformance/url-hygiene.json', import.meta.url), 'utf8'),
) as UrlCase[]

describe('conformance vectors (url-hygiene.json)', () => {
  it('covers pages and referrers', () => {
    expect(new Set(cases.map((entry) => entry.input.kind))).toEqual(new Set(['page', 'referrer']))
    expect(cases.length).toBeGreaterThan(20)
  })

  it.each(cases)('[$input.kind] $name', ({ input, expected }) => {
    const actual = input.kind === 'page' ? cleanUrl(input.url) : cleanReferrer(input.url)
    expect(actual).toBe(expected)
  })
})

describe('cleanUrl', () => {
  it('uses the five utm parameters by default', () => {
    expect(DEFAULT_QUERY_ALLOWLIST).toEqual([
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'utm_term',
      'utm_content',
    ])
    expect(cleanUrl('https://shop.example.com/a?utm_source=news&token=abc&utm_term=x#frag')).toBe(
      'https://shop.example.com/a?utm_source=news&utm_term=x',
    )
  })

  it('applies a custom allow-list case-sensitively and keeps the raw pair', () => {
    const options = { queryAllowlist: ['q', 'Page'] }
    expect(cleanUrl('https://shop.example.com/s?q=red%20shoes&page=2&Page=3&utm_source=x', options)).toBe(
      'https://shop.example.com/s?q=red%20shoes&Page=3',
    )
    expect(cleanUrl('https://shop.example.com/s?%71=1&Q=2', options)).toBe('https://shop.example.com/s?%71=1')
    expect(cleanUrl('https://shop.example.com/s?q=1', { queryAllowlist: [] })).toBe(
      'https://shop.example.com/s',
    )
  })

  it('never matches a name through the prototype of the allow-list', () => {
    expect(cleanUrl('https://shop.example.com/s?length=1&constructor=2&__proto__=3')).toBe(
      'https://shop.example.com/s',
    )
  })

  it('removes credentials and the fragment', () => {
    expect(cleanUrl('https://mika:secret@shop.example.com/a#top')).toBe('https://shop.example.com/a')
  })

  it.each([
    'ftp://files.example.com/a',
    'file:///etc/hosts',
    'data:text/plain,hello',
    'about:blank',
    'blob:https://shop.example.com/1',
    '/relative/path',
    'shop.example.com/a',
    '',
    'https://',
    'https://exa mple.com/',
  ])('returns null for %j', (input) => {
    expect(cleanUrl(input)).toBeNull()
    expect(cleanReferrer(input)).toBeNull()
  })

  it.each([undefined, null, 7, {}, ['https://shop.example.com/']])(
    'returns null for the non-text input %j',
    (input) => {
      expect(cleanUrl(input as string)).toBeNull()
      expect(cleanReferrer(input as string)).toBeNull()
    },
  )

  it('replaces path segments that look like secrets or identifiers', () => {
    const lower = 'a'.repeat(31)
    expect(cleanPath('/orders/0123456789abcdef0123456789ABCDEF/items')).toBe('/orders/~/items')
    expect(cleanPath(`/orders/${lower}0`)).toBe('/orders/~')
    expect(cleanPath(`/orders/${lower}`)).toBe(`/orders/${lower}`)
    expect(cleanPath('/u/3F0E2A52-7c1b-4d0e-9a57-0d7b1c2e4f60')).toBe('/u/~')
    expect(cleanPath('/u/3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f6')).toBe('/u/3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f6')
    expect(cleanPath('/t/Abcdefghijklmnopqrstuv_1')).toBe('/t/~')
    expect(cleanPath('/t/abcdefghijklmnopqrstuv_1')).toBe('/t/abcdefghijklmnopqrstuv_1')
    expect(cleanPath('/t/Abcdefghijklmnopqrstuv_x')).toBe('/t/Abcdefghijklmnopqrstuv_x')
    expect(cleanPath('/t/Abcdefghijklmnopqrstu_1')).toBe('/t/Abcdefghijklmnopqrstu_1')
    expect(cleanPath('/t/Abcdefghijklmnopqrstuv.1x')).toBe('/t/Abcdefghijklmnopqrstuv.1x')
    expect(cleanPath('/')).toBe('/')
    expect(cleanPath('')).toBe('')
  })

  it('drops the query, then the whole URL, when the result is too long', () => {
    const base = `https://shop.example.com/${'p'.repeat(2000)}`
    expect(cleanUrl(`${base}?utm_source=${'s'.repeat(100)}`)).toBe(base)
    expect(cleanUrl(`https://shop.example.com/${'p'.repeat(2100)}?utm_source=x`)).toBeNull()
    expect(cleanReferrer(`https://shop.example.com/${'p'.repeat(2100)}`)).toBeNull()
  })

  it('handles a very long hostile input quickly', () => {
    const started = performance.now()
    cleanUrl(`https://shop.example.com/${'%'.repeat(200_000)}?${'a=b&'.repeat(100_000)}`)
    cleanUrl(`https://shop.example.com/${'a/'.repeat(200_000)}`)
    cleanPath(`/${'Aa1-'.repeat(100_000)}`)
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe('cleanReferrer', () => {
  it('keeps origin and path only', () => {
    expect(
      cleanReferrer('https://mika:pw@search.example.org/results/0123456789abcdef0123456789abcdef?q=shoes#x'),
    ).toBe('https://search.example.org/results/~')
    expect(cleanReferrer('http://search.example.org:8080')).toBe('http://search.example.org:8080/')
  })
})

describe('redactUrl', () => {
  it('replaces a path segment that contains an e-mail address or a card number', () => {
    expect(redactUrl('https://shop.example.com/u/mika%40example.com/orders')).toBe(
      `https://shop.example.com/u/${EMAIL_MARKER}/orders`,
    )
    expect(redactUrl('https://shop.example.com/u/mika@example.com')).toBe(
      `https://shop.example.com/u/${EMAIL_MARKER}`,
    )
    expect(redactUrl('https://shop.example.com/pay/0000-0000-0000-0000/done')).toBe(
      `https://shop.example.com/pay/${CARD_MARKER}/done`,
    )
    expect(redactUrl('https://shop.example.com/pay/0000%200000%200000%200000')).toBe(
      `https://shop.example.com/pay/${CARD_MARKER}`,
    )
  })

  it('replaces a query value as a whole and keeps its name', () => {
    expect(redactUrl('https://shop.example.com/a?utm_source=news&utm_term=to%3Amika%40example.com')).toBe(
      `https://shop.example.com/a?utm_source=news&utm_term=${EMAIL_MARKER}`,
    )
    expect(redactUrl('https://shop.example.com/a?utm_term=0000+0000+0000+0000')).toBe(
      `https://shop.example.com/a?utm_term=${CARD_MARKER}`,
    )
  })

  it('leaves clean URLs unchanged', () => {
    for (const url of [
      'https://shop.example.com/',
      'https://shop.example.com/products/shoes?utm_source=news',
      'https://shop.example.com/a%2Fb/%E6%AD%A9?utm_term=%E6%AD%A9',
      'https://shop.example.com/a?flag',
    ]) {
      expect(redactUrl(url)).toBe(url)
    }
  })

  it('scans the raw text when a part cannot be percent-decoded', () => {
    expect(redactUrl('https://shop.example.com/%E0%A4%A/mika@example.com%ZZ')).toBe(
      `https://shop.example.com/%E0%A4%A/${EMAIL_MARKER}`,
    )
  })

  it('returns null for anything that is not an http or https URL', () => {
    expect(redactUrl('mailto:mika@example.com')).toBeNull()
    expect(redactUrl('not a url')).toBeNull()
  })

  it('drops the query, then the URL, when markers make it too long', () => {
    const many = 'https://shop.example.com' + '/a@b.cd'.repeat(280)
    expect(many.length).toBeLessThanOrEqual(2048)
    expect(redactUrl(many)).toBeNull()
    const base = `https://shop.example.com/${'p'.repeat(2000)}`
    expect(redactUrl(`${base}?utm_term=a@b.cd`)).toBe(base)
  })
})

describe('redactPath', () => {
  it('stores the first matching pattern instead of the path', () => {
    const patterns = ['/account/*', '/orders/*/items/?', '/exact']
    expect(redactPath('/account/settings/profile', patterns)).toBe('/account/*')
    expect(redactPath('/orders/123/items/4', patterns)).toBe('/orders/*/items/?')
    expect(redactPath('/orders/123/items/45', patterns)).toBe('/orders/123/items/45')
    expect(redactPath('/exact', patterns)).toBe('/exact')
    expect(redactPath('/exact/', patterns)).toBe('/exact/')
    expect(redactPath('/products', patterns)).toBe('/products')
    expect(redactPath('/products', [])).toBe('/products')
    expect(redactPath('/account/x', ['*', '/account/*'])).toBe('*')
  })

  it.each([
    ['', '', true],
    ['', 'a', false],
    ['*', '', true],
    ['*', 'anything/at/all', true],
    ['**', 'x', true],
    ['?', '', false],
    ['?', 'x', true],
    ['?', 'xy', false],
    ['a*', 'a', true],
    ['a*', 'abc', true],
    ['*c', 'abc', true],
    ['*c', 'abcd', false],
    ['a*c', 'abbbc', true],
    ['a*c', 'ac', true],
    ['a*c', 'abcb', false],
    ['a?c', 'abc', true],
    ['a?c', 'ac', false],
    ['*a*b*c*', 'xxaxxbxxcxx', true],
    ['*a*b*c*', 'xxaxxcxxbxx', false],
    ['/A', '/a', false],
    ['a.c', 'abc', false],
    ['a[bc]', 'ab', false],
    ['a[bc]', 'a[bc]', true],
    ['a+', 'aa', false],
    ['(a|b)', 'a', false],
    ['a\\*', 'a\\xyz', true],
    ['*?', '', false],
    ['*?', 'x', true],
    ['?*?', 'x', false],
    ['?*?', 'xy', true],
  ])('pattern %j against %j is %s', (pattern, input, expected) => {
    expect(matchesPathPattern(pattern, input)).toBe(expected)
  })

  it('stays fast on patterns built to defeat backtracking', () => {
    const started = performance.now()
    expect(matchesPathPattern(`${'a*'.repeat(200)}b`, 'a'.repeat(5000))).toBe(false)
    expect(matchesPathPattern(`${'*a'.repeat(200)}*b`, 'a'.repeat(5000))).toBe(false)
    expect(matchesPathPattern('*'.repeat(5000), 'a'.repeat(5000))).toBe(true)
    expect(performance.now() - started).toBeLessThan(2000)
  })
})
