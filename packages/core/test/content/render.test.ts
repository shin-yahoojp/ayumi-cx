import { describe, expect, it } from 'vitest'
import {
  BRIDGE_SCRIPT,
  BRIDGE_SCRIPT_HASH,
  compileContent,
  renderAppContent,
  renderWebContent,
  sanitizeContent,
} from '../../src/content/index.js'
import type { CompiledContent } from '../../src/content/index.js'
import type {
  AppContent,
  Content,
  ContentPolicy,
  Layout,
  Position,
  WebContent,
} from '../../src/model/primitives.js'
import {
  MAX_APP_DOCUMENT_BYTES,
  MAX_SANITIZED_CSS_BYTES,
  MAX_SANITIZED_HTML_BYTES,
  appContentSchema,
  webContentSchema,
} from '../../src/model/primitives.js'
import {
  ASSET_ORIGIN,
  LAYOUT,
  PIXEL,
  POLICY,
  allElements,
  attributeOf,
  checkMarkup,
  parseBody,
  parseDocument,
  templateContent,
  textOf,
  utf8Length,
} from './helpers.js'

const POSITIONS: Position[] = [
  'center',
  'top',
  'bottom',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
]

function content(html: string, css = '', layout: Layout = LAYOUT, label?: string): Content {
  return label === undefined ? { html, css, layout } : { html, css, layout, label }
}

function web(input: Content, profile = {}, policy: ContentPolicy = POLICY): WebContent {
  const out = renderWebContent(compileContent(input, policy), profile)
  if (!out.ok) throw new Error(`missing ${out.key}`)
  return out.content
}

function app(input: Content, profile = {}, policy: ContentPolicy = POLICY): AppContent {
  const out = renderAppContent(compileContent(input, policy), profile)
  if (!out.ok) throw new Error(`missing ${out.key}`)
  return out.content
}

function idsOf(markup: string) {
  const elements = allElements(parseDocument(markup))
  return (id: string) => elements.find((element) => attributeOf(element, 'id') === id)
}

function byId(markup: string, id: string) {
  return idsOf(markup)(id)
}

describe('compileContent', () => {
  it('exposes the required variables and the serialized size bound, nothing else', () => {
    const compiled = compileContent(
      content('<p title="{{ profile.b }}">{{ profile.a }}{{ profile.c | default: "x" }}</p>'),
      POLICY,
    )
    expect(compiled.requiredVariables).toEqual(['a', 'b'])
    expect(Object.keys(compiled)).toEqual(['requiredVariables', 'maxSerializedBytes'])
    expect(Object.isFrozen(compiled)).toBe(true)
    expect(Object.isFrozen(compiled.requiredVariables)).toBe(true)
  })

  it('sanitizes again, whatever the stored content claims to be', () => {
    const out = web(
      content(
        '<p onclick="x()">a<script>alert(1)</script></p><img src="https://example.org/t.gif">',
        'html{display:none}p{color:red}',
      ),
    )
    expect(out.html).toBe('<p>a</p>')
    expect(out.css).toBe('p{color:red}')
  })

  it('refuses objects it did not produce', () => {
    const forged: CompiledContent = { requiredVariables: [], maxSerializedBytes: { web: 0, app: 0 } }
    expect(() => renderWebContent(forged, {})).toThrow(TypeError)
    expect(() => renderAppContent(forged, {})).toThrow(TypeError)
    const copy = { ...compileContent(content('<p>x</p>'), POLICY) }
    expect(() => renderWebContent(copy, {})).toThrow(TypeError)
  })

  it('refuses an invalid layout and a modal without a way out', () => {
    const bad = {
      position: 'middle',
      backdrop: false,
      dismissOnBackdrop: false,
      closeButton: true,
    } as unknown as Layout
    expect(() => compileContent(content('<p>x</p>', '', bad), POLICY)).toThrow(TypeError)
    const trapped: Layout = {
      position: 'center',
      backdrop: true,
      dismissOnBackdrop: false,
      closeButton: false,
    }
    expect(() => compileContent(content('<p>x</p>', '', trapped), POLICY)).toThrow(TypeError)
    const hostile = {
      position: 'center"><script>',
      backdrop: 1,
      dismissOnBackdrop: 'yes',
      closeButton: 0,
    } as unknown as Layout
    expect(() => compileContent(content('<p>x</p>', '', hostile), POLICY)).toThrow(TypeError)
  })

  it('refuses content that is still too large after sanitizing', () => {
    expect(() => compileContent(content('x'.repeat(MAX_SANITIZED_HTML_BYTES + 1)), POLICY)).toThrow(
      RangeError,
    )
    expect(() =>
      compileContent(
        content('<p>x</p>', 'p{margin:0 auto 0 auto;padding:0 auto 0 auto}'.repeat(1000)),
        POLICY,
      ),
    ).toThrow(RangeError)
    expect(() => compileContent(content('x'.repeat(MAX_SANITIZED_HTML_BYTES)), POLICY)).not.toThrow()
  })

  it('refuses a profile that is not an object', () => {
    const compiled = compileContent(content('<p>x</p>'), POLICY)
    expect(() => renderWebContent(compiled, null as unknown as Record<string, string>)).toThrow(TypeError)
    expect(() => renderAppContent(compiled, 'x' as unknown as Record<string, string>)).toThrow(TypeError)
  })
})

