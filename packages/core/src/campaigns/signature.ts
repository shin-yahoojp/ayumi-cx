import { canonicalJson } from '../conventions/index.js'
import { sha256Hex } from '../crypto/index.js'
import type { Definition, RuleGroup } from '../model/index.js'
import { createSafeMap, definitionSchema, isForbiddenKey, ruleGroupSchema } from '../model/index.js'
import type { SegmentRules } from '../rules/index.js'

export function experimentSignature(definition: Pick<Definition, 'variants' | 'goal'>): string {
  return canonicalJson({
    goal: definition.goal ?? null,
    variants: definition.variants.map((variant) => [variant.id, variant.allocation, variant.enabled]),
  })
}

function referencedSegments(definition: Definition): string[] {
  const { include, exclude } = definition.targeting.segments
  return [...new Set([...include, ...exclude])]
}

export function frozenRule(segmentRules: SegmentRules, id: string): RuleGroup | null {
  if (isForbiddenKey(id)) throw new TypeError('a segment id is not valid')
  const rule = Object.hasOwn(segmentRules, id) ? segmentRules[id] : undefined
  if (rule === undefined || rule === null) return null
  const parsed = ruleGroupSchema.safeParse(rule)
  if (!parsed.success) throw new TypeError('a segment rule is not valid')
  return parsed.data
}

export function segmentSnapshot(
  definition: Definition,
  segmentRules: SegmentRules,
): Record<string, RuleGroup | null> {
  const segments = createSafeMap<RuleGroup | null>()
  for (const id of referencedSegments(definition)) segments[id] = frozenRule(segmentRules, id)
  return segments
}

export async function definitionHash(definition: Definition, segmentRules: SegmentRules): Promise<string> {
  const parsed = definitionSchema.safeParse(definition)
  if (!parsed.success) throw new TypeError('the definition is not valid')
  const segments = segmentSnapshot(parsed.data, segmentRules)
  return sha256Hex(canonicalJson({ definition: parsed.data, segments }))
}
