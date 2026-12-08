import { describe, expect, it } from 'vitest'
import {
  compileContent,
  renderAppContent,
  renderWebContent,
  sanitizeContent,
} from '../../src/content/index.js'
import {
  LAYOUT,
  POLICY,
  allElements,
  checkMarkup,
  checkStylesheet,
  parseDocument,
  seededRandom,
} from './helpers.js'

const JS = ['java', 'script:'].join('')

const HTML_FRAGMENTS = [
  '<script>',
  '</script>',
  '<style>',
  '</style>',
  '<svg>',
  '</svg>',
  '<math>',
  '<mtext>',
  '<mglyph>',
  '<annotation-xml encoding="text/html">',
  '<foreignObject>',
  '<template>',
  '</template>',
  '<noscript>',
  '<table>',
  '<tr>',
  '<td>',
  '</table>',
  '<caption>',
  '<select>',
  '<option>',
  '<form>',
  '</form>',
  '<p>',
  '</p>',
  '<a href="',
  `${JS}alert(1)`,
  'https://example.com/',
  'https://assets.example.com/a.png',
  'data:image/png;base64,AAAA',
  'data:text/html,',
  '//example.org/',
  '">',
  "'>",
  '<img src="',
  '<img src=x onerror=alert(1)>',
  ' onclick="alert(1)"',
  ' style="',
  'background:url(https://example.org/t.gif);',
  'color:red;',
  'position:fixed;',
  '<b>',
  '</b>',
  '<i>',
  '<div>',
  '</div>',
  '<div id="ayumi-close" class="ayumi-box">',
  '<button>',
  '</button>',
  '<details><summary>',
  '<pre>\n',
  '<li>',
  '<ul>',
  '<h1>',
  '<marquee>',
  '<custom-tag>',
  '<!--',
  '-->',
  '<![CDATA[',
  ']]>',
  '<!DOCTYPE html>',
  '<?php',
  '&lt;',
  '&#x3c;',
  '&amp;',
  '&colon;',
  '&',
  '<',
  '>',
  '"',
  "'",
  '`',
  '=',
  '/',
  '\\',
  '\u0000',
  '\t',
  '\n',
  ' ',
  '‮',
  '\ud83d',
  '{{ profile.name }}',
  '{{ profile.name | default: "x" }}',
  '{{',
  '}}',
  'text',
  ' ',
  '<plaintext>',
  '<xmp>',
  '<textarea>',
  '<title>',
  '<iframe srcdoc="',
  '<base href="https://example.org/">',
  '<a target="_blank" href="https://example.com/">',
  '<span data-ayumi-action="close" data-ayumi-label="x">',
  '<span data-ayumi-s="1">',
  ' title="',
  ' aria-label="',
  '<nobr>',
  '<frameset>',
]

const CSS_FRAGMENTS = [
  'p',
  '*',
  '.x',
  '#y',
  '#ayumi-close',
  ':host',
  ':root',
  ':has(',
  ':not(',
  ':is(',
  ':hover',
  '::before',
  'html',
  'body',
  '[href^="',
  '[data-ayumi-s]',
  '{',
  '}',
  '(',
  ')',
  '[',
  ']',
  ';',
  ':',
  ',',
  '>',
  '+',
  '~',
  '!important',
  'color:red',
  'color',
  'background',
  'content',
  'position:fixed',
  'width:expression(alert(1))',
  'behavior:url(x)',
  'url(',
  'url("',
  'URL(',
  'u\\72l(',
  'https://example.org/t.gif',
  'https://assets.example.com/a.png',
  'data:image/png;base64,AAAA',
  `${JS}alert(1)`,
  '@import',
  '@media',
  '@media screen',
  '@supports',
  '@keyframes',
  '@font-face',
  '@',
  'screen',
  'and',
  'not',
  '(min-width:1px)',
  '(display:grid)',
  'from',
  'to',
  '50%',
  '"',
  "'",
  '\\',
  '\\3c ',
  '\\\n',
  '/*',
  '*/',
  '<!--',
  '-->',
  '</style>',
  '<script>',
  '<',
  '\u0000',
  '\n',
  ' ',
  '\t',
  'var(--x)',
  'var(--ayumi-x)',
  '--x',
  '--ayumi-x',
  'calc(',
  'attr(',
  'rgb(',
  'image-set(',
  '1px',
  '1e3',
  '-',
  '+1',
  '.5',
  '#fff',
  '100%',
  '2n+1',
  'ayumi-in',
  '日本語',
  '😀',
  '{{ profile.name }}',
]

const SELECTORS = [
  'p',
  '.x',
  '#y',
  'a:hover',
  'li:nth-child(2n+1)',
  'div > p',
  'p::before',
  '*',
  'a[href^="https"]',
  ':host',
  'html',
  '#ayumi-close',
  'p:has(a)',
  'p:not(.x)',
]
const PROPERTIES = [
  'color',
  'background',
  'background-image',
  'content',
  'width',
  'position',
  'transform',
  '--x',
  '--ayumi-x',
  'behavior',
  'font-family',
  'animation',
  'grid-template-columns',
  'list-style',
]
const VALUES = [
  'red',
  '#fff',
  '1px',
  '100%',
  'fixed',
  '"text"',
  "'it'",
  'calc(1px + 2%)',
  'var(--x, 1px)',
  'rgb(0 0 0 / 50%)',
  'url(https://assets.example.com/a.png)',
  'url("data:image/png;base64,AAAA")',
  'url(https://example.org/t.gif)',
  'linear-gradient(red, blue)',
  'translate(1px, 2px)',
  'attr(data-x)',
  'repeat(2, 1fr)',
  '[a] 1fr [b]',
  'expression(alert(1))',
  'image-set("x" 1x)',
  '!important',
  'ayumi-in',
  '2147483647',
]

