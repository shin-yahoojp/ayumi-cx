import { describe, expect, it } from 'vitest'
import {
  compileContent,
  findTemplateProblems,
  hasRelativeLinks,
  renderWebContent,
  requiredVariables,
} from '../../src/content/index.js'
import type { ProfileProperties } from '../../src/model/primitives.js'
import { LAYOUT, PIXEL, POLICY, allElements, attributeOf, parseBody, textOf } from './helpers.js'

function render(html: string, profile: ProfileProperties): string {
  const out = renderWebContent(compileContent({ html, css: '', layout: LAYOUT }, POLICY), profile)
  if (!out.ok) throw new Error(`missing ${out.key}`)
  return out.content.html
}

function renderText(html: string, profile: ProfileProperties): string {
  return textOf(parseBody(render(html, profile)))
}

describe('template syntax', () => {
  it.each([
    ['{{ profile.name }}', ['name']],
    ['{{profile.name}}', ['name']],
    ['{{\tprofile.name\t}}', ['name']],
    ['{{ profile._private1 }} and {{ profile.B2 }}', ['B2', '_private1']],
    ['{{ profile.name | default: "you" }}', []],
    ['{{profile.name|default:""}}', []],
    ['{{ profile.a }}{{ profile.a }}{{ profile.b | default: "x" }}{{ profile.b }}', ['a', 'b']],
    [`{{ profile.${'k'.repeat(64)} }}`, ['k'.repeat(64)]],
    [`{{ profile.name | default: "${'d'.repeat(200)}" }}`, []],
    ['{{ profile.name | default: "a }} b" }}', []],
    ['no variables here, only { braces } and }}', []],
  ])('accepts %s', (text, required) => {
    expect(findTemplateProblems({ html: `<p>${text}</p>`, css: '' })).toEqual([])
    expect(requiredVariables(`<p>${text}</p>`)).toEqual(required)
  })

  it.each([
    ['{{ name }}'],
    ['{{ profile. name }}'],
    ['{{ profile.1abc }}'],
    ['{{ profile.na-me }}'],
    ['{{ profile.name.first }}'],
    ['{{ profile.名前 }}'],
    [`{{ profile.${'k'.repeat(65)} }}`],
    ['{{ profile.__proto__ }}'],
    ['{{ profile.constructor }}'],
    ['{{ profile.prototype }}'],
    ['{{ Profile.name }}'],
    ['{{ profile.name }'],
    ['{{ profile.name'],
    ['{{ profile.name | upper }}'],
    ['{{ profile.name | default: you }}'],
    ["{{ profile.name | default: 'you' }}"],
    ['{{ profile.name | default: "you }}'],
    ['{{ profile.name | default: "a\nb" }}'],
    [`{{ profile.name | default: "${'d'.repeat(201)}" }}`],
    ['{{ profile.name | default: "a" | default: "b" }}'],
    ['{{ profile.name | default: "a" extra }}'],
    ['{{ profile.name \n }}'],
    ['{{ event.name }}'],
    ['{{}}'],
    ['{{'],
    ['{{{ profile.name }}}'],
  ])('reports %j as invalid syntax', (text) => {
    const problems = findTemplateProblems({ html: `<p>${text.replaceAll('<', '&lt;')}</p>`, css: '' })
    expect(problems).toContainEqual({ code: 'invalid_variable_syntax', where: 'text' })
  })

  it('keeps malformed variables as literal text when rendering', () => {
    expect(renderText('<p>{{ name }} and {{ profile.ok }}</p>', { ok: 'yes' })).toBe('{{ name }} and yes')
    expect(renderText('<p>{{ profile.constructor }}</p>', {})).toBe('{{ profile.constructor }}')
  })
})

