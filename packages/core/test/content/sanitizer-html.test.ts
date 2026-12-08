import { describe, expect, it } from 'vitest'
import { sanitizeContent } from '../../src/content/index.js'
import type { Removal } from '../../src/model/primitives.js'
import { PIXEL, POLICY, checkMarkup } from './helpers.js'

function clean(html: string): string {
  const out = sanitizeContent({ html, css: '' }, POLICY)
  expect(checkMarkup(out.html)).toEqual([])
  expect(sanitizeContent({ html: out.html, css: '' }, POLICY).html).toBe(out.html)
  return out.html
}

function removed(html: string): Removal[] {
  return sanitizeContent({ html, css: '' }, POLICY).removed.html
}

const ALLOWED =
  'a abbr article aside b blockquote br button caption cite code col colgroup dd del details div dl dt em ' +
  'figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q s section ' +
  'small span strong sub summary sup table tbody td tfoot th thead time tr u ul'

const DROPPED =
  'script style iframe object embed form input textarea select option svg math link meta base template slot ' +
  'video audio source track canvas noscript title frame frameset applet dialog portal'

const WITHOUT_CONTENT = new Set([
  'embed',
  'input',
  'link',
  'meta',
  'base',
  'source',
  'track',
  'frame',
  'frameset',
])
const TABLE_PARTS = new Set(['caption', 'col', 'colgroup', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr'])

describe('element allow-list', () => {
  for (const tag of ALLOWED.split(' ')) {
    if (TABLE_PARTS.has(tag) || ['img', 'br', 'hr', 'table'].includes(tag)) continue
    it(`keeps <${tag}>`, () => {
      const expected = tag === 'button' ? `<button type="button">x</button>` : `<${tag}>x</${tag}>`
      expect(clean(`<${tag}>x</${tag}>`)).toBe(expected)
    })
  }

  it('keeps void elements without an end tag', () => {
    expect(clean('a<br>b<hr>c')).toBe('a<br>b<hr>c')
    expect(clean(`<img src="${PIXEL}" alt="dot">`)).toBe(`<img src="${PIXEL}" alt="dot">`)
  })

  it('keeps a complete table', () => {
    const table =
      '<table><caption>c</caption><colgroup span="2"><col span="1"></colgroup><thead><tr><th scope="col">h</th></tr></thead>' +
      '<tbody><tr><td colspan="2" rowspan="1">d</td></tr></tbody><tfoot><tr><td>f</td></tr></tfoot></table>'
    expect(clean(table)).toBe(table)
  })

  for (const tag of DROPPED.split(' ')) {
    it(`removes <${tag}>`, () => {
      const out = clean(
        `<p>before</p><${tag} id="gone" src="https://example.org/x">inside<b>bold</b></${tag}><p>after</p>`,
      )
      expect(out).not.toContain('gone')
      expect(out).toContain('<p>before</p>')
      expect(out).toContain('after')
      if (!WITHOUT_CONTENT.has(tag)) expect(out).not.toContain('inside')
    })
  }

  it('removes unknown elements and keeps their children', () => {
    expect(clean('<center><font color="red">hello <b>world</b></font></center>')).toBe('hello <b>world</b>')
    expect(clean('<custom-card><p>kept</p></custom-card>')).toBe('<p>kept</p>')
    expect(removed('<custom-card>x</custom-card>')).toContainEqual({
      kind: 'element',
      name: 'custom-card',
      count: 1,
    })
  })

  it('removes foreign content entirely', () => {
    expect(clean('<svg><a href="https://example.com/">x</a><p>escaped</p></svg>')).toBe('<p>escaped</p>')
    expect(
      clean('<math><mi>x</mi><annotation-xml encoding="text/html"><b>b</b></annotation-xml></math>'),
    ).toBe('')
  })

  it('removes comments and doctype', () => {
    expect(clean('<!DOCTYPE html><!-- note --><p>x</p><!--[if IE]><script>1</script><![endif]-->')).toBe(
      '<p>x</p>',
    )
    expect(removed('<!-- a --><!-- b -->')).toEqual([{ kind: 'element', name: 'comment', count: 2 }])
  })

  it('escapes text and keeps character data intact', () => {
    expect(clean('1 &lt; 2 &amp; 3 &gt; 2 "quoted" &nbsp;')).toBe('1 &lt; 2 &amp; 3 &gt; 2 "quoted" &nbsp;')
  })

  it('preserves a leading line break in pre', () => {
    expect(clean('<pre>\n\nline</pre>')).toBe('<pre>\n\nline</pre>')
  })
})

describe('characters', () => {
  it('removes control characters from text and attribute values', () => {
    expect(clean('<p title="a&#1;b&#31;c&#9;d">x&#2;y&#27;z\ttab\nline</p>')).toBe(
      '<p title="abc\td">xyz\ttab\nline</p>',
    )
    expect(removed('<p title="a&#1;b">x&#2;y</p>')).toEqual([
      { kind: 'limit', name: 'control-characters', count: 2 },
    ])
  })

  it('cannot hide a reserved name behind a control character', () => {
    expect(clean('<p class="ayu&#1;mi-box ok" id="ayu&#8;mi-close">x</p>')).toBe('<p class="ok">x</p>')
    expect(clean('<b data-ayumi-action="clo&#1;se">x</b>')).toBe('<b data-ayumi-action="close">x</b>')
  })

  it('replaces unpaired surrogates and keeps valid pairs', () => {
    expect(clean('<p title="a\ud83db">x\ude00y\ud83d\ude00</p>')).toBe(
      '<p title="a\ufffdb">x\ufffdy\ud83d\ude00</p>',
    )
  })
})

describe('bounds', () => {
  it('drops elements nested deeper than 32 levels', () => {
    const out = clean('<div>'.repeat(40) + 'deep' + '</div>'.repeat(40))
    expect(out).toBe('<div>'.repeat(32) + '</div>'.repeat(32))
    expect(removed('<div>'.repeat(40) + 'deep')).toContainEqual({ kind: 'limit', name: 'depth', count: 1 })
  })

  it('keeps at most 2,000 nodes', () => {
    const out = clean('<i></i>'.repeat(2500))
    expect(out).toBe('<i></i>'.repeat(2000))
    expect(removed('<i></i>'.repeat(2500))).toContainEqual({ kind: 'limit', name: 'nodes', count: 500 })
  })

  it('survives extremely deep nesting without recursion', () => {
    const out = sanitizeContent({ html: '<b>'.repeat(60000), css: '' }, POLICY)
    expect(checkMarkup(out.html)).toEqual([])
  })

  it('keeps at most 400 style attributes and 400 links', () => {
    const styled = sanitizeContent({ html: '<i style="top:0"></i>'.repeat(450), css: '' }, POLICY)
    expect(styled.html.split('style=').length - 1).toBe(400)
    expect(styled.removed.html).toContainEqual({ kind: 'limit', name: 'style-attributes', count: 50 })
    const linked = sanitizeContent({ html: '<a href="tel:1">x</a>'.repeat(450), css: '' }, POLICY)
    expect(linked.html.split('href=').length - 1).toBe(400)
    expect(linked.removed.html).toContainEqual({ kind: 'limit', name: 'links', count: 50 })
  })
})

describe('global attributes', () => {
  it('keeps the listed global attributes', () => {
    const html =
      '<div class="a b" id="main" title="t" lang="ja" dir="rtl" hidden="" role="note" tabindex="0" aria-label="l" data-x-1="v">x</div>'
    expect(clean(html)).toBe(html)
  })

  it.each([
    ['<p role="Note Alert">x</p>', '<p>x</p>'],
    ['<p role="note alert">x</p>', '<p>x</p>'],
    ['<p tabindex="1">x</p>', '<p>x</p>'],
    ['<p tabindex="-1">x</p>', '<p tabindex="-1">x</p>'],
    ['<p dir="sideways">x</p>', '<p>x</p>'],
    ['<p DIR="RTL">x</p>', '<p dir="rtl">x</p>'],
    ['<p hidden="until-found">x</p>', '<p hidden="">x</p>'],
    ['<p lang="en US">x</p>', '<p>x</p>'],
    ['<p contenteditable="true" draggable="true" accesskey="x">x</p>', '<p>x</p>'],
    ['<p is="custom-p" slot="s" part="p" exportparts="p" nonce="n">x</p>', '<p>x</p>'],
    ['<p aria-describedby="d" aria-="x" aria-1="x">x</p>', '<p aria-describedby="d">x</p>'],
    ['<p data-="x" data-ok="1" data-UPPER="2" data-a_b="3">x</p>', '<p data-ok="1" data-upper="2">x</p>'],
    [`<p data-${'x'.repeat(41)}="1">x</p>`, '<p>x</p>'],
  ])('filters %s', (input, expected) => {
    expect(clean(input)).toBe(expected)
  })

  it('removes reserved class and id tokens', () => {
    expect(clean('<p class="ayumi-box keep AYUMI-close">x</p>')).toBe('<p class="keep">x</p>')
    expect(clean('<p class="ayumi-root">x</p>')).toBe('<p>x</p>')
    expect(clean('<p id="ayumi-close">x</p>')).toBe('<p>x</p>')
    expect(clean('<p id="Ayumi-Content">x</p>')).toBe('<p>x</p>')
    expect(clean('<p id="two words">x</p>')).toBe('<p>x</p>')
    expect(clean('<p id="ayumi">x</p>')).toBe('<p id="ayumi">x</p>')
  })

  it('keeps only the two documented reserved data attributes', () => {
    expect(clean('<b data-ayumi-action="close">x</b>')).toBe('<b data-ayumi-action="close">x</b>')
    expect(clean('<b data-ayumi-action="CLICK" data-ayumi-label="cta">x</b>')).toBe(
      '<b data-ayumi-action="click" data-ayumi-label="cta">x</b>',
    )
    expect(clean('<b data-ayumi-action="open">x</b>')).toBe('<b>x</b>')
    expect(clean(`<b data-ayumi-label="${'l'.repeat(65)}">x</b>`)).toBe('<b>x</b>')
    expect(clean(`<b data-ayumi-label="${'l'.repeat(64)}">x</b>`)).toBe(
      `<b data-ayumi-label="${'l'.repeat(64)}">x</b>`,
    )
    expect(clean('<b data-ayumi-s="1" data-ayumi-link="0" data-ayumi-anything="x">x</b>')).toBe('<b>x</b>')
  })

  it('removes every event handler attribute', () => {
    for (const name of [
      'onclick',
      'onerror',
      'onload',
      'onmouseover',
      'onfocus',
      'onanimationend',
      'on',
      'onx',
    ]) {
      expect(clean(`<p ${name}="alert(1)">x</p>`)).toBe('<p>x</p>')
    }
    expect(removed('<p onclick="x">x</p>')).toEqual([{ kind: 'attribute', name: 'onclick', count: 1 }])
  })

  it('filters style attributes through the declaration filter', () => {
    expect(clean('<p style="color: red; behavior: url(x.htc); top: 1px">x</p>')).toBe(
      '<p style="color:red;top:1px">x</p>',
    )
    expect(clean('<p style="background:url(https://example.org/t.gif)">x</p>')).toBe('<p>x</p>')
    expect(clean('<p style="">x</p>')).toBe('<p>x</p>')
  })
})

describe('element attributes', () => {
  it('filters links', () => {
    expect(clean('<a href="https://example.com/p?q=1#f" target="_blank">x</a>')).toBe(
      '<a href="https://example.com/p?q=1#f" target="_blank" rel="noopener noreferrer">x</a>',
    )
    expect(clean('<a href="https://example.com/" target="_blank" rel="opener">x</a>')).toBe(
      '<a href="https://example.com/" target="_blank" rel="noopener noreferrer">x</a>',
    )
    expect(clean('<a href="https://example.com/" target="_top" rel="nofollow opener prefetch">x</a>')).toBe(
      '<a href="https://example.com/" rel="nofollow">x</a>',
    )
    expect(
      clean('<a href="https://example.com/" target="_SELF" download="f" ping="https://example.org/">x</a>'),
    ).toBe('<a href="https://example.com/" target="_self">x</a>')
    expect(clean('<a name="n" href="">x</a>')).toBe('<a>x</a>')
  })

  it('filters images', () => {
    expect(clean(`<img src="${PIXEL}" alt="a" width="10" height="20" loading="lazy" decoding="async">`)).toBe(
      `<img src="${PIXEL}" alt="a" width="10" height="20" loading="lazy" decoding="async">`,
    )
    expect(
      clean(
        `<img src="${PIXEL}" width="10px" height="-1" loading="auto" srcset="x 2x" usemap="#m" crossorigin>`,
      ),
    ).toBe(`<img src="${PIXEL}">`)
    expect(clean('<p>a<img alt="no source">b</p>')).toBe('<p>ab</p>')
    expect(clean('<p>a<img src="https://example.org/t.gif">b</p>')).toBe('<p>ab</p>')
    expect(removed('<img src="https://example.org/t.gif">')).toEqual([{ kind: 'url', name: 'src', count: 1 }])
  })

  it('forces the button type', () => {
    expect(clean('<button type="submit" disabled formaction="https://example.org/">x</button>')).toBe(
      '<button type="button" disabled="">x</button>',
    )
    expect(clean('<button>x</button>')).toBe('<button type="button">x</button>')
  })

  it('filters table, list, time and details attributes', () => {
    expect(
      clean(
        '<table><tbody><tr><td colspan="2" rowspan="x" scope="ROW" bgcolor="red">x</td></tr></tbody></table>',
      ),
    ).toBe('<table><tbody><tr><td colspan="2" scope="row">x</td></tr></tbody></table>')
    expect(clean('<ol start="-3" reversed type="A"><li value="7">x</li></ol>')).toBe(
      '<ol start="-3" reversed="" type="A"><li value="7">x</li></ol>',
    )
    expect(clean('<ol start="1e3" type="disc"><li value="x">x</li></ol>')).toBe('<ol><li>x</li></ol>')
    expect(clean('<time datetime="2026-01-02">x</time>')).toBe('<time datetime="2026-01-02">x</time>')
    expect(clean('<details open ontoggle="x()"><summary>s</summary>d</details>')).toBe(
      '<details open=""><summary>s</summary>d</details>',
    )
    expect(
      clean('<p colspan="2" datetime="x" href="https://example.com/" src="x" type="button" open>x</p>'),
    ).toBe('<p>x</p>')
  })
})

describe('removal report', () => {
  it('aggregates by kind and name and never carries author text', () => {
    const out = sanitizeContent(
      {
        html:
          '<script>1</script><script>2</script><p onclick="a" onclick="b" secret-token-value="x">x</p>' +
          `<${'x'.repeat(90)}>y</${'x'.repeat(90)}><p ${'y'.repeat(90)}="1">z</p><p weird$name="1">w</p>`,
        css: '',
      },
      POLICY,
    )
    expect(out.removed.html).toContainEqual({ kind: 'element', name: 'script', count: 2 })
    expect(out.removed.html).toContainEqual({ kind: 'element', name: 'unknown', count: 1 })
    expect(out.removed.html).toContainEqual({ kind: 'attribute', name: 'other', count: 2 })
    for (const entry of out.removed.html) {
      expect(entry.name.length).toBeLessThanOrEqual(80)
      expect(entry.name).toMatch(/^[a-z0-9@#-]+$/)
    }
  })

  it('reports nothing for clean content', () => {
    const out = sanitizeContent({ html: '<p class="x">ok</p>', css: 'p{color:red}' }, POLICY)
    expect(out.removed).toEqual({ html: [], css: [] })
  })

  it('tolerates input that is not a string', () => {
    const out = sanitizeContent({ html: 5 as unknown as string, css: null as unknown as string }, POLICY)
    expect(out.html).toBe('')
    expect(out.css).toBe('')
  })
})