describe('inline styles', () => {
  it('replaces every style attribute by an indexed rule appended to the stylesheet', () => {
    const out = web(
      content(
        '<div style="color:red"><p style="margin:0;top:1px">a</p><p style="color:red">b</p></div>',
        'p{color:blue!important}',
      ),
    )
    expect(out.html).toBe('<div data-ayumi-s="0"><p data-ayumi-s="1">a</p><p data-ayumi-s="0">b</p></div>')
    expect(out.css).toBe(
      'p{color:blue!important}' +
        '[data-ayumi-s="0"]:not(#ayumi-x):not(#ayumi-x){color:red}' +
        '[data-ayumi-s="1"]:not(#ayumi-x):not(#ayumi-x){margin:0;top:1px}',
    )
  })

  it('leaves no style attribute in delivered markup', () => {
    const html =
      '<p style="color:red" title="style=&quot;x&quot;">style="y"</p><table style="width:100%"><tbody><tr><td style="top:0">x</td></tr></tbody></table>'
    for (const markup of [
      web(content(html)).html,
      textOf(parseDocument(app(content(html)).document)) + app(content(html)).document,
    ]) {
      for (const element of allElements(parseDocument(markup)))
        expect(attributeOf(element, 'style')).toBeUndefined()
    }
    expect(checkMarkup(web(content(html)).html, { delivered: 'web' })).toEqual([])
  })

  it('filters the hoisted declarations again', () => {
    const out = web(
      content('<p style="color:red;background:url(https://example.org/t.gif);}*{display:none">x</p>'),
    )
    expect(out.css).toBe('[data-ayumi-s="0"]:not(#ayumi-x):not(#ayumi-x){color:red}')
  })

  it('cannot be forged by author markup or styles', () => {
    const out = web(
      content('<p data-ayumi-s="0">a</p><p style="color:red">b</p>', '[data-ayumi-s="0"]{color:blue}'),
    )
    expect(out.html).toBe('<p>a</p><p data-ayumi-s="0">b</p>')
    expect(out.css).toBe('[data-ayumi-s="0"]:not(#ayumi-x):not(#ayumi-x){color:red}')
  })

  it('keeps declarations with quotes and braces inside strings intact', () => {
    const out = web(content('<p style="content:&quot;}*{color:red}&quot;;font-family:\'a b\'">x</p>'))
    expect(out.css).toBe(
      '[data-ayumi-s="0"]:not(#ayumi-x):not(#ayumi-x){content:"}*{color:red}";font-family:"a b"}',
    )
  })
})

