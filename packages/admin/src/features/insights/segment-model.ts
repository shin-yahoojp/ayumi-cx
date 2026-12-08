import { campaignIdSchema, segmentCreateRequestSchema, type Rule, type RuleGroup } from '@ayumi-cx/core'
import { isApiError } from '../../api/index.js'

export const segmentKeys = {
  all: ['segments'] as const,
  list: (search: string, cursor: string | null) => ['segments', 'list', search, cursor] as const,
  detail: (id: string) => ['segments', 'detail', id] as const,
  eventNames: ['event-names'] as const,
  settings: ['settings'] as const,
}

export interface SegmentForm {
  name: string
  description: string
  rule: RuleGroup
}

export type SegmentField = 'name' | 'description' | 'rule'

export interface FormProblems {
  fields: Partial<Record<SegmentField, string>>
  other: string[]
}

export function segmentBody(form: SegmentForm): { name: string; description?: string; rule: RuleGroup } {
  const description = form.description.trim()
  return {
    name: form.name.trim(),
    ...(description.length > 0 ? { description } : {}),
    rule: form.rule,
  }
}

function fieldOf(path: string): SegmentField | null {
  const head = path.split(/[.[]/, 1)[0]
  return head === 'name' || head === 'description' || head === 'rule' ? head : null
}

export function problemsFrom(entries: readonly { path: string; message: string }[]): FormProblems {
  const problems: FormProblems = { fields: {}, other: [] }
  for (const entry of entries) {
    const field = fieldOf(entry.path)
    if (field === null) problems.other.push(entry.message)
    else problems.fields[field] ??= entry.message
  }
  return problems
}

export function localProblems(form: SegmentForm): FormProblems | null {
  const result = segmentCreateRequestSchema.safeParse(segmentBody(form))
  if (result.success) return null
  return problemsFrom(
    result.error.issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message })),
  )
}

export function profileKeysOf(rule: Rule, found: Set<string> = new Set()): Set<string> {
  if (rule.kind === 'group') {
    for (const child of rule.children) profileKeysOf(child, found)
  } else if (rule.kind === 'profile' && rule.key.length > 0) {
    found.add(rule.key)
  }
  return found
}

export function campaignsInUse(error: unknown): string[] {
  if (!isApiError(error, 'segment_in_use')) return []
  return error.details
    .map((detail) => detail.message)
    .filter((message) => campaignIdSchema.safeParse(message).success)
}

export interface RuleOutline {
  op: RuleGroup['op']
  kinds: Exclude<Rule['kind'], 'group'>[]
}

export function ruleOutline(group: RuleGroup): RuleOutline {
  const kinds = new Set<Exclude<Rule['kind'], 'group'>>()
  const visit = (rule: Rule) => {
    if (rule.kind === 'group') rule.children.forEach(visit)
    else kinds.add(rule.kind)
  }
  group.children.forEach(visit)
  return { op: group.op, kinds: [...kinds] }
}
