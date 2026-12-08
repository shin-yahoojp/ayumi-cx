import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { definitionHash, experimentSignature, segmentSnapshot } from '../../src/campaigns/index.js'
import { canonicalJson } from '../../src/conventions/index.js'
import type { Definition, RuleGroup } from '../../src/model/index.js'
import {
  SEGMENT_A,
  SEGMENT_B,
  VARIANT_A,
  VARIANT_B,
  VARIANT_C,
  andGroup,
  makeContent,
  makeDefinition,
  makeTargeting,
  makeVariant,
  reverseKeys,
} from './helpers.js'

const goldRule = andGroup({ kind: 'profile', key: 'tier', operator: 'eq', value: 'gold' })
const silverRule = andGroup({ kind: 'profile', key: 'tier', operator: 'eq', value: 'silver' })
const withSegments = makeDefinition({
  targeting: makeTargeting({ segments: { include: [SEGMENT_A], includeMode: 'any', exclude: [SEGMENT_B] } }),
})
const rules = { [SEGMENT_A]: goldRule, [SEGMENT_B]: silverRule }

function change(mutate: (definition: Definition) => void, base: Definition = makeDefinition()): Definition {
  const copy = structuredClone(base)
  mutate(copy)
  return copy
}

describe('experimentSignature', () => {
  const base = makeDefinition({ goal: { event: { type: 'custom', name: 'purchase' }, window: '7d' } })
  const signature = experimentSignature(base)

  it('is the ordered list of id, allocation and enabled plus the goal', () => {
    expect(JSON.parse(signature)).toEqual({
      goal: { event: { name: 'purchase', type: 'custom' }, window: '7d' },
      variants: [
        [VARIANT_A, 4000, true],
        [VARIANT_B, 4000, true],
      ],
    })
    expect(JSON.parse(experimentSignature(makeDefinition()))).toMatchObject({ goal: null })
  })

  it('is stable under key order', () => {
    expect(experimentSignature(reverseKeys(base))).toBe(signature)
  })

  it.each([
    ['an allocation', (d: Definition) => void (d.variants[0]!.allocation = 4001)],
    ['an enabled flag', (d: Definition) => void (d.variants[1]!.enabled = false)],
    ['a variant id', (d: Definition) => void (d.variants[1]!.id = VARIANT_C)],
    ['the order of the variants', (d: Definition) => void d.variants.reverse()],
    ['an added variant', (d: Definition) => void d.variants.push(makeVariant(VARIANT_C, { allocation: 0 }))],
    ['a removed variant', (d: Definition) => void d.variants.pop()],
    ['the goal window', (d: Definition) => void (d.goal!.window = '30d')],
    ['the goal event', (d: Definition) => void (d.goal!.event = { type: 'custom', name: 'signup' })],
    ['a removed goal', (d: Definition) => void (d.goal = undefined)],
  ])('changes with %s', (_name, mutate) => {
    expect(experimentSignature(change(mutate, base))).not.toBe(signature)
  })

  it.each([
    ['a variant name', (d: Definition) => void (d.variants[0]!.name = 'Renamed')],
    ['the content', (d: Definition) => void (d.variants[0]!.content = makeContent({ html: '<p>Other</p>' }))],
    ['the priority', (d: Definition) => void (d.priority = 900)],
    ['the coexistence', (d: Definition) => void (d.coexistence = 'parallel')],
    ['the targeting', (d: Definition) => void (d.targeting.audience = 'identified')],
    ['the schedule', (d: Definition) => void (d.schedule = { startAt: '2026-04-01T00:00:00.000Z' })],
    ['the trigger', (d: Definition) => void (d.trigger = { type: 'dwell', seconds: 5 })],
    [
      'the frequency',
      (d: Definition) => void (d.frequency = { maxImpressionsTotal: 3, stopAfterConversion: true }),
    ],
  ])('does not change with %s', (_name, mutate) => {
    expect(experimentSignature(change(mutate, base))).toBe(signature)
  })
})

