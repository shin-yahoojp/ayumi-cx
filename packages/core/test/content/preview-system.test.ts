import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  BRIDGE_SCRIPT_HASH,
  SANITIZER_POLICY_VERSION,
  contentPolicyHash,
  renderPreviewDocument,
  renderSystemMessage,
  sanitizeContent,
} from '../../src/content/index.js'
import type { Content, Platform } from '../../src/model/primitives.js'
import { MAX_APP_DOCUMENT_BYTES, appContentSchema, webContentSchema } from '../../src/model/primitives.js'
import {
  LAYOUT,
  PIXEL,
  POLICY,
  allElements,
  attributeOf,
  checkCssText,
  checkMarkup,
  checkStylesheet,
  parseDocument,
  templateContent,
  textOf,
  utf8Length,
} from './helpers.js'

const CONTENT: Content = {
  html:
    '<p style="color:red" title="{{ profile.tip }}">Hi {{ profile.name }}, plan {{ profile.plan | default: "free" }}, ' +
    '{{profile.missing}} and {{ bad }}</p><a href="/offers">go</a>',
  css: 'p{margin:0}',
  layout: LAYOUT,
  label: 'Offer',
}

function elementsOf(document: string) {
  return allElements(parseDocument(document))
}

function find(document: string, id: string) {
  const found = elementsOf(document).find((element) => attributeOf(element, 'id') === id)
  if (found === undefined) throw new Error(`no element with id ${id}`)
  return found
}