describe('frame', () => {
  for (const position of POSITIONS) {
    for (const backdrop of [true, false]) {
      for (const closeButton of [true, false]) {
        if (backdrop && !closeButton) continue
        it(`builds the frame for ${position}, modal=${backdrop}, close=${closeButton}`, () => {
          const layout: Layout = { position, backdrop, dismissOnBackdrop: false, closeButton }
          const out = web(content('<p>x</p>', '', layout, 'Spring offer'))
          const elements = allElements(parseBody(out.frame))
          const ids = elements.map((element) => attributeOf(element, 'id'))
          const expected = [
            'ayumi-root',
            ...(backdrop ? ['ayumi-backdrop'] : []),
            'ayumi-box',
            ...(closeButton ? ['ayumi-close'] : []),
            'ayumi-content',
          ]
          expect([...ids].sort()).toEqual([...expected].sort())
          const find = idsOf(out.frame)
          const root = find('ayumi-root')!
          expect(root.attrs).toEqual([
            { name: 'id', value: 'ayumi-root' },
            { name: 'data-position', value: position },
            { name: 'data-modal', value: backdrop ? 'true' : 'false' },
          ])
          const box = find('ayumi-box')!
          expect(attributeOf(box, 'role')).toBe(backdrop ? 'dialog' : 'region')
          expect(attributeOf(box, 'aria-modal')).toBe(backdrop ? 'true' : undefined)
          expect(attributeOf(box, 'aria-label')).toBe('Spring offer')
          expect(attributeOf(box, 'tabindex')).toBe('-1')
          expect(box.parentNode).toBe(root)
          const host = find('ayumi-content')!
          expect(host.parentNode).toBe(box)
          expect(host.childNodes).toHaveLength(0)
          if (closeButton) {
            const close = find('ayumi-close')!
            expect(close.tagName).toBe('button')
            expect(attributeOf(close, 'type')).toBe('button')
            expect(attributeOf(close, 'aria-label')).toBe('Close')
            expect(close.parentNode).toBe(box)
            expect(box.childNodes.indexOf(close)).toBeLessThan(box.childNodes.indexOf(host))
          }
          const document = app(content('<p>x</p>', '', layout, 'Spring offer')).document
          const appIds = allElements(parseDocument(document)).map((element) => attributeOf(element, 'id'))
          expect(appIds).not.toContain('ayumi-backdrop')
          expect(appIds).toContain('ayumi-box')
          expect(appIds.includes('ayumi-close')).toBe(closeButton)
        })
      }
    }
  }

  it('matches the documented markup exactly', () => {
    const out = web(content('<p>x</p>', '', LAYOUT, 'Offer'))
    expect(out.frame).toBe(
      '<div id="ayumi-root" data-position="center" data-modal="true"><div id="ayumi-backdrop"></div>' +
        '<div id="ayumi-box" role="dialog" aria-modal="true" aria-label="Offer" tabindex="-1">' +
        '<button id="ayumi-close" type="button" aria-label="Close">×</button><div id="ayumi-content"></div></div></div>',
    )
  })

  it('cuts the label to 120 code units without splitting a surrogate pair and cleans it', () => {
    const cut = web(content('<p>a</p>', '', LAYOUT, `${'a'.repeat(119)}\ud83d\ude00tail`))
    expect(attributeOf(byId(cut.frame, 'ayumi-box')!, 'aria-label')).toBe('a'.repeat(119))
    const whole = web(content('<p>a</p>', '', LAYOUT, `${'a'.repeat(118)}\ud83d\ude00tail`))
    expect(attributeOf(byId(whole.frame, 'ayumi-box')!, 'aria-label')).toBe(`${'a'.repeat(118)}\ud83d\ude00`)
    const dirty = web(content('<p>a</p>', '', LAYOUT, 'a\u0000b\u202ec\ud800d\ne'))
    expect(attributeOf(byId(dirty.frame, 'ayumi-box')!, 'aria-label')).toBe('abc\ufffdde')
  })

  it('escapes the label and omits it when absent', () => {
    const hostile = web(content('<p>x</p>', '', LAYOUT, '"><script>alert(1)</script><p title="'))
    const elements = allElements(parseBody(hostile.frame))
    expect(elements.map((element) => element.tagName)).toEqual(expect.not.arrayContaining(['script', 'p']))
    expect(attributeOf(byId(hostile.frame, 'ayumi-box')!, 'aria-label')).toBe(
      '"><script>alert(1)</script><p title="',
    )
    const plain = web(content('<p>x</p>'))
    expect(byId(plain.frame, 'ayumi-box')!.attrs.map((attr) => attr.name)).not.toContain('aria-label')
  })

  it('owns a small stylesheet with the layout rules of the surface', () => {
    const css = web(content('<p>x</p>')).frameCss
    expect(utf8Length(css)).toBeLessThan(2048)
    expect(css.startsWith(':host{all:initial}')).toBe(true)
    const rule = (selector: string): string => {
      const start = css.indexOf(`${selector}{`)
      expect(start, selector).toBeGreaterThanOrEqual(0)
      return css.slice(start + selector.length + 1, css.indexOf('}', start))
    }
    expect(rule('#ayumi-root')).toContain('position:fixed')
    expect(rule('#ayumi-root')).toContain('pointer-events:none')
    expect(rule('#ayumi-root')).toContain('env(safe-area-inset-top)')
    expect(rule('#ayumi-box')).toContain('contain:layout paint')
    expect(rule('#ayumi-box')).toContain('overflow:auto')
    expect(rule('#ayumi-box')).toContain('pointer-events:auto')
    expect(rule('#ayumi-box')).toContain(
      'width:560px;max-width:calc(100% - 32px);max-height:calc(100% - 32px)',
    )
    expect(rule('#ayumi-root[data-position*="-"]>#ayumi-box')).toBe('width:380px')
    expect(css).toContain(
      '#ayumi-root[data-position=top]>#ayumi-box,#ayumi-root[data-position=bottom]>#ayumi-box{width:100%;max-width:100%;max-height:50%;margin:0}',
    )
    expect(rule('#ayumi-content')).toContain('position:relative;z-index:0;isolation:isolate')
    expect(rule('#ayumi-close')).toContain('position:absolute')
    expect(rule('#ayumi-close')).toContain('z-index:1')
    expect(rule('#ayumi-close')).toContain('width:44px;height:44px')
    expect(rule('#ayumi-backdrop')).toContain('pointer-events:auto')
    expect(css).toContain('#ayumi-close:focus-visible{outline:')
    expect(css).toContain('@media (prefers-reduced-motion:reduce){#ayumi-root{animation:none}}')
    expect(css).not.toContain('var(')
    expect(css).not.toContain('url(')
    expect(css).not.toContain('<')
    for (const position of POSITIONS) {
      const vertical = position.startsWith('top')
        ? '^=top'
        : position.startsWith('bottom')
          ? '^=bottom'
          : null
      if (vertical !== null) expect(css).toContain(`#ayumi-root[data-position${vertical}]{align-items:`)
    }
  })

  it('is the same for every message, so author content cannot influence it', () => {
    const plain = web(content('<p>x</p>'))
    const hostile = web(
      content(
        '<p style="--ayumi-x:1">x</p><div id="ayumi-box" class="ayumi-close">y</div>',
        '#ayumi-close{display:none}:host{display:none}',
      ),
    )
    expect(hostile.frameCss).toBe(plain.frameCss)
    expect(hostile.frame).toBe(plain.frame)
    expect(hostile.css).toBe('')
    expect(hostile.html).toBe('<p>x</p><div>y</div>')
  })
})

