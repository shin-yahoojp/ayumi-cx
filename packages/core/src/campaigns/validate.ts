import {
  type TemplateProblem,
  compileContent,
  findTemplateProblems,
  hasRelativeLinks,
  requiredVariables,
  sanitizeContent,
} from '../content/index.js'
import { utf8Encode } from '../conventions/index.js'
import type { ContentPolicy, Definition, Variant } from '../model/index.js'
import {
  MAX_ERROR_DETAILS,
  MAX_SANITIZED_CSS_BYTES,
  MAX_SANITIZED_HTML_BYTES,
  contentPolicySchema,
  definitionSchema,
} from '../model/index.js'

export type DefinitionProblemCode =
  | 'invalid'
  | 'invalid_variable_syntax'
  | 'variable_not_allowed_here'
  | 'content_too_large'
  | 'not_publishable'
  | 'scroll_requires_web'
  | 'relative_links_require_web'

export interface DefinitionProblem {
  path: string
  code: DefinitionProblemCode
  message: string
  blocks: 'save' | 'publish'
}

export interface DefinitionValidation {
  problems: DefinitionProblem[]
  requiredVariables: string[]
}

const MAX_RESPONSE_CONTENT_BYTES = 262_144

const SCHEMA_MESSAGES: Readonly<Record<string, string>> = {
  invalid_type: 'has the wrong type',
  too_big: 'is too long or too large',
  too_small: 'is too short or too small',
  invalid_format: 'does not have the required format',
  invalid_value: 'is not one of the allowed values',
  unrecognized_keys: 'contains a field that is not known',
  invalid_union: 'does not have an allowed shape',
}

function pathOf(segments: readonly PropertyKey[]): string {
  let path = 'definition'
  for (const segment of segments) {
    if (typeof segment === 'number') path += `.${segment}`
    else if (typeof segment === 'string' && /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(segment)) path += `.${segment}`
    else return path
  }
  return path
}

function schemaProblems(input: unknown): { definition: Definition | null; problems: DefinitionProblem[] } {
  const parsed = definitionSchema.safeParse(input)
  if (parsed.success) return { definition: parsed.data, problems: [] }
  const problems = parsed.error.issues.map((issue): DefinitionProblem => {
    // Messages of the model's own refinements are fixed sentences; everything else gets a fixed sentence here, so no input text is echoed.
    const message = issue.code === 'custom' ? issue.message : (SCHEMA_MESSAGES[issue.code] ?? 'is not valid')
    return { path: pathOf(issue.path), code: 'invalid', message, blocks: 'save' }
  })
  return { definition: null, problems }
}

function isWebOnly(definition: Definition): boolean {
  return definition.targeting.platforms.every((platform) => platform === 'web')
}

function templateMessage(problem: TemplateProblem): string {
  if (problem.code === 'invalid_variable_syntax') return `a template variable is malformed (${problem.where})`
  return `a template variable is only allowed in text and in title, alt and aria-label (${problem.where})`
}

function templateProblems(variant: Variant, base: string): DefinitionProblem[] {
  return findTemplateProblems({ html: variant.content.html, css: variant.content.css }).map((problem) => ({
    path: `${base}.content.${problem.where === 'css' ? 'css' : 'html'}`,
    code: problem.code,
    message: templateMessage(problem),
    blocks: 'save',
  }))
}

function sizeProblems(variant: Variant, base: string, policy: ContentPolicy): DefinitionProblem[] {
  const sanitized = sanitizeContent({ html: variant.content.html, css: variant.content.css }, policy)
  const problems: DefinitionProblem[] = []
  const tooLarge = (field: 'html' | 'css'): DefinitionProblem => ({
    path: `${base}.content.${field}`,
    code: 'content_too_large',
    message: 'the content is too large after sanitizing',
    blocks: 'save',
  })
  if (utf8Encode(sanitized.html).length > MAX_SANITIZED_HTML_BYTES) problems.push(tooLarge('html'))
  if (utf8Encode(sanitized.css).length > MAX_SANITIZED_CSS_BYTES) problems.push(tooLarge('css'))
  return problems
}

function exceedsResponseBudget(variant: Variant, definition: Definition, policy: ContentPolicy): boolean {
  const bound = compileContent(variant.content, policy).maxSerializedBytes
  const platforms = definition.targeting.platforms
  if (platforms.includes('web') && bound.web > MAX_RESPONSE_CONTENT_BYTES) return true
  return platforms.some((platform) => platform !== 'web') && bound.app > MAX_RESPONSE_CONTENT_BYTES
}

function deliverySizeProblems(variant: Variant, base: string, definition: Definition, policy: ContentPolicy) {
  if (!variant.enabled || !exceedsResponseBudget(variant, definition, policy)) return []
  const problem: DefinitionProblem = {
    path: `${base}.content.html`,
    code: 'content_too_large',
    message: 'the rendered message could exceed the size of one decision response',
    blocks: 'publish',
  }
  return [problem]
}

function variantProblems(definition: Definition, policy: ContentPolicy): DefinitionProblem[] {
  const problems: DefinitionProblem[] = []
  const webOnly = isWebOnly(definition)
  definition.variants.forEach((variant, index) => {
    const base = `definition.variants.${index}`
    const sized = sizeProblems(variant, base, policy)
    problems.push(...templateProblems(variant, base), ...sized)
    if (sized.length === 0) problems.push(...deliverySizeProblems(variant, base, definition, policy))
    if (!webOnly && hasRelativeLinks(variant.content.html)) {
      problems.push({
        path: `${base}.content.html`,
        code: 'relative_links_require_web',
        message: 'relative links work only when the campaign targets the web platform alone',
        blocks: 'publish',
      })
    }
  })
  return problems
}

function deliveryProblems(definition: Definition): DefinitionProblem[] {
  const problems: DefinitionProblem[] = []
  if (!definition.variants.some((variant) => variant.enabled && variant.allocation > 0)) {
    problems.push({
      path: 'definition.variants',
      code: 'not_publishable',
      message: 'at least one enabled variant needs an allocation greater than zero',
      blocks: 'publish',
    })
  }
  if (definition.trigger.type === 'scroll' && !isWebOnly(definition)) {
    problems.push({
      path: 'definition.trigger',
      code: 'scroll_requires_web',
      message: 'a scroll trigger works only when the campaign targets the web platform alone',
      blocks: 'publish',
    })
  }
  return problems
}

function unionOfRequired(definition: Definition): string[] {
  const keys = new Set<string>()
  for (const variant of definition.variants) {
    if (!variant.enabled) continue
    for (const key of requiredVariables(variant.content.html)) keys.add(key)
  }
  return [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

export function validateDefinition(definition: Definition, policy: ContentPolicy): DefinitionValidation {
  if (!contentPolicySchema.safeParse(policy).success) throw new TypeError('the content policy is not valid')
  const schema = schemaProblems(definition)
  if (schema.definition === null) {
    return { problems: schema.problems.slice(0, MAX_ERROR_DETAILS), requiredVariables: [] }
  }
  const problems = [...variantProblems(schema.definition, policy), ...deliveryProblems(schema.definition)]
  return {
    problems: problems.slice(0, MAX_ERROR_DETAILS),
    requiredVariables: unionOfRequired(schema.definition),
  }
}

export function isPublishable(validation: DefinitionValidation): boolean {
  return validation.problems.length === 0
}

export function isSavable(validation: DefinitionValidation): boolean {
  return validation.problems.every((problem) => problem.blocks !== 'save')
}
