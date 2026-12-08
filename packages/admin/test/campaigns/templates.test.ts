import {
  compileContent,
  contentSchema,
  findTemplateProblems,
  renderAppContent,
  sanitizeContent,
  type ContentPolicy,
} from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { campaignMessages } from '../../src/features/campaigns/messages.js'
import { STARTER_TEMPLATES, starterContent } from '../../src/features/campaigns/templates.js'

const POLICY: ContentPolicy = { assetOrigins: [], linkSchemes: [], allowHttpLinks: false }
const LANGUAGES = ['en', 'ja'] as const

const CASES = STARTER_TEMPLATES.flatMap((template) =>
  LANGUAGES.map((language) => [template, language] as const),
)

describe('starter templates', () => {
  it('offers twelve templates, each named in both languages', () => {
    expect(STARTER_TEMPLATES).toHaveLength(12)
    for (const language of LANGUAGES) {
      for (const template of STARTER_TEMPLATES) {
        expect(campaignMessages[language][`starter_${template}`]).not.toBe('')
      }
    }
  })

  it.each(CASES)(
    '%s (%s) is removed from nothing by the sanitizer and has no template problems',
    (template, language) => {
      const { html, css } = starterContent(template, campaignMessages[language])
      const sanitized = sanitizeContent({ html, css }, POLICY)
      expect(sanitized.removed.html).toEqual([])
      expect(sanitized.removed.css).toEqual([])
      expect(findTemplateProblems({ html, css })).toEqual([])
    },
  )

  it.each(CASES)('%s (%s) compiles with its recommended layout', (template, language) => {
    const content = starterContent(template, campaignMessages[language])
    expect(contentSchema.safeParse({ ...content, label: 'Sample' }).success).toBe(true)
    const compiled = compileContent({ ...content, label: 'Sample' }, POLICY)
    expect(renderAppContent(compiled, {}).ok).toBe(true)
  })

  it('gives each call its own copy of the layout and leaves no modal without a way out', () => {
    for (const template of STARTER_TEMPLATES) {
      const first = starterContent(template, campaignMessages.en)
      expect(first.layout.backdrop ? first.layout.closeButton || first.layout.dismissOnBackdrop : true).toBe(
        true,
      )
      first.layout.position = 'top'
      first.layout.closeButton = !first.layout.closeButton
      expect(starterContent(template, campaignMessages.en).layout).not.toEqual(first.layout)
    }
  })
})

describe('template gallery copy', () => {
  it('describes every template in both languages', () => {
    for (const language of LANGUAGES) {
      for (const template of STARTER_TEMPLATES) {
        expect(campaignMessages[language][`starterUse_${template}`]).not.toBe('')
      }
    }
  })
})