describe('definitionHash', () => {
  it('is the SHA-256 of the canonical JSON of the definition and the referenced segment rules', async () => {
    const expected = createHash('sha256')
      .update(
        canonicalJson({
          definition: withSegments,
          segments: { [SEGMENT_A]: goldRule, [SEGMENT_B]: silverRule },
        }),
      )
      .digest('hex')
    expect(await definitionHash(withSegments, rules)).toBe(expected)
    expect(expected).toMatch(/^[0-9a-f]{64}$/)
  })

  it('is stable under key order of the definition and of the rules', async () => {
    const hash = await definitionHash(withSegments, rules)
    expect(await definitionHash(reverseKeys(withSegments), reverseKeys(rules))).toBe(hash)
    expect(
      await definitionHash(structuredClone(withSegments), { [SEGMENT_B]: silverRule, [SEGMENT_A]: goldRule }),
    ).toBe(hash)
  })

  it('treats an absent optional field and its default alike', async () => {
    const explicit = change((d) => {
      d.targeting.rule = { kind: 'group', op: 'and', not: undefined, children: [] }
    })
    const implicit = change((d) => {
      d.targeting.rule = { kind: 'group', op: 'and', children: [] }
    })
    expect(await definitionHash(explicit, {})).toBe(await definitionHash(implicit, {}))
  })

  it.each([
    ['the priority', (d: Definition) => void (d.priority = 501)],
    ['the coexistence', (d: Definition) => void (d.coexistence = 'parallel')],
    ['the platforms', (d: Definition) => void (d.targeting.platforms = ['web', 'ios'])],
    ['the audience', (d: Definition) => void (d.targeting.audience = 'anonymous')],
    ['the device types', (d: Definition) => void (d.targeting.deviceTypes = ['mobile'])],
    ['the include mode', (d: Definition) => void (d.targeting.segments.includeMode = 'all')],
    ['the inline rule', (d: Definition) => void (d.targeting.rule = silverRule)],
    [
      'a page rule',
      (d: Definition) =>
        void d.targeting.pages.include.push({ field: 'path', operator: 'glob', value: '/a/*' }),
    ],
    ['the schedule', (d: Definition) => void (d.schedule = { endAt: '2026-05-01T00:00:00.000Z' })],
    ['the trigger', (d: Definition) => void (d.trigger = { type: 'scroll', percent: 50 })],
    ['the frequency', (d: Definition) => void (d.frequency.maxImpressionsPerDay = 2)],
    ['the goal', (d: Definition) => void (d.goal = { event: { type: 'page_view' }, window: '1d' })],
    ['a variant name', (d: Definition) => void (d.variants[0]!.name = 'Renamed')],
    ['an allocation', (d: Definition) => void (d.variants[0]!.allocation = 3999)],
    ['an enabled flag', (d: Definition) => void (d.variants[0]!.enabled = false)],
    ['the markup', (d: Definition) => void (d.variants[1]!.content.html = '<p>Other</p>')],
    ['the stylesheet', (d: Definition) => void (d.variants[1]!.content.css = 'p{color:#654321}')],
    ['the layout', (d: Definition) => void (d.variants[1]!.content.layout.position = 'top')],
    ['the label', (d: Definition) => void (d.variants[1]!.content.label = 'Offer')],
    ['the order of the variants', (d: Definition) => void d.variants.reverse()],
  ])('changes with %s', async (_name, mutate) => {
    const before = await definitionHash(withSegments, rules)
    expect(await definitionHash(change(mutate, withSegments), rules)).not.toBe(before)
  })

  it('changes when the rule of a referenced segment changes', async () => {
    const before = await definitionHash(withSegments, rules)
    expect(await definitionHash(withSegments, { ...rules, [SEGMENT_A]: silverRule })).not.toBe(before)
    expect(await definitionHash(withSegments, { ...rules, [SEGMENT_B]: goldRule })).not.toBe(before)
    const negated: RuleGroup = { ...goldRule, not: true }
    expect(await definitionHash(withSegments, { ...rules, [SEGMENT_A]: negated })).not.toBe(before)
  })

  it('changes when a referenced segment no longer exists, and treats null and absent alike', async () => {
    const before = await definitionHash(withSegments, rules)
    const missing = await definitionHash(withSegments, { [SEGMENT_A]: goldRule })
    expect(missing).not.toBe(before)
    expect(await definitionHash(withSegments, { [SEGMENT_A]: goldRule, [SEGMENT_B]: null })).toBe(missing)
    expect(await definitionHash(withSegments, { [SEGMENT_A]: goldRule, [SEGMENT_B]: undefined })).toBe(
      missing,
    )
  })

  it('ignores segments that the targeting does not reference', async () => {
    const unreferenced = 'seg_01jd000000000000000000000z'
    const before = await definitionHash(withSegments, rules)
    expect(await definitionHash(withSegments, { ...rules, [unreferenced]: goldRule })).toBe(before)
    const plain = makeDefinition()
    expect(await definitionHash(plain, rules)).toBe(await definitionHash(plain, {}))
  })

  it('distinguishes a segment that is included from one that is excluded', async () => {
    const swapped = change((d) => {
      d.targeting.segments = { include: [SEGMENT_B], includeMode: 'any', exclude: [SEGMENT_A] }
    }, withSegments)
    expect(await definitionHash(swapped, rules)).not.toBe(await definitionHash(withSegments, rules))
  })

  it('lists exactly the referenced segments in the snapshot', () => {
    const snapshot = segmentSnapshot(withSegments, { [SEGMENT_A]: goldRule, extra: silverRule })
    expect(Object.keys(snapshot).sort()).toEqual([SEGMENT_A, SEGMENT_B])
    expect(snapshot[SEGMENT_A]).toEqual(goldRule)
    expect(snapshot[SEGMENT_B]).toBeNull()
    expect(Object.getPrototypeOf(snapshot)).toBeNull()
  })

  it('refuses a definition or a segment rule that is not valid', async () => {
    const unknownField = { ...makeDefinition(), extra: true } as unknown as Definition
    await expect(definitionHash(unknownField, {})).rejects.toThrow(TypeError)
    const overAllocated = change((d) => void (d.variants[0]!.allocation = 9000))
    await expect(definitionHash(overAllocated, {})).rejects.toThrow(TypeError)
    const badRule = { kind: 'group', op: 'xor', children: [] } as unknown as RuleGroup
    await expect(definitionHash(withSegments, { ...rules, [SEGMENT_A]: badRule })).rejects.toThrow(TypeError)
    await expect(definitionHash(null as unknown as Definition, {})).rejects.toThrow(TypeError)
  })
})