describe('template problems', () => {
  it('accepts variables in text and in the three attributes', () => {
    const html = `<p title="{{ profile.a }}" aria-label="{{ profile.b }}">{{ profile.c }}</p><img src="${PIXEL}" alt="{{ profile.d }}">`
    expect(findTemplateProblems({ html, css: 'p{color:red}' })).toEqual([])
    expect(requiredVariables(html)).toEqual(['a', 'b', 'c', 'd'])
  })

  it.each([
    ['<a href="{{ profile.url }}">x</a>', 'attribute:href'],
    ['<a href="https://example.com/?u={{ profile.id }}">x</a>', 'attribute:href'],
    ['<img src="{{ profile.image }}">', 'attribute:src'],
    ['<p style="color:{{ profile.color }}">x</p>', 'attribute:style'],
    ['<p class="{{ profile.cls }}">x</p>', 'attribute:class'],
    ['<p id="{{ profile.id }}">x</p>', 'attribute:id'],
    ['<p data-user="{{ profile.id }}">x</p>', 'attribute:data-user'],
    ['<p aria-describedby="{{ profile.id }}">x</p>', 'attribute:aria-describedby'],
    ['<p lang="{{ profile.lang }}">x</p>', 'attribute:lang'],
    ['<p onclick="{{ profile.code }}">x</p>', 'attribute:onclick'],
    ['<p data-ayumi-label="{{ profile.label }}">x</p>', 'attribute:data-ayumi-label'],
    ['<time datetime="{{ profile.when }}">x</time>', 'attribute:datetime'],
  ])('reports a variable in %s', (html, where) => {
    expect(findTemplateProblems({ html, css: '' })).toEqual([{ code: 'variable_not_allowed_here', where }])
    expect(requiredVariables(html)).toEqual([])
  })

  it('reports a variable in the stylesheet', () => {
    expect(findTemplateProblems({ html: '', css: 'p::before{content:"{{ profile.name }}"}' })).toEqual([
      { code: 'variable_not_allowed_here', where: 'css' },
    ])
    expect(findTemplateProblems({ html: '', css: 'p{color:{{ color }}}' })).toEqual([
      { code: 'invalid_variable_syntax', where: 'css' },
    ])
  })

  it('reports malformed variables in attributes and both kinds together', () => {
    expect(findTemplateProblems({ html: '<p title="{{ oops }}">x</p>', css: '' })).toEqual([
      { code: 'invalid_variable_syntax', where: 'attribute:title' },
    ])
    expect(findTemplateProblems({ html: '<a href="{{ profile.a }}{{ b }}">x</a>', css: '' })).toEqual([
      { code: 'invalid_variable_syntax', where: 'attribute:href' },
      { code: 'variable_not_allowed_here', where: 'attribute:href' },
    ])
  })

  it('never puts author text into the report and bounds its size', () => {
    const html =
      '<p secret-attribute-name-that-is-very-long-indeed-0123456789="{{ profile.a }}" we!rd="{{ profile.a }}">x</p>'
    for (const problem of findTemplateProblems({ html, css: '' }))
      expect(problem.where).toBe('attribute:other')
    const many = findTemplateProblems({ html: '<p>{{ x }}</p>'.repeat(500), css: '' })
    expect(many).toHaveLength(50)
  })

  it('never substitutes outside the allowed places', () => {
    const html =
      '<a href="https://example.com/?u={{ profile.name }}" class="{{ profile.name }}" data-x="{{ profile.name }}">x</a>'
    const out = render(html, { name: 'VALUE' })
    expect(out).not.toContain('VALUE')
    const link = allElements(parseBody(out)).find((element) => element.tagName === 'a')
    expect(attributeOf(link!, 'class')).toBe('{{ profile.name }}')
  })

  it('handles pathological input in linear time', () => {
    const started = performance.now()
    findTemplateProblems({ html: '{{ profile.a | default: "'.repeat(8000), css: '{{'.repeat(60000) })
    requiredVariables(`<p>${'{{ '.repeat(80000)}</p>`)
    expect(performance.now() - started).toBeLessThan(3000)
  })
})

