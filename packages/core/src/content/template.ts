import { FORBIDDEN_KEYS, PROPERTY_KEY_PATTERN } from '../model/limits.js'
import type { ProfileProperties } from '../model/primitives.js'
import type { SourceNode, SourceParent } from './html-tree.js'
import { HTML_NAMESPACE, isSourceElement, isSourceText, parseMarkup, sourceChildren } from './html-tree.js'
import { safeName } from './removals.js'
import { cutUnits, replaceLoneSurrogates } from './text.js'
import { isRelativeReference } from './url.js'

const MAX_KEY_UNITS = 64
const MAX_DEFAULT_UNITS = 200
const MAX_VALUE_UNITS = 256
const MAX_PROBLEMS = 50
const OPEN = '{{'
const CLOSE = '}}'
const PREFIX = 'profile.'
const DEFAULT = 'default:'

export const VARIABLE_ATTRIBUTES: ReadonlySet<string> = new Set(['title', 'alt', 'aria-label'])

export interface TemplateVariable {
  readonly key: string
  readonly fallback: string | null
}

export type TemplatePart = string | TemplateVariable

export interface TemplateScan {
  parts: TemplatePart[]
  variables: number
  malformed: number
}

export interface TemplateProblem {
  code: 'variable_not_allowed_here' | 'invalid_variable_syntax'
  where: string
}

function skipBlank(text: string, start: number): number {
  let index = start
  while (text.charCodeAt(index) === 32 || text.charCodeAt(index) === 9) index += 1
  return index
}

function isKeyUnit(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95
}

function readDefault(text: string, start: number): { fallback: string; end: number } | null {
  if (text.charAt(start) !== '"') return null
  for (let index = start + 1; index <= start + 1 + MAX_DEFAULT_UNITS && index < text.length; index += 1) {
    const c = text.charCodeAt(index)
    if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) return null
    if (c === 34) return { fallback: text.slice(start + 1, index), end: index + 1 }
  }
  return null
}

function readVariable(text: string, start: number): { variable: TemplateVariable; end: number } | null {
  let index = skipBlank(text, start)
  if (!text.startsWith(PREFIX, index)) return null
  index += PREFIX.length
  const keyStart = index
  while (index - keyStart <= MAX_KEY_UNITS && isKeyUnit(text.charCodeAt(index))) index += 1
  const key = text.slice(keyStart, index)
  if (!PROPERTY_KEY_PATTERN.test(key) || FORBIDDEN_KEYS.includes(key)) return null
  index = skipBlank(text, index)
  if (text.startsWith(CLOSE, index)) return { variable: { key, fallback: null }, end: index + CLOSE.length }
  if (text.charAt(index) !== '|') return null
  index = skipBlank(text, index + 1)
  if (!text.startsWith(DEFAULT, index)) return null
  const value = readDefault(text, skipBlank(text, index + DEFAULT.length))
  if (value === null) return null
  index = skipBlank(text, value.end)
  if (!text.startsWith(CLOSE, index)) return null
  return { variable: { key, fallback: value.fallback }, end: index + CLOSE.length }
}

export function scanTemplate(text: string): TemplateScan {
  const scan: TemplateScan = { parts: [], variables: 0, malformed: 0 }
  let literalStart = 0
  let search = 0
  for (let open = text.indexOf(OPEN, search); open !== -1; open = text.indexOf(OPEN, search)) {
    const found = readVariable(text, open + OPEN.length)
    if (found === null) {
      scan.malformed += 1
      search = open + OPEN.length
      continue
    }
    if (open > literalStart) scan.parts.push(text.slice(literalStart, open))
    scan.parts.push(found.variable)
    scan.variables += 1
    literalStart = found.end
    search = found.end
  }
  if (literalStart < text.length) scan.parts.push(text.slice(literalStart))
  return scan
}

function isRemovedFromValues(c: number): boolean {
  if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return true
  return (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)
}

export function cleanValue(value: string): string {
  let out = ''
  let start = 0
  for (let i = 0; i < value.length; i += 1) {
    if (!isRemovedFromValues(value.charCodeAt(i))) continue
    out += value.slice(start, i)
    start = i + 1
  }
  return cutUnits(replaceLoneSurrogates(start === 0 ? value : out + value.slice(start)), MAX_VALUE_UNITS)
}

export function formatProfileValue(profile: ProfileProperties, key: string): string | null {
  if (!Object.hasOwn(profile, key)) return null
  const value: unknown = profile[key]
  if (typeof value === 'string') return cleanValue(value)
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : null
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return null
}

function walkSource(root: SourceParent, visit: (node: SourceNode) => void): void {
  const stack: { nodes: readonly SourceNode[]; index: number }[] = [{ nodes: sourceChildren(root), index: 0 }]
  for (let frame = stack[stack.length - 1]; frame !== undefined; frame = stack[stack.length - 1]) {
    const node = frame.nodes[frame.index]
    if (node === undefined) {
      stack.pop()
      continue
    }
    frame.index += 1
    visit(node)
    if (isSourceElement(node)) stack.push({ nodes: sourceChildren(node), index: 0 })
  }
}

function inspect(text: string, allowed: boolean, where: string, problems: TemplateProblem[]): void {
  if (!text.includes(OPEN)) return
  const scan = scanTemplate(text)
  if (scan.malformed > 0) problems.push({ code: 'invalid_variable_syntax', where })
  if (scan.variables > 0 && !allowed) problems.push({ code: 'variable_not_allowed_here', where })
}

export function findTemplateProblems(input: { html: string; css: string }): TemplateProblem[] {
  const problems: TemplateProblem[] = []
  walkSource(parseMarkup(input.html), (node) => {
    if (problems.length >= MAX_PROBLEMS) return
    if (isSourceText(node)) {
      inspect(node.value, true, 'text', problems)
      return
    }
    if (!isSourceElement(node)) return
    for (const attr of node.attrs) {
      const allowed = attr.prefix === undefined && VARIABLE_ATTRIBUTES.has(attr.name)
      inspect(attr.value, allowed, `attribute:${safeName(attr.name, 'other')}`, problems)
    }
  })
  inspect(input.css, false, 'css', problems)
  return problems.slice(0, MAX_PROBLEMS)
}

function collectRequired(text: string, keys: Set<string>): void {
  if (!text.includes(OPEN)) return
  for (const part of scanTemplate(text).parts) {
    if (typeof part !== 'string' && part.fallback === null) keys.add(part.key)
  }
}

export function sortedKeys(keys: ReadonlySet<string>): string[] {
  return [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

export function requiredVariables(html: string): string[] {
  const keys = new Set<string>()
  walkSource(parseMarkup(html), (node) => {
    if (isSourceText(node)) {
      collectRequired(node.value, keys)
      return
    }
    if (!isSourceElement(node)) return
    for (const attr of node.attrs) {
      if (attr.prefix === undefined && VARIABLE_ATTRIBUTES.has(attr.name)) collectRequired(attr.value, keys)
    }
  })
  return sortedKeys(keys)
}

export function hasRelativeLinks(html: string): boolean {
  let found = false
  walkSource(parseMarkup(html), (node) => {
    if (found || !isSourceElement(node) || node.tagName !== 'a' || node.namespaceURI !== HTML_NAMESPACE)
      return
    found = node.attrs.some((attr) => attr.name === 'href' && isRelativeReference(attr.value))
  })
  return found
}
