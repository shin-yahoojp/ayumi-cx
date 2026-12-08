import { describe, expect, it, vi } from 'vitest'
import { isPublishable, isSavable, validateDefinition } from '../../src/campaigns/index.js'
import type * as ContentModule from '../../src/content/index.js'
import type { ContentPolicy, Definition, Platform } from '../../src/model/index.js'
import { VARIANT_A, VARIANT_B, makeContent, makeDefinition, makeTargeting, makeVariant } from './helpers.js'

const OVERSIZED_MARKER = 'stub-oversized'
const stubBound = vi.hoisted(() => ({ web: 0, app: 0 }))

vi.mock('../../src/content/index.js', async (importOriginal) => {
  const original = await importOriginal<typeof ContentModule>()
  return {
    ...original,
    compileContent: (...args: Parameters<typeof original.compileContent>) => {
      const compiled = original.compileContent(...args)
      if (!args[0].html.includes(OVERSIZED_MARKER)) return compiled
      return { ...compiled, maxSerializedBytes: { ...stubBound } }
    },
  }
})

const POLICY: ContentPolicy = { assetOrigins: [], linkSchemes: [], allowHttpLinks: false }
const BUDGET = 262_144

function definition(platforms: Platform[], enabled = true): Definition {
  return makeDefinition({
    targeting: makeTargeting({ platforms }),
    variants: [
      makeVariant(VARIANT_A, {
        enabled,
        content: makeContent({ html: `<p class="${OVERSIZED_MARKER}">x</p>` }),
      }),
      makeVariant(VARIANT_B),
    ],
  })
}

function budgetProblems(value: Definition) {
  return validateDefinition(value, POLICY).problems.filter((problem) => problem.code === 'content_too_large')
}

describe('validateDefinition: the response budget', () => {
  it('blocks publishing when the rendered web content could exceed one decision response', () => {
    stubBound.web = BUDGET + 1
    stubBound.app = BUDGET
    const validation = validateDefinition(definition(['web', 'ios']), POLICY)
    expect(validation.problems).toEqual([
      {
        path: 'definition.variants.0.content.html',
        code: 'content_too_large',
        message: 'the rendered message could exceed the size of one decision response',
        blocks: 'publish',
      },
    ])
    expect(isPublishable(validation)).toBe(false)
    expect(isSavable(validation)).toBe(true)
    expect(budgetProblems(definition(['ios', 'android']))).toEqual([])
  })

  it('checks the app content only for app platforms', () => {
    stubBound.web = BUDGET
    stubBound.app = BUDGET + 1
    expect(budgetProblems(definition(['web']))).toEqual([])
    for (const platform of ['ios', 'android'] as const) {
      expect(budgetProblems(definition([platform]))).toHaveLength(1)
    }
  })

  it('accepts a bound equal to the budget and ignores disabled variants', () => {
    stubBound.web = BUDGET
    stubBound.app = BUDGET
    expect(budgetProblems(definition(['web', 'ios']))).toEqual([])
    stubBound.web = BUDGET + 1
    stubBound.app = BUDGET + 1
    expect(budgetProblems(definition(['web', 'ios'], false))).toEqual([])
  })
})
