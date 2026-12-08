import { z } from 'zod'
import { eventTypeSchema } from './events.js'
import { MAX_PROFILE_PROPERTY_UNITS } from './limits.js'
import { hashedValueSchema, platformSchema } from './primitives.js'
import { customEventNameSchema, countSchema, numberValueSchema, propertyKeySchema } from './values.js'

export const MAX_RULE_DEPTH = 4
export const MAX_RULE_CONDITIONS = 50
export const MAX_RULE_GROUPS = 100
export const MAX_LIST_OPERANDS = 50
export const MAX_EVENT_WINDOW_DAYS = 30
export const MAX_SEEN_WINDOW_DAYS = 3650

export const VALUE_OPERATORS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'in',
  'not_in',
  'exists',
  'not_exists',
] as const
export const valueOperatorSchema = z.enum(VALUE_OPERATORS)
export type ValueOperator = z.infer<typeof valueOperatorSchema>

export const NUMERIC_OPERATORS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte'] as const
export const numericOperatorSchema = z.enum(NUMERIC_OPERATORS)
export type NumericOperator = z.infer<typeof numericOperatorSchema>

export const recencyOperatorSchema = z.enum(['within_days', 'not_within_days'])
export type RecencyOperator = z.infer<typeof recencyOperatorSchema>

export const eventSelectorSchema = z
  .strictObject({ type: eventTypeSchema, name: customEventNameSchema.optional() })
  .refine((selector) => (selector.type === 'custom') === (selector.name !== undefined), {
    error: 'a name is required for custom events and not allowed for any other type',
    path: ['name'],
  })
export type EventSelector = z.infer<typeof eventSelectorSchema>

export const operandSchema = z.union([
  z.string().max(MAX_PROFILE_PROPERTY_UNITS),
  numberValueSchema,
  z.boolean(),
  hashedValueSchema,
])
export type Operand = z.infer<typeof operandSchema>

const LIST_OPERATORS: readonly ValueOperator[] = ['in', 'not_in']
const PRESENCE_OPERATORS: readonly ValueOperator[] = ['exists', 'not_exists']

function operandProblem(operator: ValueOperator, value: Operand | Operand[] | undefined): string | null {
  if (PRESENCE_OPERATORS.includes(operator)) {
    return value === undefined ? null : 'this operator takes no value'
  }
  if (LIST_OPERATORS.includes(operator)) {
    return Array.isArray(value) && value.length > 0 ? null : 'this operator needs a list of 1-50 values'
  }
  return value !== undefined && !Array.isArray(value) ? null : 'this operator needs a single value'
}

const profileConditionSchema = z
  .strictObject({
    kind: z.literal('profile'),
    key: propertyKeySchema,
    operator: valueOperatorSchema,
    value: z.union([operandSchema, z.array(operandSchema).max(MAX_LIST_OPERANDS)]).optional(),
  })
  .check((ctx) => {
    const problem = operandProblem(ctx.value.operator, ctx.value.value)
    if (problem === null) return
    ctx.issues.push({ code: 'custom', message: problem, input: ctx.value, path: ['value'] })
  })

const eventWindowSchema = z.int().min(1).max(MAX_EVENT_WINDOW_DAYS)
const seenWindowSchema = z.int().min(1).max(MAX_SEEN_WINDOW_DAYS)

export const conditionSchema = z.discriminatedUnion('kind', [
  profileConditionSchema,
  z.strictObject({
    kind: z.literal('event_count'),
    event: eventSelectorSchema,
    operator: numericOperatorSchema,
    value: countSchema,
    withinDays: eventWindowSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('last_event'),
    event: eventSelectorSchema,
    operator: recencyOperatorSchema,
    value: eventWindowSchema,
  }),
  z.strictObject({ kind: z.literal('first_seen'), operator: recencyOperatorSchema, value: seenWindowSchema }),
  z.strictObject({ kind: z.literal('last_seen'), operator: recencyOperatorSchema, value: seenWindowSchema }),
  z.strictObject({ kind: z.literal('session_count'), operator: numericOperatorSchema, value: countSchema }),
  z.strictObject({ kind: z.literal('identity'), value: z.enum(['anonymous', 'identified']) }),
  z.strictObject({
    kind: z.literal('platform'),
    value: z.array(platformSchema).max(platformSchema.options.length),
  }),
])
export type Condition = z.infer<typeof conditionSchema>

export interface RuleGroup {
  kind: 'group'
  op: 'and' | 'or'
  not?: boolean | undefined
  children: Rule[]
}
export type Rule = RuleGroup | Condition

function groupSchemaOf(child: z.ZodType<Rule>) {
  return z.strictObject({
    kind: z.literal('group'),
    op: z.enum(['and', 'or']),
    not: z.boolean().optional(),
    children: z.array(child).max(MAX_RULE_CONDITIONS),
  })
}

function nestedGroupSchema(levels: number): ReturnType<typeof groupSchemaOf> {
  if (levels <= 1) return groupSchemaOf(conditionSchema)
  return groupSchemaOf(z.discriminatedUnion('kind', [conditionSchema, nestedGroupSchema(levels - 1)]))
}

export function countConditions(rule: Rule): number {
  if (rule.kind !== 'group') return 1
  return rule.children.reduce((total, child) => total + countConditions(child), 0)
}

export function countGroups(rule: Rule): number {
  if (rule.kind !== 'group') return 0
  return rule.children.reduce((total, child) => total + countGroups(child), 1)
}

// The schema is built to a fixed depth instead of recursively, so that the nesting of an input can never exhaust the stack.
export const ruleGroupSchema: z.ZodType<RuleGroup> = nestedGroupSchema(MAX_RULE_DEPTH)
  .refine((group) => countConditions(group) <= MAX_RULE_CONDITIONS, {
    error: `a rule holds at most ${MAX_RULE_CONDITIONS} conditions`,
  })
  .refine((group) => countGroups(group) <= MAX_RULE_GROUPS, {
    error: `a rule holds at most ${MAX_RULE_GROUPS} groups`,
  })

export const ruleSchema: z.ZodType<Rule> = z.union([ruleGroupSchema, conditionSchema])
