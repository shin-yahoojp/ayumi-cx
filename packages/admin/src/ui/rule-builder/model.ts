import {
  MAX_LIST_OPERANDS,
  MAX_RULE_CONDITIONS,
  MAX_RULE_DEPTH,
  MAX_RULE_GROUPS,
  REASON_RESERVED_NAME,
  countConditions,
  countGroups,
  customEventNameSchema,
  propertyKeySchema,
  ruleGroupSchema,
  type Condition,
  type EventSelector,
  type Operand,
  type Rule,
  type RuleGroup,
  type ValueOperator,
} from '@ayumi-cx/core'

export const CONDITION_KINDS = [
  'profile',
  'event_count',
  'last_event',
  'first_seen',
  'last_seen',
  'session_count',
  'identity',
  'platform',
] as const satisfies readonly Condition['kind'][]
export type ConditionKind = (typeof CONDITION_KINDS)[number]

export type RulePath = readonly number[]

export const LIST_OPERATORS: readonly ValueOperator[] = ['in', 'not_in']
export const PRESENCE_OPERATORS: readonly ValueOperator[] = ['exists', 'not_exists']

export function emptyGroup(): RuleGroup {
  return { kind: 'group', op: 'and', children: [] }
}

export function defaultCondition(kind: ConditionKind): Condition {
  switch (kind) {
    case 'profile':
      return { kind, key: '', operator: 'eq', value: '' }
    case 'event_count':
      return { kind, event: { type: 'page_view' }, operator: 'gte', value: 1 }
    case 'last_event':
      return { kind, event: { type: 'page_view' }, operator: 'within_days', value: 7 }
    case 'first_seen':
      return { kind, operator: 'within_days', value: 30 }
    case 'last_seen':
      return { kind, operator: 'not_within_days', value: 30 }
    case 'session_count':
      return { kind, operator: 'gte', value: 1 }
    case 'identity':
      return { kind, value: 'identified' }
    case 'platform':
      return { kind, value: ['web'] }
  }
}

export function pathKey(path: RulePath): string {
  return path.join('.')
}

export function ruleAt(root: RuleGroup, path: RulePath): Rule | undefined {
  let current: Rule = root
  for (const index of path) {
    if (current.kind !== 'group') return undefined
    const child: Rule | undefined = current.children[index]
    if (!child) return undefined
    current = child
  }
  return current
}

export function depthOfPath(path: RulePath): number {
  return path.length + 1
}

export function updateAt(root: RuleGroup, path: RulePath, update: (rule: Rule) => Rule): RuleGroup {
  if (path.length === 0) {
    const next = update(root)
    return next.kind === 'group' ? next : root
  }
  const [index, ...rest] = path
  if (index === undefined) return root
  const child = root.children[index]
  if (!child) return root
  const nextChild =
    rest.length === 0 ? update(child) : child.kind === 'group' ? updateAt(child, rest, update) : child
  return {
    ...root,
    children: root.children.map((entry, position) => (position === index ? nextChild : entry)),
  }
}

export function removeAt(root: RuleGroup, path: RulePath): RuleGroup {
  const parentPath = path.slice(0, -1)
  const index = path[path.length - 1]
  if (index === undefined) return root
  return updateAt(root, parentPath, (parent) =>
    parent.kind === 'group'
      ? { ...parent, children: parent.children.filter((_, position) => position !== index) }
      : parent,
  )
}

export function appendChild(root: RuleGroup, groupPath: RulePath, child: Rule): RuleGroup {
  return updateAt(root, groupPath, (group) =>
    group.kind === 'group' ? { ...group, children: [...group.children, child] } : group,
  )
}

export interface RuleCapacity {
  conditions: number
  canAddCondition: boolean
  groups: number
  canAddGroup: boolean
}

export function capacityOf(root: RuleGroup): RuleCapacity {
  const conditions = countConditions(root)
  const groups = countGroups(root)
  return {
    conditions,
    canAddCondition: conditions < MAX_RULE_CONDITIONS,
    groups,
    canAddGroup: groups < MAX_RULE_GROUPS,
  }
}

export function canAddChild(group: RuleGroup): boolean {
  return group.children.length < MAX_RULE_CONDITIONS
}

export function canAddGroupAt(groupPath: RulePath): boolean {
  return depthOfPath(groupPath) < MAX_RULE_DEPTH
}

export function withKind(condition: Condition, kind: ConditionKind): Condition {
  return condition.kind === kind ? condition : defaultCondition(kind)
}

export function selectorWithType(selector: EventSelector, type: EventSelector['type']): EventSelector {
  if (type === selector.type) return selector
  return type === 'custom' ? { type, name: '' } : { type }
}

export function operandsForOperator(
  operator: ValueOperator,
  current: Operand | Operand[] | undefined,
): Operand | Operand[] | undefined {
  if (PRESENCE_OPERATORS.includes(operator)) return undefined
  if (LIST_OPERATORS.includes(operator)) {
    if (Array.isArray(current)) return current.slice(0, MAX_LIST_OPERANDS)
    return current === undefined || current === '' ? [] : [current]
  }
  if (Array.isArray(current)) return current[0] ?? ''
  return current ?? ''
}

export type ConditionProblem =
  | 'key_missing'
  | 'key_invalid'
  | 'event_name_missing'
  | 'event_name_invalid'
  | 'event_name_reserved'
  | 'list_empty'
  | 'list_too_long'
  | 'value_missing'
  | 'platform_empty'

export function conditionProblems(condition: Condition): ConditionProblem[] {
  const problems: ConditionProblem[] = []
  if (condition.kind === 'profile') {
    if (condition.key.length === 0) problems.push('key_missing')
    else if (!propertyKeySchema.safeParse(condition.key).success) problems.push('key_invalid')
    if (LIST_OPERATORS.includes(condition.operator)) {
      const list = Array.isArray(condition.value) ? condition.value : []
      if (list.length === 0) problems.push('list_empty')
      if (list.length > MAX_LIST_OPERANDS) problems.push('list_too_long')
    } else if (!PRESENCE_OPERATORS.includes(condition.operator) && condition.value === undefined) {
      problems.push('value_missing')
    }
  }
  if (
    (condition.kind === 'event_count' || condition.kind === 'last_event') &&
    condition.event.type === 'custom'
  ) {
    const name = condition.event.name ?? ''
    const parsed = customEventNameSchema.safeParse(name)
    if (name.length === 0) problems.push('event_name_missing')
    else if (!parsed.success) {
      const reserved = parsed.error.issues.some(
        (issue) => issue.code === 'custom' && issue.params?.['reason'] === REASON_RESERVED_NAME,
      )
      problems.push(reserved ? 'event_name_reserved' : 'event_name_invalid')
    }
  }
  if (condition.kind === 'platform' && condition.value.length === 0) problems.push('platform_empty')
  return problems
}

export interface RuleValidation {
  valid: boolean
  invalidPaths: ReadonlySet<string>
}

function rulePathOf(issuePath: readonly PropertyKey[]): string {
  const indexes: number[] = []
  for (let position = 0; position + 1 < issuePath.length; position += 2) {
    if (issuePath[position] !== 'children') break
    const index = issuePath[position + 1]
    if (typeof index !== 'number') break
    indexes.push(index)
  }
  return pathKey(indexes)
}

export function validateRuleGroup(group: RuleGroup): RuleValidation {
  const result = ruleGroupSchema.safeParse(group)
  if (result.success) return { valid: true, invalidPaths: new Set() }
  return { valid: false, invalidPaths: new Set(result.error.issues.map((issue) => rulePathOf(issue.path))) }
}
