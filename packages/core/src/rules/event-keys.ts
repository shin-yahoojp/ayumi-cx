import type { Definition, Rule } from '../model/index.js'
import { eventKeyOf } from './evaluate.js'
import type { SegmentRules } from './targeting.js'

export const MAX_LIVE_EVENT_KEYS = 40

function collect(rule: Rule, keys: Set<string>): void {
  const pending: Rule[] = [rule]
  while (pending.length > 0) {
    const current = pending.pop()
    if (current === undefined) break
    if (current.kind === 'group') pending.push(...current.children)
    else if (current.kind === 'event_count' || current.kind === 'last_event')
      keys.add(eventKeyOf(current.event))
  }
}

export function referencedEventKeys(definition: Definition, segmentRules: SegmentRules): string[] {
  const keys = new Set<string>()
  if (definition.targeting.rule !== undefined) collect(definition.targeting.rule, keys)
  for (const id of [...definition.targeting.segments.include, ...definition.targeting.segments.exclude]) {
    const rule = Object.hasOwn(segmentRules, id) ? segmentRules[id] : undefined
    if (rule !== undefined && rule !== null) collect(rule, keys)
  }
  if (definition.goal !== undefined) keys.add(eventKeyOf(definition.goal.event))
  return [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}
