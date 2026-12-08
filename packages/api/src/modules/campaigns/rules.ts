import { PrivacyError, hashedValue, isPiiKey } from '@ayumi-cx/core'
import type { Condition, Definition, Operand, Rule, RuleGroup } from '@ayumi-cx/core'
import { validationFailed } from '../../kernel/http/errors.js'
import type { ModuleDeps } from '../deps.js'

type ProfileCondition = Extract<Condition, { kind: 'profile' }>

function isHashed(operand: Operand): operand is { hashed: string } {
  return typeof operand === 'object'
}

async function hashOperand(deps: ModuleDeps, key: string, operand: Operand, path: string): Promise<Operand> {
  if (isHashed(operand)) return operand
  try {
    return await hashedValue(deps.secrets.keys, key, operand)
  } catch (error) {
    if (error instanceof PrivacyError) throw validationFailed(path, 'cannot be pseudonymized')
    throw error
  }
}

async function pseudonymizeCondition(
  deps: ModuleDeps,
  condition: ProfileCondition,
  path: string,
): Promise<ProfileCondition> {
  const pii = { piiKeys: deps.config.piiKeys, plainKeys: deps.config.piiPlainKeys }
  const { value } = condition
  if (value === undefined || !isPiiKey(condition.key, pii)) return condition
  if (!Array.isArray(value)) {
    return { ...condition, value: await hashOperand(deps, condition.key, value, `${path}.value`) }
  }
  const hashed: Operand[] = []
  for (const [index, operand] of value.entries()) {
    hashed.push(await hashOperand(deps, condition.key, operand, `${path}.value.${String(index)}`))
  }
  return { ...condition, value: hashed }
}

async function pseudonymize(deps: ModuleDeps, rule: Rule, path: string): Promise<Rule> {
  if (rule.kind === 'profile') return pseudonymizeCondition(deps, rule, path)
  if (rule.kind !== 'group') return rule
  const children: Rule[] = []
  for (const [index, child] of rule.children.entries()) {
    children.push(await pseudonymize(deps, child, `${path}.children.${String(index)}`))
  }
  return { ...rule, children }
}

export async function pseudonymizeRule(deps: ModuleDeps, rule: RuleGroup, path: string): Promise<RuleGroup> {
  const result = await pseudonymize(deps, rule, path)
  if (result.kind !== 'group') throw new TypeError('a rule group stays a rule group')
  return result
}

function collectRuleNames(rule: Rule, into: Set<string>): void {
  if (rule.kind === 'group') {
    for (const child of rule.children) collectRuleNames(child, into)
    return
  }
  if (rule.kind !== 'event_count' && rule.kind !== 'last_event') return
  if (rule.event.type === 'custom' && rule.event.name !== undefined) into.add(rule.event.name)
}

export function ruleEventNames(rule: RuleGroup): string[] {
  const names = new Set<string>()
  collectRuleNames(rule, names)
  return [...names].sort()
}

export function definitionEventNames(
  definition: Pick<Definition, 'targeting' | 'trigger' | 'goal'>,
): string[] {
  const names = new Set<string>()
  if (definition.targeting.rule !== undefined) collectRuleNames(definition.targeting.rule, names)
  if (definition.trigger.type === 'event') names.add(definition.trigger.name)
  const goal = definition.goal?.event
  if (goal?.type === 'custom' && goal.name !== undefined) names.add(goal.name)
  return [...names].sort()
}

export async function registerReferencedNames(deps: ModuleDeps, names: readonly string[]): Promise<void> {
  if (names.length === 0) return
  await deps.repositories.eventNames.register(names, 'referenced')
}
