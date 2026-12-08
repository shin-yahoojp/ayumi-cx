import { definitionSchema, findTemplateProblems, sanitizeContent, validateDefinition } from '@ayumi-cx/core'
import type {
  Definition,
  DefinitionInput,
  ErrorDetail,
  SanitizationReport,
  Variant,
  VariantInput,
} from '@ayumi-cx/core'
import { ApiError, validationFailed, zodFailure } from '../../kernel/http/errors.js'
import { createId } from '../../kernel/ports/random.js'
import type { ModuleDeps } from '../deps.js'
import { pseudonymizeRule } from './rules.js'

export interface PreparedDefinition {
  readonly definition: Definition
  readonly sanitization: SanitizationReport[]
}

export interface VariantIdPolicy {
  readonly reuse: ReadonlySet<string>
}

export const NEW_VARIANT_IDS: VariantIdPolicy = Object.freeze({ reuse: new Set<string>() })

function variantIdOf(
  deps: ModuleDeps,
  variant: VariantInput,
  policy: VariantIdPolicy,
  index: number,
): string {
  if (variant.id === undefined) return createId('var', deps.clock, deps.random)
  if (!policy.reuse.has(variant.id)) {
    throw validationFailed(`definition.variants.${String(index)}.id`, 'is not a variant of this campaign')
  }
  return variant.id
}

function sanitizeVariant(
  deps: ModuleDeps,
  variant: VariantInput,
  id: string,
  reports: SanitizationReport[],
): Variant {
  const clean = sanitizeContent({ html: variant.content.html, css: variant.content.css }, deps.contentPolicy)
  if (clean.removed.html.length > 0)
    reports.push({ variantId: id, field: 'html', removed: clean.removed.html })
  if (clean.removed.css.length > 0) reports.push({ variantId: id, field: 'css', removed: clean.removed.css })
  return { ...variant, id, content: { ...variant.content, html: clean.html, css: clean.css } }
}

function assertNoTemplateProblems(variants: readonly VariantInput[]): void {
  const details: ErrorDetail[] = []
  for (const [index, variant] of variants.entries()) {
    const problems = findTemplateProblems({ html: variant.content.html, css: variant.content.css })
    for (const problem of problems) {
      const field = problem.where === 'css' ? 'css' : 'html'
      details.push({
        path: `definition.variants.${String(index)}.content.${field}`,
        message:
          problem.code === 'variable_not_allowed_here'
            ? 'uses a template variable where none is allowed'
            : 'contains a malformed template variable',
      })
    }
  }
  if (details.length > 0) throw new ApiError('validation_failed', { details })
}

export async function prepareDefinition(
  deps: ModuleDeps,
  input: DefinitionInput,
  policy: VariantIdPolicy,
): Promise<PreparedDefinition> {
  assertNoTemplateProblems(input.variants)
  const sanitization: SanitizationReport[] = []
  const variants = input.variants.map((variant, index) =>
    sanitizeVariant(deps, variant, variantIdOf(deps, variant, policy, index), sanitization),
  )
  const rule =
    input.targeting.rule === undefined
      ? undefined
      : await pseudonymizeRule(deps, input.targeting.rule, 'definition.targeting.rule')
  const targeting = { ...input.targeting, ...(rule === undefined ? {} : { rule }) }
  const parsed = definitionSchema.safeParse({ ...input, targeting, variants })
  if (!parsed.success) throw zodFailure(parsed.error, 'definition')
  return { definition: parsed.data, sanitization }
}

export function saveProblems(deps: ModuleDeps, definition: Definition): ErrorDetail[] {
  return validateDefinition(definition, deps.contentPolicy)
    .problems.filter((problem) => problem.blocks === 'save')
    .map((problem) => ({ path: problem.path, message: problem.message }))
}

export function assertSavable(deps: ModuleDeps, definition: Definition): void {
  const problems = saveProblems(deps, definition)
  if (problems.length > 0) throw new ApiError('validation_failed', { details: problems })
}

export function sanitizeDefinition(deps: ModuleDeps, definition: Definition): PreparedDefinition {
  const sanitization: SanitizationReport[] = []
  const variants = definition.variants.map((variant) =>
    sanitizeVariant(deps, variant, variant.id, sanitization),
  )
  return { definition: { ...definition, variants }, sanitization }
}