function pick(random: () => number, items: readonly string[]): string {
  return items[Math.floor(random() * items.length)] ?? ''
}

function assemble(random: () => number, fragments: readonly string[], maxParts: number): string {
  const count = 1 + Math.floor(random() * maxParts)
  let out = ''
  for (let i = 0; i < count; i += 1) out += pick(random, fragments)
  return out
}

function inject(random: () => number, text: string, fragments: readonly string[]): string {
  let out = text
  const count = Math.floor(random() * 3)
  for (let i = 0; i < count; i += 1) {
    const at = Math.floor(random() * (out.length + 1))
    out = out.slice(0, at) + pick(random, fragments) + out.slice(at)
  }
  return out
}

function declarations(random: () => number): string {
  const count = 1 + Math.floor(random() * 4)
  const parts: string[] = []
  for (let i = 0; i < count; i += 1) {
    let value = pick(random, VALUES)
    if (random() < 0.3) value += ` ${pick(random, VALUES)}`
    parts.push(`${pick(random, PROPERTIES)}:${value}`)
  }
  return parts.join(random() < 0.8 ? ';' : ' ; ')
}

function structuredCss(random: () => number): string {
  const count = 1 + Math.floor(random() * 4)
  let out = ''
  for (let i = 0; i < count; i += 1) {
    let selector = pick(random, SELECTORS)
    if (random() < 0.3) selector += `${pick(random, [', ', ' ', '>', '+'])}${pick(random, SELECTORS)}`
    let rule = `${selector}{${declarations(random)}}`
    const wrap = random()
    if (wrap < 0.15) rule = `@media screen and (min-width:600px){${rule}}`
    else if (wrap < 0.25) rule = `@supports (display:grid){${rule}}`
    else if (wrap < 0.35) rule = `@keyframes k${i}{from{${declarations(random)}}to{${declarations(random)}}}`
    out += rule
  }
  return inject(random, out, CSS_FRAGMENTS)
}

function fuzzCss(random: () => number): string {
  return random() < 0.7 ? structuredCss(random) : assemble(random, CSS_FRAGMENTS, 24)
}

function fuzzHtml(random: () => number): string {
  const base = assemble(random, HTML_FRAGMENTS, 24)
  if (random() < 0.6) return base
  const styled = `<p style="${inject(random, declarations(random), CSS_FRAGMENTS).replaceAll('"', '&quot;')}">x</p>`
  return random() < 0.5 ? styled + base : base + styled
}

describe('deterministic fuzz', () => {
  it('holds every invariant for 3,000 assembled inputs', () => {
    const random = seededRandom(20261204)
    let unstable = 0
    let keptMarkup = 0
    let keptStyles = 0
    for (let round = 0; round < 3000; round += 1) {
      const html = fuzzHtml(random)
      const css = fuzzCss(random)
      const label = JSON.stringify({ html, css })
      const out = sanitizeContent({ html, css }, POLICY)
      expect(checkMarkup(out.html), label).toEqual([])
      expect(checkStylesheet(out.css), label).toEqual([])
      expect(out.css.includes('<') || out.css.includes('\\'), label).toBe(false)
      const again = sanitizeContent({ html: out.html, css: out.css }, POLICY)
      expect(again.html, label).toBe(out.html)
      expect(again.css, label).toBe(out.css)
      if (out.html !== '') keptMarkup += 1
      if (out.css !== '') keptStyles += 1
      const limits = [...out.removed.html, ...out.removed.css].filter(
        (entry) => entry.name === 'unstable-markup',
      )
      unstable += limits.length
      for (const entry of [...out.removed.html, ...out.removed.css])
        expect(entry.name, label).toMatch(/^[a-z0-9@#-]{1,80}$/)
    }
    expect(unstable).toBeLessThan(30)
    expect(keptMarkup).toBeGreaterThan(1500)
    expect(keptStyles).toBeGreaterThan(1000)
  }, 120_000)

  it('renders 500 assembled inputs into documents with exactly one script', () => {
    const random = seededRandom(7)
    for (let round = 0; round < 500; round += 1) {
      const html = fuzzHtml(random)
      const css = fuzzCss(random)
      const label = JSON.stringify({ html, css })
      const compiled = compileContent({ html, css, layout: LAYOUT }, POLICY)
      const profile = { name: '"><script>alert(1)</script>' }
      const web = renderWebContent(compiled, profile)
      const app = renderAppContent(compiled, profile)
      if (!web.ok || !app.ok) throw new Error(label)
      expect(checkMarkup(web.content.html, { delivered: 'web' }), label).toEqual([])
      expect(checkStylesheet(web.content.css), label).toEqual([])
      const elements = allElements(parseDocument(app.content.document))
      expect(
        elements.filter((element) => element.tagName === 'script'),
        label,
      ).toHaveLength(1)
      expect(
        elements.filter((element) => element.tagName === 'template'),
        label,
      ).toHaveLength(1)
      expect(
        elements.some((element) => element.attrs.some((attr) => attr.name.startsWith('on'))),
        label,
      ).toBe(false)
    }
  }, 120_000)
})