describe('template values', () => {
  it('substitutes text as text', () => {
    const out = render('<p>Hi {{ profile.name }}!</p>', { name: '<b>Ada</b> & "co"' })
    expect(out).toBe('<p>Hi &lt;b&gt;Ada&lt;/b&gt; &amp; "co"!</p>')
    expect(textOf(parseBody(out))).toBe('Hi <b>Ada</b> & "co"!')
  })

  it('substitutes attribute values as attribute text', () => {
    const out = render('<p title="Hi {{ profile.name }}" aria-label="{{ profile.name }}">x</p>', {
      name: '"><i onclick=x>',
    })
    const paragraph = allElements(parseBody(out))
    expect(paragraph).toHaveLength(1)
    expect(attributeOf(paragraph[0]!, 'title')).toBe('Hi "><i onclick=x>')
    expect(attributeOf(paragraph[0]!, 'aria-label')).toBe('"><i onclick=x>')
    expect(paragraph[0]!.attrs.map((attr) => attr.name)).toEqual(['title', 'aria-label'])
  })

  it('uses the default only when the value is missing', () => {
    const html = '<p>{{ profile.name | default: "friend" }}</p>'
    expect(renderText(html, {})).toBe('friend')
    expect(renderText(html, { name: 'Ada' })).toBe('Ada')
    expect(renderText(html, { name: '' })).toBe('')
    expect(renderText('<p>{{ profile.name | default: "&lt;b&gt; &amp; \'x\'" }}</p>', {})).toBe("<b> & 'x'")
  })

  it('renders numbers and booleans in canonical JSON form', () => {
    const html = '<p>{{ profile.v }}</p>'
    expect(renderText(html, { v: 42 })).toBe('42')
    expect(renderText(html, { v: -0 })).toBe('0')
    expect(renderText(html, { v: 1.5 })).toBe('1.5')
    expect(renderText(html, { v: 1e21 })).toBe('1e+21')
    expect(renderText(html, { v: 0.000001 })).toBe('0.000001')
    expect(renderText(html, { v: true })).toBe('true')
    expect(renderText(html, { v: false })).toBe('false')
  })

  it('treats pseudonymized, non-finite and foreign values as missing', () => {
    const compiled = compileContent({ html: '<p>{{ profile.email }}</p>', css: '', layout: LAYOUT }, POLICY)
    const missing = { ok: false, reason: 'missing_variable', key: 'email' }
    expect(renderWebContent(compiled, {})).toEqual(missing)
    expect(renderWebContent(compiled, { email: { hashed: 'abc' } })).toEqual(missing)
    expect(renderWebContent(compiled, { email: Number.NaN })).toEqual(missing)
    expect(renderWebContent(compiled, { email: Number.POSITIVE_INFINITY })).toEqual(missing)
    expect(renderWebContent(compiled, { email: null as unknown as string })).toEqual(missing)
    expect(renderWebContent(compiled, { email: ['x'] as unknown as string })).toEqual(missing)
    expect(renderWebContent(compiled, { other: 'x' })).toEqual(missing)
    const withDefault = '<p>{{ profile.email | default: "there" }}</p>'
    expect(renderText(withDefault, { email: { hashed: 'abc' } })).toBe('there')
  })

  it('looks properties up by own property only', () => {
    const compiled = compileContent(
      { html: '<p>{{ profile.toString }}{{ profile.hasOwnProperty }}</p>', css: '', layout: LAYOUT },
      POLICY,
    )
    expect(renderWebContent(compiled, {})).toEqual({
      ok: false,
      reason: 'missing_variable',
      key: 'hasOwnProperty',
    })
    const inherited = Object.create({
      toString: 'inherited',
      hasOwnProperty: 'inherited',
    }) as ProfileProperties
    expect(renderWebContent(compiled, inherited).ok).toBe(false)
    const bare = JSON.parse('{"toString":"a","hasOwnProperty":"b"}') as ProfileProperties
    expect(renderWebContent(compiled, bare)).toMatchObject({ ok: true, content: { html: '<p>ab</p>' } })
  })

  it('reports the first missing key in sorted order whatever the document order', () => {
    const compiled = compileContent(
      { html: '<p>{{ profile.zeta }}{{ profile.alpha }}</p>', css: '', layout: LAYOUT },
      POLICY,
    )
    expect(compiled.requiredVariables).toEqual(['alpha', 'zeta'])
    expect(renderWebContent(compiled, {})).toEqual({ ok: false, reason: 'missing_variable', key: 'alpha' })
    expect(renderWebContent(compiled, { alpha: 'a' })).toEqual({
      ok: false,
      reason: 'missing_variable',
      key: 'zeta',
    })
  })

  it('removes control and bidirectional override characters', () => {
    const value = 'a\u0000b\u0007c\nd\te\u007ff\u0085g\u009fh‪i‫j‬k‭l‮m⁦n⁧o⁨p⁩q'
    expect(renderText('<p>{{ profile.v }}</p>', { v: value })).toBe('abcdefghijklmnopq')
    expect(renderText('<p>{{ profile.v }}</p>', { v: 'keep ‏؜ marks and   spaces' })).toBe(
      'keep ‏؜ marks and   spaces',
    )
  })

  it('cuts values to 256 code units without splitting a surrogate pair', () => {
    expect(renderText('<p>{{ profile.v }}</p>', { v: 'x'.repeat(300) })).toBe('x'.repeat(256))
    expect(renderText('<p>{{ profile.v }}</p>', { v: 'x'.repeat(256) })).toBe('x'.repeat(256))
    const emoji = '😀'
    expect(renderText('<p>{{ profile.v }}</p>', { v: `x${emoji.repeat(200)}` })).toBe(`x${emoji.repeat(127)}`)
    expect(renderText('<p>{{ profile.v }}</p>', { v: emoji.repeat(200) })).toBe(emoji.repeat(128))
    expect(renderText('<p>{{ profile.v }}</p>', { v: `${'\u0000'.repeat(300)}${'y'.repeat(300)}` })).toBe(
      'y'.repeat(256),
    )
  })

  it('does not treat substituted text as a template again', () => {
    expect(renderText('<p>{{ profile.a }}</p>', { a: '{{ profile.b }}', b: 'SECRET' })).toBe(
      '{{ profile.b }}',
    )
  })
})

describe('relative links', () => {
  it.each([
    ['<a href="/path">x</a>', true],
    ['<a href="?q=1">x</a>', true],
    ['<a href="#top">x</a>', true],
    ['<p><b><a href="/deep">x</a></b></p>', true],
    ['<a href="https://example.com/">x</a><a href="/second">y</a>', true],
    ['<a href="relative/path">x</a>', true],
    ['<a href="">x</a>', true],
    ['<a href="https://example.com/">x</a>', false],
    ['<a href="mailto:a@example.com">x</a><a href="tel:1">y</a><a href="exampleapp://x">z</a>', false],
    ['<a>no href</a>', false],
    ['<p>/not/a/link</p>', false],
    ['', false],
  ])('hasRelativeLinks(%j) is %s', (html, expected) => {
    expect(hasRelativeLinks(html)).toBe(expected)
  })
})