describe('renderWebContent', () => {
  it('returns the four documented fields and keeps relative links', () => {
    const out = web(
      content('<a href="/sale?x=1#top">a</a><a href="https://example.com/">b</a>', 'a{color:red}'),
    )
    expect(webContentSchema.parse(out)).toEqual(out)
    expect(out.html).toBe('<a href="/sale?x=1#top">a</a><a href="https://example.com/">b</a>')
    expect(out.css).toBe('a{color:red}')
  })

  it('renders in well under a millisecond for typical content', () => {
    const html =
      '<div class="card" style="padding:16px"><h2>Hello {{ profile.name | default: "there" }}</h2>' +
      `<p title="{{ profile.plan }}">Your plan: {{ profile.plan }}</p><img src="${PIXEL}" alt="{{ profile.name | default: "you" }}">` +
      '<ul>' +
      '<li style="margin:0">Item with <a href="https://example.com/item">a link</a></li>'.repeat(20) +
      '</ul><button data-ayumi-action="close">Close</button></div>'
    const compiled = compileContent(
      content(html, '.card{background:#fff;border-radius:8px}'.repeat(20)),
      POLICY,
    )
    const profile = { name: 'Ada', plan: 'team' }
    for (let i = 0; i < 200; i += 1) renderAppContent(compiled, profile)
    const rounds = 2000
    const started = performance.now()
    for (let i = 0; i < rounds; i += 1) {
      renderWebContent(compiled, profile)
      renderAppContent(compiled, profile)
    }
    const perPair = (performance.now() - started) / rounds
    expect(perPair).toBeLessThan(1)
  })

  it('fails closed when substituted values would exceed the budget', () => {
    const compiled = compileContent(content('<p>{{ profile.v }}</p>'.repeat(20)), POLICY)
    expect(renderWebContent(compiled, { v: 'x'.repeat(256) }).ok).toBe(true)
    expect(() => renderWebContent(compiled, { v: '&'.repeat(256) })).toThrow(RangeError)
    expect(() => renderAppContent(compiled, { v: '&'.repeat(256) })).toThrow(RangeError)
  })
})

