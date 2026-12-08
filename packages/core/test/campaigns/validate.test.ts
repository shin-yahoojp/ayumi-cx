import { describe, expect, it } from 'vitest'
import { isPublishable, isSavable, validateDefinition } from '../../src/campaigns/index.js'
import type { ContentPolicy, Definition } from '../../src/model/index.js'
import { VARIANT_A, VARIANT_B, makeContent, makeDefinition, makeTargeting, makeVariant } from './helpers.js'

const POLICY: ContentPolicy = {
  assetOrigins: ['https://assets.example.com'],
  linkSchemes: ['exampleapp'],
  allowHttpLinks: false,
}

function withHtml(html: string, overrides: Partial<Definition> = {}): Definition {
  return makeDefinition({
    variants: [makeVariant(VARIANT_A, { content: makeContent({ html }) }), makeVariant(VARIANT_B)],
    ...overrides,
  })
}

function codes(definition: Definition): string[] {
  return validateDefinition(definition, POLICY).problems.map((problem) => problem.code)
}

describe('validateDefinition', () => {
  it('accepts a definition that can be published', () => {
    const validation = validateDefinition(makeDefinition(), POLICY)
    expect(validation).toEqual({ problems: [], requiredVariables: [] })
    expect(isPublishable(validation)).toBe(true)
    expect(isSavable(validation)).toBe(true)
  })

  it('needs an enabled variant with an allocation above zero to publish', () => {
    const cases: Definition[] = [
      makeDefinition({
        variants: [makeVariant(VARIANT_A, { enabled: false }), makeVariant(VARIANT_B, { enabled: false })],
      }),
      makeDefinition({
        variants: [makeVariant(VARIANT_A, { allocation: 0 }), makeVariant(VARIANT_B, { enabled: false })],
      }),
    ]
    for (const definition of cases) {
      const validation = validateDefinition(definition, POLICY)
      expect(validation.problems).toEqual([
        {
          path: 'definition.variants',
          code: 'not_publishable',
          message: 'at least one enabled variant needs an allocation greater than zero',
          blocks: 'publish',
        },
      ])
      expect(isPublishable(validation)).toBe(false)
      expect(isSavable(validation)).toBe(true)
    }
    const oneArm = makeDefinition({
      variants: [makeVariant(VARIANT_A, { allocation: 1 }), makeVariant(VARIANT_B, { enabled: false })],
    })
    expect(codes(oneArm)).toEqual([])
  })

  it('allows a scroll trigger only for campaigns that target the web alone', () => {
    const trigger: Definition['trigger'] = { type: 'scroll', percent: 50 }
    expect(codes(makeDefinition({ trigger }))).toEqual([])
    for (const platforms of [['web', 'ios'], ['android'], ['ios', 'android', 'web']] as const) {
      const definition = makeDefinition({ trigger, targeting: makeTargeting({ platforms: [...platforms] }) })
      const validation = validateDefinition(definition, POLICY)
      expect(validation.problems).toEqual([
        {
          path: 'definition.trigger',
          code: 'scroll_requires_web',
          message: 'a scroll trigger works only when the campaign targets the web platform alone',
          blocks: 'publish',
        },
      ])
      expect(isSavable(validation)).toBe(true)
    }
    const dwell = makeDefinition({
      trigger: { type: 'dwell', seconds: 5 },
      targeting: makeTargeting({ platforms: ['ios'] }),
    })
    expect(codes(dwell)).toEqual([])
  })

  it('allows relative links only for campaigns that target the web alone', () => {
    const html = '<p><a href="/offers/spring">See the offer</a></p>'
    expect(codes(withHtml(html))).toEqual([])
    const mixed = withHtml(html, { targeting: makeTargeting({ platforms: ['web', 'android'] }) })
    const validation = validateDefinition(mixed, POLICY)
    expect(validation.problems).toEqual([
      {
        path: 'definition.variants.0.content.html',
        code: 'relative_links_require_web',
        message: 'relative links work only when the campaign targets the web platform alone',
        blocks: 'publish',
      },
    ])
    const absolute = withHtml('<p><a href="https://shop.example.com/offers">See the offer</a></p>', {
      targeting: makeTargeting({ platforms: ['web', 'android'] }),
    })
    expect(codes(absolute)).toEqual([])
  })

  it('checks relative links in disabled variants too', () => {
    const definition = makeDefinition({
      targeting: makeTargeting({ platforms: ['ios'] }),
      variants: [
        makeVariant(VARIANT_A),
        makeVariant(VARIANT_B, { enabled: false, content: makeContent({ html: '<a href="more">More</a>' }) }),
      ],
    })
    expect(validateDefinition(definition, POLICY).problems).toMatchObject([
      { path: 'definition.variants.1.content.html', code: 'relative_links_require_web' },
    ])
  })

  it('reports template problems as problems that block saving', () => {
    const definition = makeDefinition({
      variants: [
        makeVariant(VARIANT_A, {
          content: makeContent({
            html: '<p>Hello {{ profile.name </p>',
            css: 'p{color:{{ profile.color }}}',
          }),
        }),
        makeVariant(VARIANT_B, {
          content: makeContent({ html: '<a href="https://shop.example.com/{{ profile.id }}">Open</a>' }),
        }),
      ],
    })
    const validation = validateDefinition(definition, POLICY)
    expect(validation.problems).toEqual([
      {
        path: 'definition.variants.0.content.html',
        code: 'invalid_variable_syntax',
        message: 'a template variable is malformed (text)',
        blocks: 'save',
      },
      {
        path: 'definition.variants.0.content.css',
        code: 'variable_not_allowed_here',
        message: 'a template variable is only allowed in text and in title, alt and aria-label (css)',
        blocks: 'save',
      },
      {
        path: 'definition.variants.1.content.html',
        code: 'variable_not_allowed_here',
        message:
          'a template variable is only allowed in text and in title, alt and aria-label (attribute:href)',
        blocks: 'save',
      },
    ])
    expect(isSavable(validation)).toBe(false)
    expect(isPublishable(validation)).toBe(false)
  })

  it('never repeats author text in a problem', () => {
    const secret = 'Zx9Qv7Lm2'
    const definition = withHtml(`<p data-${secret}="{{ profile.a }}">{{ ${secret} }}</p>`)
    const validation = validateDefinition(definition, POLICY)
    expect(validation.problems.length).toBeGreaterThan(0)
    expect(JSON.stringify(validation.problems)).not.toContain(secret)
  })

  it('returns the variables without a default that the enabled variants need', () => {
    const definition = makeDefinition({
      variants: [
        makeVariant(VARIANT_A, {
          content: makeContent({
            html: '<p title="{{ profile.title }}">{{ profile.name }} {{ profile.city | default: "there" }}</p>',
          }),
        }),
        makeVariant(VARIANT_B, {
          content: makeContent({ html: '<p>{{ profile.name }} {{ profile.plan }}</p>' }),
        }),
      ],
    })
    expect(validateDefinition(definition, POLICY)).toEqual({
      problems: [],
      requiredVariables: ['name', 'plan', 'title'],
    })
    const oneDisabled = structuredClone(definition)
    oneDisabled.variants[1]!.enabled = false
    expect(validateDefinition(oneDisabled, POLICY).requiredVariables).toEqual(['name', 'title'])
  })

  it('refuses content that is too large after sanitizing', () => {
    const html = `<p>${'é'.repeat(40_000)}</p>`
    const css = 'p{color:#123456;background-color:#abcdef;border-color:#fedcba}'.repeat(1_000)
    expect(html.length).toBeLessThan(262_144)
    const definition = makeDefinition({
      variants: [makeVariant(VARIANT_A, { content: makeContent({ html, css }) }), makeVariant(VARIANT_B)],
    })
    const validation = validateDefinition(definition, POLICY)
    expect(validation.problems).toEqual([
      {
        path: 'definition.variants.0.content.html',
        code: 'content_too_large',
        message: 'the content is too large after sanitizing',
        blocks: 'save',
      },
      {
        path: 'definition.variants.0.content.css',
        code: 'content_too_large',
        message: 'the content is too large after sanitizing',
        blocks: 'save',
      },
    ])
  })

  it('accepts content just inside the limits after sanitizing', () => {
    const html = `<p>${'a'.repeat(65_536 - 7)}</p>`
    expect(codes(withHtml(html))).toEqual([])
    expect(codes(withHtml(`<p>${'a'.repeat(65_536 - 6)}</p>`))).toEqual(['content_too_large'])
  })

  it('lets quote-heavy content of the largest sanitized size publish on every platform', () => {
    const html = `<p>${'"'.repeat(65_536 - 7)}</p>`
    const css = `p{font-family:'${'"'.repeat(32_768 - 18)}'}`
    const definition = makeDefinition({
      targeting: makeTargeting({ platforms: ['web', 'ios', 'android'] }),
      variants: [makeVariant(VARIANT_A, { content: makeContent({ html, css }) }), makeVariant(VARIANT_B)],
    })
    expect(codes(definition)).toEqual([])
  })

  it('reports a definition that does not satisfy the schema, without echoing input', () => {
    const marker = 'Zx9Qv7Lm2'
    const broken = {
      ...makeDefinition(),
      priority: 2000,
      [marker]: marker,
      coexistence: marker,
      variants: [makeVariant(VARIANT_A, { allocation: 7000 }), makeVariant(VARIANT_B, { allocation: 7000 })],
    } as unknown as Definition
    const validation = validateDefinition(broken, POLICY)
    expect(validation.requiredVariables).toEqual([])
    expect(
      validation.problems.every((problem) => problem.code === 'invalid' && problem.blocks === 'save'),
    ).toBe(true)
    expect(validation.problems.map((problem) => problem.path).sort()).toEqual([
      'definition',
      'definition.coexistence',
      'definition.priority',
      'definition.variants',
    ])
    expect(validation.problems.find((problem) => problem.path === 'definition.variants')?.message).toBe(
      'the allocations of all variants sum to at most 10000 basis points',
    )
    expect(JSON.stringify(validation)).not.toContain(marker)
    expect(isSavable(validation)).toBe(false)
  })

  it('reports a modal layout without an exit that the frame owns', () => {
    const layout = {
      position: 'center',
      backdrop: true,
      dismissOnBackdrop: false,
      closeButton: false,
    } as const
    const definition = makeDefinition({
      variants: [makeVariant(VARIANT_A, { content: makeContent({ layout }) }), makeVariant(VARIANT_B)],
    })
    const validation = validateDefinition(definition, POLICY)
    expect(validation.problems).toEqual([
      {
        path: 'definition.variants.0.content.layout.closeButton',
        code: 'invalid',
        message: 'a modal message needs the close button or dismissal on the backdrop',
        blocks: 'save',
      },
    ])
  })

  it('handles input that is not a definition at all', () => {
    for (const input of [null, undefined, 'text', 42, []]) {
      const validation = validateDefinition(input as unknown as Definition, POLICY)
      expect(validation.problems).toHaveLength(1)
      expect(validation.problems[0]).toMatchObject({ path: 'definition', code: 'invalid', blocks: 'save' })
    }
  })

  it('caps the number of problems', () => {
    const nested = {
      kind: 'group',
      op: 'and',
      children: Array.from({ length: 300 }, () => ({ kind: 'nope' })),
    }
    const broken = {
      ...makeDefinition(),
      targeting: { ...makeTargeting(), rule: nested },
    } as unknown as Definition
    expect(validateDefinition(broken, POLICY).problems.length).toBeLessThanOrEqual(200)
  })

  it('refuses a content policy that is not valid', () => {
    expect(() => validateDefinition(makeDefinition(), {} as ContentPolicy)).toThrow(TypeError)
    expect(() => validateDefinition(makeDefinition(), null as unknown as ContentPolicy)).toThrow(TypeError)
  })

  it('does not change the definition it was given', () => {
    const definition = withHtml('<p onclick="x()">{{ profile.name }}</p><script>1</script>')
    const before = JSON.stringify(definition)
    validateDefinition(definition, POLICY)
    expect(JSON.stringify(definition)).toBe(before)
  })
})
