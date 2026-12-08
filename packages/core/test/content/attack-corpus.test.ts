import { describe, expect, it } from 'vitest'
import {
  compileContent,
  renderAppContent,
  renderPreviewDocument,
  renderWebContent,
  sanitizeContent,
} from '../../src/content/index.js'
import type { ProfileProperties } from '../../src/model/primitives.js'
import { ATTACK_CORPUS, HOSTILE_PROFILE_VALUES } from './attack-corpus.js'
import {
  LAYOUT,
  POLICY,
  allElements,
  hasBidiOverride,
  hasControlOrSpace,
  withoutControlsAndSpaces,
  attributeOf,
  checkMarkup,
  checkStylesheet,
  parseBody,
  parseDocument,
  textOf,
} from './helpers.js'

const PROFILE_KEYS = ['name', 'url', 'image', 'color', 'cls', 'id', 'x', 'tag', 'attr', 'other']

function profileOf(value: string): ProfileProperties {
  const profile: ProfileProperties = Object.create(null) as ProfileProperties
  for (const key of PROFILE_KEYS) profile[key] = value
  return profile
}

function scriptsOf(document: string): string[] {
  return allElements(parseDocument(document))
    .filter((element) => element.tagName === 'script')
    .map((element) => textOf(element))
}

function expectNoHandlers(document: string): void {
  for (const element of allElements(parseDocument(document))) {
    for (const attr of element.attrs) {
      expect(attr.name.startsWith('on'), `${element.tagName} ${attr.name}`).toBe(false)
      if (attr.name === 'href' || attr.name === 'src') {
        expect(withoutControlsAndSpaces(attr.value).toLowerCase()).not.toMatch(/^(javascript|vbscript):/)
      }
    }
  }
}

describe('attack corpus', () => {
  it('holds at least 200 distinct payloads', () => {
    const distinct = new Set(ATTACK_CORPUS.map((attack) => `${attack.html}\u0000${attack.css}`))
    expect(distinct.size).toBe(ATTACK_CORPUS.length)
    expect(distinct.size).toBeGreaterThanOrEqual(200)
  })

  it('sanitizes every payload to allowed markup and stylesheet', () => {
    for (const attack of ATTACK_CORPUS) {
      const out = sanitizeContent(attack, POLICY)
      expect(checkMarkup(out.html), attack.html).toEqual([])
      expect(checkStylesheet(out.css), attack.css).toEqual([])
      const again = sanitizeContent({ html: out.html, css: out.css }, POLICY)
      expect(again.html, attack.html).toBe(out.html)
      expect(again.css, attack.css).toBe(out.css)
      expect(again.removed, attack.html + attack.css).toEqual({ html: [], css: [] })
      for (const entry of [...out.removed.html, ...out.removed.css]) {
        expect(entry.name).toMatch(/^[a-z0-9@#-]{1,80}$/)
      }
    }
  })

  it('leaves nothing executable in the sanitized tree', () => {
    for (const attack of ATTACK_CORPUS) {
      const out = sanitizeContent(attack, POLICY)
      for (const element of allElements(parseBody(out.html))) {
        expect([
          'script',
          'style',
          'iframe',
          'object',
          'embed',
          'form',
          'svg',
          'math',
          'template',
          'link',
          'meta',
          'base',
        ]).not.toContain(element.tagName)
        for (const attr of element.attrs) expect(attr.name.startsWith('on')).toBe(false)
      }
    }
  })

  it('renders every payload into safe web content, app documents and previews', () => {
    const profile = profileOf('Ada')
    for (const attack of ATTACK_CORPUS) {
      const content = { ...attack, layout: LAYOUT, label: 'Offer' }
      const compiled = compileContent(content, POLICY)
      const web = renderWebContent(compiled, profile)
      const app = renderAppContent(compiled, profile)
      if (!web.ok || !app.ok) throw new Error(`render failed for ${attack.html}`)
      expect(checkMarkup(web.content.html, { delivered: 'web' }), attack.html).toEqual([])
      expect(checkStylesheet(web.content.css), attack.css + attack.html).toEqual([])
      expect(web.content.html).not.toContain('style=')
      expect(scriptsOf(app.content.document), attack.html + attack.css).toHaveLength(1)
      expectNoHandlers(app.content.document)
      const preview = renderPreviewDocument(content, profile, POLICY)
      expect(scriptsOf(preview), attack.html + attack.css).toHaveLength(0)
      expectNoHandlers(preview)
    }
  })

  it('treats hostile profile values as text', () => {
    const content = {
      html:
        '<p title="{{ profile.name }}" aria-label="x {{ profile.name }} y">Hello {{ profile.name }}!</p>' +
        '<img src="data:image/png;base64,AAAA" alt="{{ profile.name }}"><a href="https://example.com/">{{ profile.name }}</a>',
      css: 'p{color:red}',
      layout: LAYOUT,
    }
    const compiled = compileContent(content, POLICY)
    for (const value of HOSTILE_PROFILE_VALUES) {
      const web = renderWebContent(compiled, profileOf(value))
      const app = renderAppContent(compiled, profileOf(value))
      if (!web.ok || !app.ok) throw new Error('render failed')
      expect(checkMarkup(web.content.html, { delivered: 'web' }), value).toEqual([])
      const elements = allElements(parseBody(web.content.html))
      expect(elements.map((element) => element.tagName).sort()).toEqual(['a', 'img', 'p'])
      const paragraph = elements.find((element) => element.tagName === 'p')
      const shown = attributeOf(paragraph!, 'title') ?? ''
      expect(hasControlOrSpace(shown.replaceAll(' ', '')) || hasBidiOverride(shown), value).toBe(false)
      expect(shown.length).toBeLessThanOrEqual(256)
      expect(textOf(paragraph!)).toBe(`Hello ${shown}!`)
      expect(scriptsOf(app.content.document)).toHaveLength(1)
      expectNoHandlers(app.content.document)
      const preview = renderPreviewDocument(content, profileOf(value), POLICY)
      expect(scriptsOf(preview)).toHaveLength(0)
      expectNoHandlers(preview)
    }
  })
})