describe('renderAppContent', () => {
  const origin = 'https://cdn.example.org'
  const policy: ContentPolicy = {
    assetOrigins: [ASSET_ORIGIN, origin, origin, 'https://bad.example.org/path', "https://x';script-src"],
    linkSchemes: ['exampleapp'],
    allowHttpLinks: false,
  }

  it('produces a complete document with the exact policy and structure', () => {
    const out = app(content('<p>Hello</p>', 'p{color:red}', LAYOUT, 'Offer'), {}, policy)
    expect(appContentSchema.parse(out)).toEqual(out)
    expect(out.document.startsWith('<!DOCTYPE html><html><head><meta charset="utf-8">')).toBe(true)
    const document = parseDocument(out.document)
    const elements = allElements(document)
    const metas = elements.filter((element) => element.tagName === 'meta')
    expect(metas.map((meta) => meta.attrs)).toEqual([
      [{ name: 'charset', value: 'utf-8' }],
      [
        { name: 'name', value: 'viewport' },
        { name: 'content', value: 'width=device-width, initial-scale=1, viewport-fit=cover' },
      ],
      [
        { name: 'http-equiv', value: 'Content-Security-Policy' },
        {
          name: 'content',
          value: `default-src 'none'; img-src data: ${ASSET_ORIGIN} ${origin}; style-src 'unsafe-inline'; script-src '${BRIDGE_SCRIPT_HASH}'; base-uri 'none'; form-action 'none'`,
        },
      ],
    ])
    const scripts = elements.filter((element) => element.tagName === 'script')
    expect(scripts).toHaveLength(1)
    expect(scripts[0]!.attrs).toEqual([])
    expect(textOf(scripts[0]!)).toBe(BRIDGE_SCRIPT)
    expect(scripts[0]!.parentNode).toMatchObject({ tagName: 'head' })
    const head = elements.find((element) => element.tagName === 'head')!
    const headTags = head.childNodes.map((node) => node.nodeName)
    expect(headTags).toEqual(['meta', 'meta', 'meta', 'style', 'script'])
    const pageStyle = textOf(head.childNodes[3] as never)
    expect(pageStyle).toContain('html,body{margin:0;padding:0;background:transparent}')
    expect(pageStyle).toContain('#ayumi-box{')
    const body = elements.find((element) => element.tagName === 'body')!
    expect(body.childNodes.map((node) => node.nodeName)).toEqual(['div', 'template'])
    const template = elements.find((element) => element.tagName === 'template')!
    expect(template.attrs).toEqual([{ name: 'id', value: 'ayumi-template' }])
    const inside = templateContent(template).childNodes
    expect(inside.map((node) => node.nodeName)).toEqual(['style', 'p'])
    expect(textOf(inside[0] as never)).toBe('p{color:red}')
    expect(byId(out.document, 'ayumi-content')!.childNodes).toHaveLength(0)
  })

  it('lists only data: when there is no asset origin', () => {
    const out = app(content('<p>x</p>'), {}, { assetOrigins: [], linkSchemes: [], allowHttpLinks: false })
    expect(out.document).toContain(
      `content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src '${BRIDGE_SCRIPT_HASH}'; base-uri 'none'; form-action 'none'"`,
    )
  })

  it('indexes links and returns only validated absolute URLs', () => {
    const html =
      '<a href="https://example.com/a?x=1&amp;y=2">a</a><a href="/relative">b</a><a href="mailto:hi@example.com">c</a>' +
      '<a href="https://example.com/a?x=1&amp;y=2" data-ayumi-label="again">d</a><a href="exampleapp://open">e</a>' +
      '<a href="#frag">f</a><a href="?q">g</a><a>h</a><a href="tel:123" target="_blank">i</a>'
    const out = app(content(html))
    expect(out.links).toEqual([
      'https://example.com/a?x=1&y=2',
      'mailto:hi@example.com',
      'exampleapp://open',
      'tel:123',
    ])
    const template = allElements(parseDocument(out.document)).find(
      (element) => element.tagName === 'template',
    )!
    const anchors = allElements(templateContent(template)).filter((element) => element.tagName === 'a')
    expect(
      anchors.map((anchor) => [attributeOf(anchor, 'href'), attributeOf(anchor, 'data-ayumi-link')]),
    ).toEqual([
      ['#', '0'],
      [undefined, undefined],
      ['#', '1'],
      ['#', '0'],
      ['#', '2'],
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
      ['#', '3'],
    ])
    expect(attributeOf(anchors[3]!, 'data-ayumi-label')).toBe('again')
    for (const link of out.links) expect(() => new URL(link)).not.toThrow()
  })

  it('returns a fresh links array for every render', () => {
    const compiled = compileContent(content('<a href="https://example.com/">a</a>'), POLICY)
    const first = renderAppContent(compiled, {})
    const second = renderAppContent(compiled, {})
    if (!first.ok || !second.ok) throw new Error('render failed')
    first.content.links.push('https://example.org/injected')
    expect(second.content.links).toEqual(['https://example.com/'])
    const third = renderAppContent(compiled, {})
    expect(third.ok && third.content.links).toEqual(['https://example.com/'])
  })

  it('keeps the bridge the only script whatever the author writes', () => {
    const hostile = [
      '</template><script>alert(1)</script>',
      '<template><script>alert(1)</script></template>',
      '</body></html><script>alert(1)</script>',
      '<p title="</template><script>alert(1)</script>">x</p>',
      '<p>{{ profile.v }}</p>',
      '<!--</template>--><script>alert(1)</script>',
    ]
    for (const html of hostile) {
      for (const css of [
        '',
        '</style><script>alert(1)</script>',
        'p{content:"</style></template><script>alert(1)</script>"}',
        'p{color:red}/*</style>*/',
      ]) {
        const out = app(content(html, css), { v: '</template><script>alert(1)</script>' })
        const elements = allElements(parseDocument(out.document))
        expect(elements.filter((element) => element.tagName === 'script')).toHaveLength(1)
        expect(elements.filter((element) => element.tagName === 'template')).toHaveLength(1)
        expect(elements.filter((element) => element.tagName === 'style')).toHaveLength(2)
        expect(elements.filter((element) => element.tagName === 'body')).toHaveLength(1)
      }
    }
  })

  it('never lets the author stylesheet end the style or template element', () => {
    const css = 'p{content:"x"}</style></template><img src=x onerror=alert(1)><style>a{color:red}'
    const out = app(content('<p>x</p>', css))
    const template = allElements(parseDocument(out.document)).find(
      (element) => element.tagName === 'template',
    )!
    const inside = templateContent(template).childNodes
    expect(inside.map((node) => node.nodeName)).toEqual(['style', 'p'])
    const sheet = textOf(inside[0] as never)
    expect(sheet.includes('<')).toBe(false)
    expect(sheet.includes('\\')).toBe(false)
    expect(sanitizeContent({ html: '', css }, POLICY).css).toBe(sheet)
  })

  it('stays under the document limit for the largest valid content', () => {
    const origins: string[] = []
    for (let i = 0; i < 50; i += 1) {
      const index = String(i).padStart(2, '0')
      origins.push(
        `https://${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(41)}${index}.example.com`,
      )
    }
    expect(origins.every((origin) => origin.length === 255)).toBe(true)
    const big: ContentPolicy = { assetOrigins: origins, linkSchemes: ['ab'], allowHttpLinks: false }
    let html = ''
    for (let i = 0; i < 400; i += 1) html += `<a href="ab:${i}" style="top:${i}px">x</a>`
    html += '<p>{{ profile.v }}</p>'.repeat(9) + '<p>{{ profile.w }}</p>'
    html += `<p>${'x'.repeat(MAX_SANITIZED_HTML_BYTES - utf8Length(html) - 7)}</p>`
    const css = 'p{color:red;margin:0}'.repeat(1560) + 'a{top:0}'
    const clean = sanitizeContent({ html, css }, big)
    expect(clean.removed).toEqual({ html: [], css: [] })
    expect(utf8Length(clean.html)).toBe(MAX_SANITIZED_HTML_BYTES)
    expect(utf8Length(clean.css)).toBe(MAX_SANITIZED_CSS_BYTES)
    const compiled = compileContent({ html, css, layout: LAYOUT, label: '&'.repeat(120) }, big)
    const out = renderAppContent(compiled, { v: '&'.repeat(256), w: '&'.repeat(153) })
    if (!out.ok) throw new Error('render failed')
    expect(out.content.links).toHaveLength(400)
    const parsed = allElements(parseDocument(out.content.document))
    expect(parsed.filter((element) => element.tagName === 'script')).toHaveLength(1)
    expect(
      attributeOf(
        parsed.find((element) => attributeOf(element, 'http-equiv') !== undefined)!,
        'content',
      ),
    ).toContain(origins[49])
    const size = utf8Length(out.content.document)
    expect(size).toBeLessThanOrEqual(MAX_APP_DOCUMENT_BYTES)
    expect(size).toBeGreaterThan(155_000)
    expect(() => renderAppContent(compiled, { v: '&'.repeat(256), w: '&'.repeat(256) })).toThrow(RangeError)
  })
})

