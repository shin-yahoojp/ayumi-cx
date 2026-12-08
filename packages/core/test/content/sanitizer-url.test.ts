import { describe, expect, it } from 'vitest'
import { sanitizeContent } from '../../src/content/index.js'
import type { ContentPolicy } from '../../src/model/primitives.js'
import { ASSET_ORIGIN, PIXEL, POLICY, attributeOf, allElements, parseBody } from './helpers.js'

const SCRIPT_SCHEME = ['java', 'script:'].join('')

function hrefOf(value: string, policy: ContentPolicy = POLICY): string | undefined {
  const escaped = value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const out = sanitizeContent({ html: `<a href="${escaped}">x</a>`, css: '' }, policy)
  const link = allElements(parseBody(out.html)).find((element) => element.tagName === 'a')
  return link === undefined ? undefined : attributeOf(link, 'href')
}

function srcOf(value: string, policy: ContentPolicy = POLICY): string | undefined {
  const escaped = value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const out = sanitizeContent({ html: `<img src="${escaped}">`, css: '' }, policy)
  const image = allElements(parseBody(out.html)).find((element) => element.tagName === 'img')
  return image === undefined ? undefined : attributeOf(image, 'src')
}

describe('link policy', () => {
  it.each([
    ['https://example.com', 'https://example.com/'],
    ['HTTPS://EXAMPLE.COM/Path?Q=1#Frag', 'https://example.com/Path?Q=1#Frag'],
    ['  https://example.com/a b  ', 'https://example.com/a%20b'],
    ['https://example.com:443/x', 'https://example.com/x'],
    ['https://example.com/@user', 'https://example.com/@user'],
    ['mailto:someone@example.com', 'mailto:someone@example.com'],
    ['MAILTO:someone@example.com?subject=Hello%20there', 'mailto:someone@example.com?subject=Hello%20there'],
    ['tel:+81-3-0000-0000', 'tel:+81-3-0000-0000'],
    ['exampleapp://open/item/1', 'exampleapp://open/item/1'],
    ['ExampleApp:open', 'exampleapp:open'],
    ['/path/to?x=1#y', '/path/to?x=1#y'],
    ['/', '/'],
    ['/a b', '/a%20b'],
    ['/a/../b', '/b'],
    ['?q=1', '?q=1'],
    ['?', '?'],
    ['#section', '#section'],
    ['#', '#'],
  ])('accepts %s', (input, expected) => {
    expect(hrefOf(input)).toBe(expected)
  })

  it.each([
    [`${SCRIPT_SCHEME}alert(1)`],
    [['JaVaScRiPt', ':alert(1)'].join('')],
    [` ${SCRIPT_SCHEME}alert(1)`],
    [`java\tscript:alert(1)`],
    [`java\nscript:alert(1)`],
    [`java\rscript:alert(1)`],
    [`\u0001${SCRIPT_SCHEME}alert(1)`],
    [`${SCRIPT_SCHEME.slice(0, -1)}\u0000:alert(1)`],
    [`&#106;avascript:alert(1)`.replace('&#106;', 'j')],
    ['vbscript:msgbox(1)'],
    ['data:text/html,<script>alert(1)</script>'],
    ['data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=='],
    ['blob:https://example.com/0a1b'],
    ['file:///etc/hosts'],
    ['about:blank'],
    ['ftp://example.com/'],
    ['ws://example.com/'],
    ['intent://example.com/#Intent;end'],
    ['http://example.com/'],
    ['//example.com/path'],
    ['///example.com/path'],
    ['/\\example.com'],
    ['\\\\example.com'],
    ['/.//example.com'],
    ['/..//example.com'],
    ['https:example.com'],
    ['https:/example.com'],
    ['https:\\\\example.com'],
    ['https://user:secret@example.com/'],
    ['https://user@example.com/'],
    ['https://'],
    ['https:// example.com/'],
    ['example.com/path'],
    ['path/only'],
    ['./relative'],
    ['../relative'],
    [''],
    ['   '],
    ['unknownscheme:payload'],
    ['mailto:a b@example.com'],
    [`https://example.com/${'a'.repeat(2100)}`],
    ['https://example.com/\u0085'],
    ['https://exa\u007fmple.com/'],
  ])('rejects %j', (input) => {
    expect(hrefOf(input)).toBeUndefined()
  })

  it('decodes character references before checking', () => {
    const out = sanitizeContent(
      {
        html: '<a href="&#106;&#97;vascript&colon;alert(1)">x</a><a href="jav&#x09;ascript:alert(1)">y</a>',
        css: '',
      },
      POLICY,
    )
    expect(out.html).toBe('<a>x</a><a>y</a>')
    expect(out.removed.html).toEqual([{ kind: 'url', name: 'href', count: 2 }])
  })

  it('allows http only when the policy says so', () => {
    expect(hrefOf('http://example.com/x', { ...POLICY, allowHttpLinks: true })).toBe('http://example.com/x')
    expect(hrefOf('http:example.com', { ...POLICY, allowHttpLinks: true })).toBeUndefined()
    expect(hrefOf('http://user@example.com/', { ...POLICY, allowHttpLinks: true })).toBeUndefined()
    expect(
      hrefOf('http://example.com/x', { ...POLICY, allowHttpLinks: 'yes' as unknown as boolean }),
    ).toBeUndefined()
  })

  it('never accepts a dangerous scheme through the policy', () => {
    const policy = {
      ...POLICY,
      linkSchemes: ['javascript', 'data', 'vbscript', 'blob', 'file', 'about', 'intent', 'x', 'Good-App'],
    }
    expect(hrefOf(`${SCRIPT_SCHEME}alert(1)`, policy)).toBeUndefined()
    expect(hrefOf('data:text/html,x', policy)).toBeUndefined()
    expect(hrefOf('vbscript:x', policy)).toBeUndefined()
    expect(hrefOf('blob:x', policy)).toBeUndefined()
    expect(hrefOf('file:///x', policy)).toBeUndefined()
    expect(hrefOf('about:blank', policy)).toBeUndefined()
    expect(hrefOf('intent:x', policy)).toBeUndefined()
    expect(hrefOf('x:y', policy)).toBeUndefined()
    expect(hrefOf('good-app:open', policy)).toBe('good-app:open')
  })
})

