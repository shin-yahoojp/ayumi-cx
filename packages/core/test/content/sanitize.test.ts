import { describe, expect, it } from 'vitest'
import type { CssEnv } from '../../src/content/css-filter.js'
import { sanitizeContent } from '../../src/content/index.js'
import { resolvePolicy } from '../../src/content/policy.js'
import { RemovalLog } from '../../src/content/removals.js'
import { settle } from '../../src/content/sanitize.js'
import { POLICY } from './helpers.js'

function env(): CssEnv {
  return { policy: resolvePolicy(POLICY), log: new RemovalLog() }
}

describe('sanitizeContent', () => {
  it('filters markup and stylesheet together and reports what it removed', () => {
    const out = sanitizeContent(
      {
        html: '<p class="a ayumi-x" onclick="x()">Hi<script>alert(1)</script><a href="https://example.com/a b">x</a></p>',
        css: 'p{color:red;behavior:url(x)} @import "x"; a:hover>b{background:url(https://assets.example.com/a.png)}',
      },
      POLICY,
    )
    expect(out.html).toBe('<p class="a">Hi<a href="https://example.com/a%20b">x</a></p>')
    expect(out.css).toBe('p{color:red}a:hover>b{background:url("https://assets.example.com/a.png")}')
    expect(out.removed.html).toEqual([
      { kind: 'attribute', name: 'onclick', count: 1 },
      { kind: 'element', name: 'script', count: 1 },
    ])
    expect(out.removed.css).toEqual([
      { kind: 'declaration', name: 'behavior', count: 1 },
      { kind: 'rule', name: '@import', count: 1 },
    ])
  })

  it('returns only the three documented fields', () => {
    const out = sanitizeContent({ html: '<p>a</p>', css: 'p{color:red}' }, POLICY)
    expect(Object.keys(out).sort()).toEqual(['css', 'html', 'removed'])
    expect(Object.keys(out.removed).sort()).toEqual(['css', 'html'])
    expect(out.removed).toEqual({ html: [], css: [] })
  })

  it('treats input that is not a string as empty', () => {
    for (const value of [undefined, null, 5, {}, ['<p>a</p>'], { toString: () => '<script>x</script>' }]) {
      const out = sanitizeContent(
        { html: value as unknown as string, css: value as unknown as string },
        POLICY,
      )
      expect(out).toEqual({ html: '', css: '', removed: { html: [], css: [] } })
    }
  })

  it('ignores extra fields of the input', () => {
    const input = { html: '<p>a</p>', css: '', layout: 'x', label: '<script>' }
    expect(sanitizeContent(input, POLICY).html).toBe('<p>a</p>')
  })
})

describe('repeated passes', () => {
  it('returns the first output that a further pass leaves unchanged', () => {
    const calls: string[] = []
    const out = settle('aaaa', env(), (text) => {
      calls.push(text)
      return text.length > 2 ? text.slice(1) : text
    })
    expect(out).toBe('aa')
    expect(calls).toEqual(['aaaa', 'aaa', 'aa'])
  })

  it('runs one confirming pass for stable input', () => {
    let count = 0
    const out = settle('a', env(), (text) => {
      count += 1
      return text
    })
    expect(out).toBe('a')
    expect(count).toBe(2)
  })

  it('accepts output that settles on the last allowed pass', () => {
    let count = 0
    const out = settle('aaaa', env(), (text) => {
      count += 1
      return text.length > 1 ? text.slice(1) : text
    })
    expect(count).toBe(4)
    expect(out).toBe('a')
  })

  it('fails closed when one more pass would have been needed', () => {
    const state = env()
    const out = settle('aaaaa', state, (text) => (text.length > 1 ? text.slice(1) : text))
    expect(out).toBe('')
    expect(state.log.list()).toEqual([{ kind: 'limit', name: 'unstable-markup', count: 1 }])
  })

  it('fails closed when the output keeps changing', () => {
    const state = env()
    let count = 0
    const out = settle('a', state, (text) => {
      count += 1
      return `${text}a`
    })
    expect(out).toBe('')
    expect(count).toBe(4)
    expect(state.log.list()).toEqual([{ kind: 'limit', name: 'unstable-markup', count: 1 }])
  })
})