describe('serialized size', () => {
  it('keeps the JSON form of one message under the response budget for quote-heavy content of maximum size', () => {
    const RESPONSE_BUDGET_BYTES = 262_144
    let links = ''
    for (let index = 0; index < 400; index += 1) {
      links += `<a href="https://example.com/${String(index)}" style="top:${String(index)}px"></a>`
    }
    const slots = '{{ profile.a }}'.repeat(47)
    const rule = `p::after{content:${'"" '.repeat(300)}""}`
    const css = rule.repeat(Math.floor((MAX_SANITIZED_CSS_BYTES - 20) / rule.length))
    const linkBytes = utf8Length(sanitizeContent({ html: links, css: '' }, POLICY).html)
    const fill = MAX_SANITIZED_HTML_BYTES - linkBytes - slots.length - '<p></p>'.length
    const html = `${links}<p>${slots}${'"'.repeat(fill)}</p>`
    const sanitized = sanitizeContent({ html, css }, POLICY)
    expect(utf8Length(sanitized.html)).toBe(MAX_SANITIZED_HTML_BYTES)
    expect(utf8Length(sanitized.css)).toBeGreaterThan(MAX_SANITIZED_CSS_BYTES - 1024)
    const compiled = compileContent({ html, css, layout: LAYOUT }, POLICY)
    const profile = { a: '"'.repeat(256) }
    const asWeb = renderWebContent(compiled, profile)
    const asApp = renderAppContent(compiled, profile)
    if (!asWeb.ok || !asApp.ok) throw new Error('render failed')
    expect(asApp.content.links).toHaveLength(400)
    expect(utf8Length(JSON.stringify(asWeb.content))).toBeGreaterThan(200_000)
    expect(utf8Length(JSON.stringify(asWeb.content))).toBeLessThan(RESPONSE_BUDGET_BYTES)
    expect(utf8Length(JSON.stringify(asApp.content))).toBeGreaterThan(200_000)
    expect(utf8Length(JSON.stringify(asApp.content))).toBeLessThan(RESPONSE_BUDGET_BYTES)
    expect(utf8Length(JSON.stringify(asWeb.content))).toBeLessThanOrEqual(compiled.maxSerializedBytes.web)
    expect(utf8Length(JSON.stringify(asApp.content))).toBeLessThanOrEqual(compiled.maxSerializedBytes.app)
    expect(compiled.maxSerializedBytes.web).toBeLessThanOrEqual(RESPONSE_BUDGET_BYTES)
    expect(compiled.maxSerializedBytes.app).toBeLessThanOrEqual(RESPONSE_BUDGET_BYTES)
  })

  it('states an upper bound of the JSON form of every rendering when compiling', () => {
    const SUBSTITUTION_JSON_BYTES = 2 * 12_288
    const plain = compileContent(content('<p title="a&quot;b">"quoted"</p>', 'p{color:red}'), POLICY)
    const web = renderWebContent(plain, {})
    const app = renderAppContent(plain, {})
    if (!web.ok || !app.ok) throw new Error('render failed')
    expect(plain.maxSerializedBytes).toEqual({
      web: utf8Length(JSON.stringify(web.content)) + SUBSTITUTION_JSON_BYTES,
      app: utf8Length(JSON.stringify(app.content)) + SUBSTITUTION_JSON_BYTES,
    })
    expect(Object.isFrozen(plain.maxSerializedBytes)).toBe(true)
    const slots = Array.from({ length: 48 }, (_, index) => `{{ profile.v${String(index)} }}`).join('')
    const templated = compileContent(content(`<p>${slots}</p>`), POLICY)
    const worst = Object.fromEntries(
      Array.from({ length: 48 }, (_, index) => [`v${String(index)}`, '"'.repeat(256)]),
    )
    for (const rendered of [renderWebContent(templated, worst), renderAppContent(templated, worst)]) {
      if (!rendered.ok) throw new Error('render failed')
    }
    const webJson = utf8Length(
      JSON.stringify((renderWebContent(templated, worst) as { content: unknown }).content),
    )
    const appJson = utf8Length(
      JSON.stringify((renderAppContent(templated, worst) as { content: unknown }).content),
    )
    expect(webJson).toBe(templated.maxSerializedBytes.web)
    expect(appJson).toBe(templated.maxSerializedBytes.app)
  })
})