describe('image policy', () => {
  it.each([
    [PIXEL, PIXEL],
    ['DATA:IMAGE/PNG;BASE64,iVBORw0KGgo=', PIXEL],
    ['data:image/jpeg;base64,/9j/4AAQ', 'data:image/jpeg;base64,/9j/4AAQ'],
    ['data:image/gif;base64,R0lGODlh', 'data:image/gif;base64,R0lGODlh'],
    ['data:image/webp;base64,UklGRg==', 'data:image/webp;base64,UklGRg=='],
    ['data:image/avif;base64,AAAA', 'data:image/avif;base64,AAAA'],
    ['data:image/svg+xml;base64,PHN2Zy8+', 'data:image/svg+xml;base64,PHN2Zy8+'],
    [`${ASSET_ORIGIN}/a.png`, `${ASSET_ORIGIN}/a.png`],
    [`${ASSET_ORIGIN}/a b.png?x=1`, `${ASSET_ORIGIN}/a%20b.png?x=1`],
    ['HTTPS://ASSETS.EXAMPLE.COM/a.png', `${ASSET_ORIGIN}/a.png`],
    ['https://assets.example.com:443/a.png', `${ASSET_ORIGIN}/a.png`],
  ])('accepts %s', (input, expected) => {
    expect(srcOf(input)).toBe(expected)
  })

  it.each([
    ['https://example.org/tracker.gif'],
    ['https://assets.example.com.example.org/a.png'],
    ['https://assets.example.com@example.org/a.png'],
    ['https://user@assets.example.com/a.png'],
    ['https://assets.example.com:8443/a.png'],
    ['http://assets.example.com/a.png'],
    ['//assets.example.com/a.png'],
    ['https:assets.example.com/a.png'],
    ['https:/assets.example.com/a.png'],
    ['https:\\\\assets.example.com\\a.png'],
    ['/a.png'],
    ['a.png'],
    ['data:image/png,rawbytes'],
    ['data:image/png;base64'],
    ['data:image/png;base64,'],
    ['data:image/png;base64,abc'],
    ['data:image/png;base64,ab=c'],
    ['data:image/png;base64,a b='],
    ['data:image/png;base64,ab!='],
    ['data:image/png;charset=utf-8;base64,AAAA'],
    ['data:image/bmp;base64,AAAA'],
    ['data:image/svg+xml,<svg onload=alert(1)>'],
    ['data:image/svg+xml;utf8,<svg/>'],
    ['data:text/html;base64,AAAA'],
    ['data:;base64,AAAA'],
    ['data:image/png;base64,AAAA#fragment'],
    [`data:image/png;base64,${'A'.repeat(43696)}`],
    [`${['java', 'script:'].join('')}alert(1)`],
    ['blob:https://assets.example.com/1'],
    ['https://assets.example.com/a\tb.png'],
    [''],
  ])('rejects %j', (input) => {
    expect(srcOf(input)).toBeUndefined()
  })

  it('accepts a data image of exactly 32 KiB and rejects one byte more', () => {
    const exact = `data:image/png;base64,${'A'.repeat(43688)}AAA=`
    expect(srcOf(exact)).toBe(exact)
    expect(srcOf(`data:image/png;base64,${'A'.repeat(43692)}`)).toBeUndefined()
  })

  it('ignores asset origins that are not exact https origins', () => {
    const policy = {
      ...POLICY,
      assetOrigins: [
        'http://assets.example.com',
        'https://assets.example.com/',
        'https://*.example.com',
        "https://x';script-src",
        'assets.example.com',
      ],
    }
    expect(srcOf('https://assets.example.com/a.png', policy)).toBeUndefined()
    expect(srcOf('http://assets.example.com/a.png', policy)).toBeUndefined()
  })
})