describe('renderPreviewDocument', () => {
  const preview = renderPreviewDocument(CONTENT, { name: '<b>Ada</b>' }, POLICY)

  it('is a complete document without any script', () => {
    expect(preview.startsWith('<!DOCTYPE html><html><head><meta charset="utf-8">')).toBe(true)
    expect(preview.endsWith('</body></html>')).toBe(true)
    expect(preview.toLowerCase()).not.toContain('<script')
    const elements = elementsOf(preview)
    expect(elements.some((element) => element.tagName === 'script')).toBe(false)
    for (const element of elements) {
      for (const attr of element.attrs) expect(attr.name.startsWith('on')).toBe(false)
    }
  })

  it('carries a policy that admits no script at all', () => {
    const meta = elementsOf(preview).find(
      (element) => attributeOf(element, 'http-equiv') === 'Content-Security-Policy',
    )
    expect(attributeOf(meta!, 'content')).toBe(
      "default-src 'none'; img-src data: https://assets.example.com; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    )
    expect(preview).not.toContain('script-src')
    expect(preview).not.toContain(BRIDGE_SCRIPT_HASH)
  })

  it('nests two declarative shadow roots: the frame, then the author layer', () => {
    const host = find(preview, 'ayumi-host')
    const outer = host.childNodes[0]
    if (outer === undefined || !('tagName' in outer)) throw new Error('no outer template')
    expect(outer.tagName).toBe('template')
    expect(attributeOf(outer, 'shadowrootmode')).toBe('open')
    const frameLayer = templateContent(outer)
    const frameElements = allElements(frameLayer)
    expect(frameElements[0]?.tagName).toBe('style')
    expect(textOf(frameElements[0]!).startsWith(':host{all:initial}')).toBe(true)
    const content = frameElements.find((element) => attributeOf(element, 'id') === 'ayumi-content')
    const inner = content!.childNodes[0]
    if (inner === undefined || !('tagName' in inner)) throw new Error('no inner template')
    expect(inner.tagName).toBe('template')
    expect(attributeOf(inner, 'shadowrootmode')).toBe('open')
    const authorLayer = templateContent(inner)
    const authorElements = allElements(authorLayer)
    expect(authorElements.map((element) => element.tagName)).toEqual(['style', 'p', 'a'])
    expect(textOf(authorElements[0]!)).toBe(
      'p{margin:0}[data-ayumi-s="0"]:not(#ayumi-x):not(#ayumi-x){color:red}',
    )
    expect(elementsOf(preview).filter((element) => element.tagName === 'template')).toHaveLength(2)
  })

  it('uses the same frame as delivered content', () => {
    const root = find(preview, 'ayumi-root')
    expect(attributeOf(root, 'data-position')).toBe('center')
    expect(attributeOf(root, 'data-modal')).toBe('true')
    const box = find(preview, 'ayumi-box')
    expect(attributeOf(box, 'role')).toBe('dialog')
    expect(attributeOf(box, 'aria-label')).toBe('Offer')
    expect(attributeOf(find(preview, 'ayumi-close'), 'type')).toBe('button')
    expect(find(preview, 'ayumi-backdrop').childNodes).toHaveLength(0)
  })

  it('substitutes sample values as text and keeps what has no value visible', () => {
    const paragraph = elementsOf(preview).find((element) => element.tagName === 'p')!
    expect(textOf(paragraph)).toBe('Hi <b>Ada</b>, plan free, {{ profile.missing }} and {{ bad }}')
    expect(attributeOf(paragraph, 'title')).toBe('{{ profile.tip }}')
    expect(attributeOf(paragraph, 'style')).toBeUndefined()
    expect(attributeOf(paragraph, 'data-ayumi-s')).toBe('0')
    expect(elementsOf(preview).some((element) => element.tagName === 'b')).toBe(false)
  })

  it('prefers the sample value over the default', () => {
    const withPlan = renderPreviewDocument(CONTENT, { name: 'Ada', plan: 'pro', tip: 'a "tip"' }, POLICY)
    const paragraph = elementsOf(withPlan).find((element) => element.tagName === 'p')!
    expect(textOf(paragraph)).toBe('Hi Ada, plan pro, {{ profile.missing }} and {{ bad }}')
    expect(attributeOf(paragraph, 'title')).toBe('a "tip"')
  })

  it('renders with an empty profile and with a profile that is not an object', () => {
    const empty = renderPreviewDocument(CONTENT, {}, POLICY)
    expect(textOf(elementsOf(empty).find((element) => element.tagName === 'p')!)).toBe(
      'Hi {{ profile.name }}, plan free, {{ profile.missing }} and {{ bad }}',
    )
    expect(() => renderPreviewDocument(CONTENT, null as unknown as Record<string, string>, POLICY)).toThrow(
      TypeError,
    )
  })

  it('sanitizes hostile content before showing it', () => {
    const hostile: Content = {
      html:
        '<script>alert(1)</script><img src=x onerror=alert(1)><svg onload=alert(1)></svg>' +
        '<p onclick="alert(1)">text</p></template><script>alert(2)</script>' +
        '<template shadowrootmode="open"><script>alert(3)</script></template>' +
        `<img src="${PIXEL}" alt="ok"><iframe srcdoc="<script>alert(4)</script>"></iframe>`,
      css: '</style><script>alert(5)</script>p{color:red}@import "https://example.org/x.css";',
      layout: LAYOUT,
      label: '"><script>alert(6)</script>',
    }
    const document = renderPreviewDocument(hostile, { name: '</template><script>alert(7)</script>' }, POLICY)
    const elements = elementsOf(document)
    expect(elements.some((element) => element.tagName === 'script')).toBe(false)
    expect(elements.filter((element) => element.tagName === 'template')).toHaveLength(2)
    expect(elements.filter((element) => element.tagName === 'img')).toHaveLength(1)
    for (const element of elements) {
      for (const attr of element.attrs) expect(attr.name.startsWith('on')).toBe(false)
    }
    expect(attributeOf(find(document, 'ayumi-box'), 'aria-label')).toBe('"><script>alert(6)</script>')
  })

  it('shows every layout', () => {
    for (const position of [
      'center',
      'top',
      'bottom',
      'top-left',
      'top-right',
      'bottom-left',
      'bottom-right',
    ] as const) {
      const document = renderPreviewDocument(
        {
          html: '<p>x</p>',
          css: '',
          layout: { position, backdrop: false, dismissOnBackdrop: false, closeButton: true },
        },
        {},
        POLICY,
      )
      expect(attributeOf(find(document, 'ayumi-root'), 'data-position')).toBe(position)
      expect(attributeOf(find(document, 'ayumi-root'), 'data-modal')).toBe('false')
      expect(elementsOf(document).some((element) => attributeOf(element, 'id') === 'ayumi-backdrop')).toBe(
        false,
      )
    }
  })

  it('refuses a layout that could not be delivered', () => {
    const trapped = {
      position: 'center',
      backdrop: true,
      dismissOnBackdrop: false,
      closeButton: false,
    } as const
    expect(() => renderPreviewDocument({ html: '<p>x</p>', css: '', layout: trapped }, {}, POLICY)).toThrow(
      TypeError,
    )
  })
})

describe('renderSystemMessage', () => {
  const CODE = 'ABCDE23456'
  const APP_PLATFORMS: Platform[] = ['ios', 'android']

  it('builds the pairing message for the web', () => {
    const { layout, content } = renderSystemMessage('pairing', CODE, 'web')
    expect(layout).toEqual({ position: 'top', backdrop: false, dismissOnBackdrop: false, closeButton: true })
    const web = webContentSchema.parse(content)
    expect(Object.keys(web).sort()).toEqual(['css', 'frame', 'frameCss', 'html'])
    expect(web.html).toContain('<p class="code">ABCDE-23456</p>')
    expect(web.html).toContain('Enter this code on the campaign page of the Ayumi console')
    expect(web.html).toContain('<p class="help" lang="ja">Ayumi の管理画面')
    expect(web.html).not.toContain(CODE)
    expect(web.frame).toContain('data-position="top" data-modal="false"')
    expect(web.frame).toContain('id="ayumi-close"')
    expect(web.frame).not.toContain('ayumi-backdrop')
    expect(checkMarkup(web.html, { delivered: 'web' })).toEqual([])
    expect(checkStylesheet(web.css)).toEqual([])
  })

  it('builds the preview marker for the web', () => {
    const { layout, content } = renderSystemMessage('preview', '', 'web')
    expect(layout).toEqual({
      position: 'bottom-left',
      backdrop: false,
      dismissOnBackdrop: false,
      closeButton: true,
    })
    const web = webContentSchema.parse(content)
    expect(web.html).toContain('Preview mode <span lang="ja">プレビュー中</span>')
    expect(web.html).toContain('Close to leave. <span lang="ja">閉じると終了します。</span>')
    expect(web.frame).toContain('data-position="bottom-left" data-modal="false"')
    expect(web.frame).toContain('id="ayumi-close"')
    expect(checkMarkup(web.html, { delivered: 'web' })).toEqual([])
  })

  it('ignores the code for the preview marker', () => {
    expect(renderSystemMessage('preview', 'not a code <script>', 'web')).toEqual(
      renderSystemMessage('preview', '', 'web'),
    )
  })

  it.each(APP_PLATFORMS)('builds both messages as app documents for %s', (platform) => {
    for (const kind of ['pairing', 'preview'] as const) {
      const { layout, content } = renderSystemMessage(kind, CODE, platform)
      const app = appContentSchema.parse(content)
      expect(Object.keys(app).sort()).toEqual(['document', 'links'])
      expect(app.links).toEqual([])
      expect(utf8Length(app.document)).toBeLessThan(MAX_APP_DOCUMENT_BYTES / 16)
      const elements = elementsOf(app.document)
      expect(elements.filter((element) => element.tagName === 'script')).toHaveLength(1)
      expect(app.document).toContain(`script-src '${BRIDGE_SCRIPT_HASH}'`)
      expect(app.document).toContain("img-src data:; style-src 'unsafe-inline'")
      const root = find(app.document, 'ayumi-root')
      expect(attributeOf(root, 'data-position')).toBe(layout.position)
      expect(attributeOf(root, 'data-modal')).toBe('false')
      expect(attributeOf(find(app.document, 'ayumi-close'), 'type')).toBe('button')
      const template = templateContent(find(app.document, 'ayumi-template'))
      expect(textOf(template)).toContain(kind === 'pairing' ? 'ABCDE-23456' : 'Preview mode')
    }
  })

  it('is the same for the two app platforms', () => {
    const ios = renderSystemMessage('pairing', CODE, 'ios')
    expect(renderSystemMessage('pairing', CODE, 'android')).toEqual(ios)
  })

  it('refuses the Flutter client, which is not a platform', () => {
    expect(() => renderSystemMessage('pairing', CODE, 'flutter' as Platform)).toThrow(TypeError)
  })

  it('accepts every character of the code alphabet', () => {
    for (const code of ['ABCDEFGHJK', 'MNPQRSTVWX', 'YZ23456789']) {
      const { content } = renderSystemMessage('pairing', code, 'web')
      expect(webContentSchema.parse(content).html).toContain(`${code.slice(0, 5)}-${code.slice(5)}`)
    }
  })

  it('refuses a code that is not ten characters of the alphabet', () => {
    const bad = [
      '',
      'ABCDE2345',
      'ABCDE234567',
      'ABCDE-2345',
      'abcde23456',
      'ABCDE2345I',
      'ABCDE2345L',
      'ABCDE2345O',
      'ABCDE2345U',
      'ABCDE23450',
      'ABCDE23451',
      'ABCDE2345 ',
      '<b>CDE2345',
      '{{ a }}345',
      'ABCDE2345é',
      '😀😀😀😀😀',
    ]
    for (const code of bad)
      expect(() => renderSystemMessage('pairing', code, 'web'), code).toThrow(RangeError)
    for (const code of [null, undefined, 1234567890, ['A'], { length: 10 }]) {
      expect(() => renderSystemMessage('pairing', code as unknown as string, 'ios')).toThrow(RangeError)
    }
  })

  it('refuses an unknown kind or platform', () => {
    expect(() => renderSystemMessage('other' as 'preview', CODE, 'web')).toThrow(TypeError)
    expect(() => renderSystemMessage('pairing', CODE, 'desktop' as Platform)).toThrow(TypeError)
    expect(() => renderSystemMessage('pairing', CODE, undefined as unknown as Platform)).toThrow(TypeError)
  })
})

describe('policy identity', () => {
  it('has version 1', () => {
    expect(SANITIZER_POLICY_VERSION).toBe(1)
  })

  it('is the hex SHA-256 of the canonical form', async () => {
    const canonical = JSON.stringify({
      allowHttpLinks: false,
      assetOrigins: ['https://assets.example.com'],
      linkSchemes: ['exampleapp'],
    })
    const expected = createHash('sha256').update(canonical, 'utf8').digest('hex')
    const hash = await contentPolicyHash(POLICY)
    expect(hash).toBe(expected)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('does not depend on order, duplicates or letter case of schemes', async () => {
    const a = await contentPolicyHash({
      assetOrigins: ['https://b.example.com', 'https://a.example.com'],
      linkSchemes: ['zapp', 'exampleapp'],
      allowHttpLinks: true,
    })
    const b = await contentPolicyHash({
      assetOrigins: ['https://a.example.com', 'https://b.example.com', 'https://a.example.com'],
      linkSchemes: ['ExampleApp', 'zapp', 'exampleapp'],
      allowHttpLinks: true,
    })
    expect(b).toBe(a)
  })

  it('changes whenever the effective policy changes', async () => {
    const base = {
      assetOrigins: ['https://a.example.com'],
      linkSchemes: ['exampleapp'],
      allowHttpLinks: false,
    }
    const hashes = await Promise.all([
      contentPolicyHash(base),
      contentPolicyHash({ ...base, allowHttpLinks: true }),
      contentPolicyHash({ ...base, assetOrigins: [] }),
      contentPolicyHash({ ...base, assetOrigins: ['https://a.example.com', 'https://b.example.com'] }),
      contentPolicyHash({ ...base, linkSchemes: [] }),
      contentPolicyHash({ ...base, linkSchemes: ['exampleapp', 'otherapp'] }),
    ])
    expect(new Set(hashes).size).toBe(hashes.length)
  })

  it('gives entries that the sanitizer ignores no influence', async () => {
    const base = {
      assetOrigins: ['https://a.example.com'],
      linkSchemes: ['exampleapp'],
      allowHttpLinks: false,
    }
    const noisy = {
      assetOrigins: [
        'https://a.example.com',
        'http://a.example.com',
        'https://a.example.com/',
        'https://a.example.com/path',
        'https://user@a.example.com',
        'https://A.example.com',
        'https://*.example.com',
        'data:',
        '*',
        '',
        7 as unknown as string,
      ],
      linkSchemes: ['exampleapp', 'javascript', 'data', 'https', 'a', 'x y', '', null as unknown as string],
      allowHttpLinks: 'yes' as unknown as boolean,
    }
    expect(await contentPolicyHash(noisy)).toBe(await contentPolicyHash(base))
    const page =
      '<img src="http://a.example.com/x.png"><img src="https://A.example.com/y.png"><a href="javascript:x">j</a>'
    expect(sanitizeContent({ html: page, css: '' }, noisy)).toEqual(
      sanitizeContent({ html: page, css: '' }, base),
    )
  })

  it('treats a malformed policy as the empty policy', async () => {
    const empty = await contentPolicyHash({ assetOrigins: [], linkSchemes: [], allowHttpLinks: false })
    const malformed = {
      assetOrigins: 'https://a.example.com',
      linkSchemes: { 0: 'exampleapp' },
      allowHttpLinks: 1,
    }
    expect(await contentPolicyHash(malformed as never)).toBe(empty)
    const out = sanitizeContent(
      { html: '<img src="https://a.example.com/x.png"><a href="exampleapp://x">a</a>', css: '' },
      malformed as never,
    )
    expect(out.html).toBe('<a>a</a>')
  })
})

describe('the independent checker used by these tests', () => {
  it('reports forbidden markup', () => {
    const cases = [
      '<script>alert(1)</script>',
      '<p onclick="x()">a</p>',
      '<a href="javascript:alert(1)">a</a>',
      '<a href="//example.org/">a</a>',
      '<img src="https://example.org/a.png">',
      '<img alt="no source">',
      '<iframe src="https://example.com/"></iframe>',
      '<svg><circle r="1"/></svg>',
      '<p class="ayumi-box">a</p>',
      '<p id="ayumi-close">a</p>',
      '<p data-ayumi-link="0">a</p>',
      '<p style="background:url(https://example.org/a.png)">a</p>',
      '<form action="/x"><input name="a"></form>',
      '<!-- comment -->',
      '<a href="https://example.com/" target="_blank">a</a>',
      '<button>a</button>',
    ]
    for (const markup of cases) expect(checkMarkup(markup), markup).not.toEqual([])
  })

  it('reports forbidden styles', () => {
    const sheets = [
      '@import "https://example.org/a.css";',
      '@font-face{font-family:x;src:url(https://assets.example.com/f.woff2)}',
      'p{behavior:url(x.htc)}',
      'p{width:expression(alert(1))}',
      'p{background:url(https://example.org/a.png)}',
      'p{background:url(javascript:alert(1))}',
      'p{color:red}</style>',
      'p{-moz-binding:url(x)}',
      '.ayumi-box{color:red}',
      '#ayumi-root{display:none}',
      'p{content:"\\3c script"}',
    ]
    for (const css of sheets) expect(checkStylesheet(css), css).not.toEqual([])
    expect(checkCssText('color:red;background:url(https://example.org/a.png)')).not.toEqual([])
  })

  it('accepts what the sanitizer is meant to keep', () => {
    expect(checkMarkup('<p class="a" title="t">Hi <a href="https://example.com/">x</a></p>')).toEqual([])
    expect(
      checkStylesheet('p{color:red}a:hover>b{background:url("https://assets.example.com/a.png")}'),
    ).toEqual([])
  })
})
