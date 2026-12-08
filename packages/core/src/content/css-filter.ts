import type { CssBlock, CssFunction, CssNode, RawAtRule, RawDeclaration, RawRule } from './css-syntax.js'
import { parseCssNodes, parseDeclarationList, parseRuleList, trimNodes } from './css-syntax.js'
import type { ResolvedPolicy } from './policy.js'
import type { RemovalLog } from './removals.js'
import { safeName } from './removals.js'
import {
  ALLOWED_ELEMENTS,
  CONTENT_FUNCTIONS,
  CONTENT_KEYWORDS,
  CSS_FUNCTIONS,
  CSS_PROPERTIES,
  CSS_UNITS,
  KNOWN_AT_RULES,
  LEGACY_PSEUDO_ELEMENTS,
  MEDIA_KEYWORD_FEATURES,
  MEDIA_LENGTH_FEATURES,
  MEDIA_LENGTH_UNITS,
  MEDIA_TYPES,
  NTH_PSEUDO_CLASSES,
  PSEUDO_CLASSES,
  PSEUDO_ELEMENTS,
  RESERVED_KEYFRAME_NAMES,
  SELECTOR_LIST_PSEUDO_CLASSES,
  URL_PROPERTIES,
  hasReservedName,
} from './tables.js'
import { checkImage } from './url.js'

const MAX_RULES = 2000
const MAX_RULE_NESTING = 8
const MAX_VALUE_DEPTH = 12
const MAX_SELECTOR_DEPTH = 3
const MAX_CONDITION_DEPTH = 8
const MAX_CUSTOM_PROPERTY_UNITS = 64

const KEYFRAMES_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/
const ATTRIBUTE_NAME = /^[a-z_][a-z0-9_-]{0,63}$/

export interface CssEnv {
  readonly policy: ResolvedPolicy
  readonly log: RemovalLog
}

interface ValueState {
  readonly policy: ResolvedPolicy
  readonly allowUrl: boolean
  urlRejected: boolean
}

function isSafeStringText(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i)
    if (c < 0x20 || c === 0x3c || c === 0x5c || (c >= 0x7f && c <= 0x9f)) return false
  }
  return !value.includes('/*')
}

function quote(value: string): string | null {
  if (!isSafeStringText(value)) return null
  if (!value.includes('"')) return `"${value}"`
  if (!value.includes("'")) return `'${value}'`
  return null
}

function withoutSpace(nodes: readonly CssNode[]): CssNode[] | null {
  const out: CssNode[] = []
  for (const node of nodes) {
    if (node.type === 'comment') return null
    if (node.type !== 'whitespace') out.push(node)
  }
  return out
}

function serializeUrl(raw: string, state: ValueState): string | null {
  const image = state.allowUrl ? checkImage(raw, state.policy) : null
  if (image === null || !image.ok) {
    state.urlRejected = true
    return null
  }
  return `url("${image.src}")`
}

function serializeUrlFunction(fn: CssFunction, state: ValueState): string | null {
  const args = withoutSpace(fn.nodes)
  const only = args?.[0]
  if (args?.length !== 1 || only?.type !== 'string' || only.escaped) {
    state.urlRejected = true
    return null
  }
  return serializeUrl(only.value, state)
}

function serializeAttr(fn: CssFunction): string | null {
  const args = withoutSpace(fn.nodes)
  const name = args?.[0]
  if (args === null || name?.type !== 'ident' || name.escaped || hasReservedName(name.value)) return null
  if (!ATTRIBUTE_NAME.test(name.value.toLowerCase())) return null
  if (args.length === 1) return `attr(${name.value.toLowerCase()})`
  const fallback = args[2]
  if (args.length !== 3 || args[1]?.type !== 'comma' || fallback?.type !== 'string' || fallback.escaped)
    return null
  const quoted = quote(fallback.value)
  return quoted === null ? null : `attr(${name.value.toLowerCase()},${quoted})`
}

function serializeFunction(fn: CssFunction, state: ValueState, depth: number): string | null {
  if (fn.escaped) return null
  const lower = fn.name.toLowerCase()
  if (lower === 'url') return serializeUrlFunction(fn, state)
  if (lower === 'attr') return serializeAttr(fn)
  const canonical = CSS_FUNCTIONS.get(lower)
  if (canonical === undefined) return null
  const inner = serializeValue(fn.nodes, state, depth + 1)
  return inner === null ? null : `${canonical}(${inner})`
}

function serializeBlock(block: CssBlock, state: ValueState, depth: number): string | null {
  if (block.open === '{') return null
  if (block.open === '(') {
    const inner = serializeValue(block.nodes, state, depth + 1)
    return inner === null ? null : `(${inner})`
  }
  const names = withoutSpace(block.nodes)
  if (names === null) return null
  const out: string[] = []
  for (const name of names) {
    if (name.type !== 'ident' || name.escaped || hasReservedName(name.value)) return null
    out.push(name.value)
  }
  return `[${out.join(' ')}]`
}

function serializeLeaf(node: Exclude<CssNode, CssBlock | CssFunction>, state: ValueState): string | null {
  switch (node.type) {
    case 'whitespace':
      return ' '
    case 'ident':
      return node.escaped || hasReservedName(node.value) ? null : node.value
    case 'number':
      return node.repr
    case 'percentage':
      return `${node.repr}%`
    case 'dimension':
      return node.escaped || !CSS_UNITS.has(node.unit.toLowerCase()) ? null : node.repr + node.unit
    case 'hash':
      return node.escaped || hasReservedName(node.value) ? null : `#${node.value}`
    case 'string':
      return node.escaped ? null : quote(node.value)
    case 'url':
      if (node.escaped) {
        state.urlRejected = true
        return null
      }
      return serializeUrl(node.value, state)
    case 'comma':
      return ','
    case 'delim':
      return node.value === '/' || node.value === '*' || node.value === '+' || node.value === '-'
        ? node.value
        : null
    default:
      return null
  }
}

function serializeValue(nodes: readonly CssNode[], state: ValueState, depth: number): string | null {
  if (depth > MAX_VALUE_DEPTH) return null
  let out = ''
  for (const node of nodes) {
    let piece: string | null
    if (node.type === 'fn') piece = serializeFunction(node, state, depth)
    else if (node.type === 'block') piece = serializeBlock(node, state, depth)
    else piece = serializeLeaf(node, state)
    if (piece === null) return null
    if (piece === ' ' && (out === '' || out.endsWith(' '))) continue
    out += piece
  }
  return out.endsWith(' ') ? out.slice(0, -1) : out
}

function isContentValue(nodes: readonly CssNode[]): boolean {
  for (const node of nodes) {
    if (node.type === 'whitespace' || node.type === 'string') continue
    if (node.type === 'ident' && CONTENT_KEYWORDS.has(node.value.toLowerCase())) continue
    if (node.type === 'fn' && CONTENT_FUNCTIONS.has(node.name.toLowerCase())) continue
    return false
  }
  return true
}

function propertyName(declaration: RawDeclaration): string | null {
  if (declaration.escaped) return null
  const name = declaration.name
  if (!name.startsWith('--')) {
    const lower = name.toLowerCase()
    return CSS_PROPERTIES.has(lower) ? lower : null
  }
  if (name.length < 3 || name.length > MAX_CUSTOM_PROPERTY_UNITS || hasReservedName(name)) return null
  return name
}

export function filterDeclaration(declaration: RawDeclaration, env: CssEnv): string | null {
  const name = propertyName(declaration)
  const reportName = safeName(
    declaration.name,
    declaration.name.startsWith('--') ? 'custom-property' : 'other',
  )
  if (name === null || declaration.value.length === 0) {
    env.log.add('declaration', reportName)
    return null
  }
  if (name === 'content' && !isContentValue(declaration.value)) {
    env.log.add('declaration', reportName)
    return null
  }
  const state: ValueState = {
    policy: env.policy,
    allowUrl: name.startsWith('--') || URL_PROPERTIES.has(name),
    urlRejected: false,
  }
  const value = serializeValue(declaration.value, state, 0)
  if (value === null || value === '') {
    env.log.add(state.urlRejected ? 'url' : 'declaration', reportName)
    return null
  }
  return `${name}:${value}${declaration.important ? '!important' : ''}`
}

export function filterDeclarationNodes(nodes: readonly CssNode[], env: CssEnv): string {
  const kept: string[] = []
  for (const item of parseDeclarationList(nodes)) {
    if (item.kind === 'declaration') {
      const text = filterDeclaration(item, env)
      if (text !== null) kept.push(text)
    } else if (item.kind === 'invalid') {
      env.log.add('declaration', 'invalid')
    } else {
      env.log.add('rule', 'nested-rule')
    }
  }
  return kept.join(';')
}

export function sanitizeDeclarations(text: string, env: CssEnv): string {
  const out = filterDeclarationNodes(parseCssNodes(text), env)
  if (!out.includes('<') && !out.includes('\\')) return out
  env.log.add('limit', 'unsafe-output')
  return ''
}

function splitOnCommas(nodes: readonly CssNode[]): CssNode[][] {
  const groups: CssNode[][] = [[]]
  for (const node of nodes) {
    if (node.type === 'comma') groups.push([])
    else groups[groups.length - 1]?.push(node)
  }
  return groups
}

function isAnPlusB(text: string): boolean {
  if (text === 'odd' || text === 'even') return true
  let i = 0
  const digit = (index: number): boolean => text.charCodeAt(index) >= 48 && text.charCodeAt(index) <= 57
  if (text.charAt(i) === '+' || text.charAt(i) === '-') i += 1
  const aStart = i
  while (digit(i)) i += 1
  if (i === text.length) return i > aStart
  if (text.charAt(i) !== 'n') return false
  i += 1
  if (i === text.length) return true
  if (text.charAt(i) !== '+' && text.charAt(i) !== '-') return false
  i += 1
  const bStart = i
  while (digit(i)) i += 1
  return i > bStart && i === text.length
}

function parseNth(nodes: readonly CssNode[]): string | null {
  let text = ''
  for (const node of nodes) {
    if (node.type === 'whitespace') continue
    if (node.type === 'ident' && !node.escaped) text += node.value
    else if (node.type === 'dimension' && !node.escaped) text += node.repr + node.unit
    else if (node.type === 'number') text += node.repr
    else if (node.type === 'delim' && (node.value === '+' || node.value === '-')) text += node.value
    else return null
    if (text.length > 24) return null
  }
  const lower = text.toLowerCase()
  return isAnPlusB(lower) ? lower : null
}

function parseAttributeSelector(block: CssBlock): string | null {
  const parts = withoutSpace(block.nodes)
  const name = parts?.[0]
  if (parts === null || name?.type !== 'ident' || name.escaped) return null
  const lower = name.value.toLowerCase()
  if (!ATTRIBUTE_NAME.test(lower) || hasReservedName(lower)) return null
  if (parts.length === 1) return `[${lower}]`
  let index = 1
  let operator = '='
  const first = parts[index]
  if (first?.type !== 'delim') return null
  if (first.value !== '=') {
    if (!'~|^$*'.includes(first.value) || first.value.length !== 1) return null
    operator = `${first.value}=`
    index += 1
    const equals = parts[index]
    if (equals?.type !== 'delim' || equals.value !== '=') return null
  }
  const value = parts[index + 1]
  if (parts.length !== index + 2 || value === undefined) return null
  if ((value.type !== 'ident' && value.type !== 'string') || value.escaped) return null
  if (hasReservedName(value.value) || value.value.includes('"') || !isSafeStringText(value.value)) return null
  return `[${lower}${operator}"${value.value}"]`
}

interface Compound {
  text: string
  next: number
  pseudoElement: boolean
}

function parsePseudo(
  nodes: readonly CssNode[],
  index: number,
  depth: number,
  allowPseudoElement: boolean,
): Compound | null {
  const next = nodes[index + 1]
  if (next?.type === 'colon') {
    const name = nodes[index + 2]
    if (name?.type !== 'ident' || name.escaped || !allowPseudoElement) return null
    const lower = name.value.toLowerCase()
    return PSEUDO_ELEMENTS.has(lower) ? { text: `::${lower}`, next: index + 3, pseudoElement: true } : null
  }
  if (next?.type === 'ident' && !next.escaped) {
    const lower = next.value.toLowerCase()
    if (PSEUDO_CLASSES.has(lower)) return { text: `:${lower}`, next: index + 2, pseudoElement: false }
    if (LEGACY_PSEUDO_ELEMENTS.has(lower) && allowPseudoElement) {
      return { text: `::${lower}`, next: index + 2, pseudoElement: true }
    }
    return null
  }
  if (next?.type !== 'fn' || next.escaped) return null
  const lower = next.name.toLowerCase()
  if (NTH_PSEUDO_CLASSES.has(lower)) {
    const nth = parseNth(next.nodes)
    return nth === null ? null : { text: `:${lower}(${nth})`, next: index + 2, pseudoElement: false }
  }
  if (!SELECTOR_LIST_PSEUDO_CLASSES.has(lower)) return null
  const inner = parseSelectorList(next.nodes, depth + 1, false)
  return inner === null ? null : { text: `:${lower}(${inner})`, next: index + 2, pseudoElement: false }
}

function parseSimple(
  nodes: readonly CssNode[],
  index: number,
  depth: number,
  allowPseudoElement: boolean,
): Compound | null | 'end' {
  const node = nodes[index]
  if (node === undefined) return 'end'
  if (node.type === 'hash') {
    if (!node.isId || node.escaped || hasReservedName(node.value)) return null
    return { text: `#${node.value}`, next: index + 1, pseudoElement: false }
  }
  if (node.type === 'delim' && node.value === '.') {
    const name = nodes[index + 1]
    if (name?.type !== 'ident' || name.escaped || hasReservedName(name.value)) return null
    return { text: `.${name.value}`, next: index + 2, pseudoElement: false }
  }
  if (node.type === 'block') {
    if (node.open !== '[') return null
    const attribute = parseAttributeSelector(node)
    return attribute === null ? null : { text: attribute, next: index + 1, pseudoElement: false }
  }
  if (node.type === 'colon') return parsePseudo(nodes, index, depth, allowPseudoElement)
  return 'end'
}

function parseCompound(
  nodes: readonly CssNode[],
  start: number,
  depth: number,
  allowPseudoElement: boolean,
): Compound | null {
  let index = start
  let text = ''
  let pseudoElement = false
  const first = nodes[index]
  if (first?.type === 'ident') {
    const tag = first.value.toLowerCase()
    if (first.escaped || !ALLOWED_ELEMENTS.has(tag)) return null
    text = tag
    index += 1
  } else if (first?.type === 'delim' && first.value === '*') {
    text = '*'
    index += 1
  }
  for (;;) {
    const simple = parseSimple(nodes, index, depth, allowPseudoElement)
    if (simple === null) return null
    if (simple === 'end') break
    if (pseudoElement) return null
    text += simple.text
    index = simple.next
    pseudoElement = simple.pseudoElement
  }
  return text === '' ? null : { text, next: index, pseudoElement }
}

function parseComplexSelector(
  nodes: readonly CssNode[],
  depth: number,
  allowPseudoElement: boolean,
): string | null {
  let index = 0
  let out = ''
  for (;;) {
    const compound = parseCompound(nodes, index, depth, allowPseudoElement)
    if (compound === null) return null
    out += compound.text
    index = compound.next
    if (index >= nodes.length) return out
    if (compound.pseudoElement) return null
    let spaced = false
    while (nodes[index]?.type === 'whitespace') {
      spaced = true
      index += 1
    }
    const node = nodes[index]
    if (node?.type === 'delim' && (node.value === '>' || node.value === '+' || node.value === '~')) {
      out += node.value
      index += 1
      while (nodes[index]?.type === 'whitespace') index += 1
    } else if (spaced) {
      out += ' '
    } else {
      return null
    }
  }
}

function parseSelectorList(
  nodes: readonly CssNode[],
  depth: number,
  allowPseudoElement: boolean,
): string | null {
  if (depth > MAX_SELECTOR_DEPTH) return null
  const selectors: string[] = []
  for (const group of splitOnCommas(nodes.filter((node) => node.type !== 'comment'))) {
    const selector = parseComplexSelector(trimNodes(group), depth, allowPseudoElement)
    if (selector === null) return null
    selectors.push(selector)
  }
  return selectors.join(',')
}

function parseMediaFeature(node: CssNode | undefined): string | null {
  if (node?.type !== 'block' || node.open !== '(') return null
  const parts = withoutSpace(node.nodes)
  const name = parts?.[0]
  const value = parts?.[2]
  if (parts?.length !== 3 || name?.type !== 'ident' || name.escaped || parts[1]?.type !== 'colon') return null
  const feature = name.value.toLowerCase()
  if (MEDIA_LENGTH_FEATURES.has(feature)) {
    if (value?.type === 'number' && value.repr === '0') return `(${feature}:0)`
    if (value?.type !== 'dimension' || value.escaped) return null
    const unit = value.unit.toLowerCase()
    return MEDIA_LENGTH_UNITS.has(unit) ? `(${feature}:${value.repr}${unit})` : null
  }
  const keywords = MEDIA_KEYWORD_FEATURES.get(feature)
  if (keywords === undefined || value?.type !== 'ident' || value.escaped) return null
  const keyword = value.value.toLowerCase()
  return keywords.has(keyword) ? `(${feature}:${keyword})` : null
}

function keywordOf(node: CssNode | undefined): string | null {
  return node?.type === 'ident' && !node.escaped ? node.value.toLowerCase() : null
}

function parseMediaQuery(parts: readonly CssNode[]): string | null {
  let index = 0
  let out = ''
  const modifier = keywordOf(parts[0])
  if (modifier === 'not' || modifier === 'only') {
    out = `${modifier} `
    index = 1
  }
  const type = keywordOf(parts[index])
  if (type !== null) {
    if (!MEDIA_TYPES.has(type)) return null
    out += type
    index += 1
  } else {
    if (modifier === 'only') return null
    const feature = parseMediaFeature(parts[index])
    if (feature === null) return null
    out += feature
    index += 1
    if (modifier === 'not') return index === parts.length ? out : null
  }
  while (index < parts.length) {
    const feature = parseMediaFeature(parts[index + 1])
    if (keywordOf(parts[index]) !== 'and' || feature === null) return null
    out += ` and ${feature}`
    index += 2
  }
  return out
}

function parseMediaQueryList(prelude: readonly CssNode[]): string | null {
  const parts = withoutSpace(prelude)
  if (parts === null) return null
  if (parts.length === 0) return 'all'
  const queries: string[] = []
  for (const group of splitOnCommas(parts)) {
    const query = parseMediaQuery(group)
    if (query === null) return null
    queries.push(query)
  }
  return queries.join(',')
}

function parseSupportsInParens(node: CssNode | undefined, env: CssEnv, depth: number): string | null {
  if (node?.type !== 'block' || node.open !== '(') return null
  const parts = withoutSpace(node.nodes)
  if (parts === null) return null
  if (parts[0]?.type === 'ident' && parts[1]?.type === 'colon') {
    const items = parseDeclarationList(node.nodes)
    const declaration = items[0]
    if (items.length !== 1 || declaration?.kind !== 'declaration') return null
    const text = filterDeclaration(declaration, env)
    return text === null ? null : `(${text})`
  }
  const inner = parseSupportsCondition(node.nodes, env, depth + 1)
  return inner === null ? null : `(${inner})`
}

function parseSupportsCondition(nodes: readonly CssNode[], env: CssEnv, depth: number): string | null {
  if (depth > MAX_CONDITION_DEPTH) return null
  const parts = withoutSpace(nodes)
  if (parts === null || parts.length === 0) return null
  if (keywordOf(parts[0]) === 'not') {
    const negated = parts.length === 2 ? parseSupportsInParens(parts[1], env, depth) : null
    return negated === null ? null : `not ${negated}`
  }
  const first = parseSupportsInParens(parts[0], env, depth)
  if (first === null) return null
  let out = first
  let operator: string | null = null
  for (let index = 1; index < parts.length; index += 2) {
    const word = keywordOf(parts[index])
    if ((word !== 'and' && word !== 'or') || (operator !== null && word !== operator)) return null
    operator = word
    const operand = parseSupportsInParens(parts[index + 1], env, depth)
    if (operand === null) return null
    out += ` ${word} ${operand}`
  }
  return out
}

function parseKeyframeSelector(prelude: readonly CssNode[]): string | null {
  const parts = withoutSpace(prelude)
  if (parts === null) return null
  const stops: string[] = []
  for (const group of splitOnCommas(parts)) {
    const stop = group[0]
    if (group.length !== 1 || stop === undefined) return null
    const word = keywordOf(stop)
    if (word === 'from' || word === 'to') {
      stops.push(word)
      continue
    }
    if (stop.type !== 'percentage') return null
    const amount = Number(stop.repr)
    if (!(amount >= 0 && amount <= 100)) return null
    stops.push(`${stop.repr}%`)
  }
  return stops.join(',')
}

class StylesheetFilter {
  private rules = 0

  constructor(private readonly env: CssEnv) {}

  private admit(): boolean {
    if (this.rules >= MAX_RULES) {
      this.env.log.add('limit', 'css-rules')
      return false
    }
    this.rules += 1
    return true
  }

  private styleRule(prelude: readonly CssNode[], block: CssBlock): string {
    const selector = parseSelectorList(prelude, 0, true)
    if (selector === null) {
      this.env.log.add('rule', 'selector')
      return ''
    }
    const declarations = filterDeclarationNodes(block.nodes, this.env)
    return declarations === '' ? '' : `${selector}{${declarations}}`
  }

  private keyframes(rule: RawAtRule, block: CssBlock): string {
    const parts = withoutSpace(rule.prelude)
    const name = parts?.[0]
    const valid =
      parts?.length === 1 &&
      name?.type === 'ident' &&
      !name.escaped &&
      KEYFRAMES_NAME.test(name.value) &&
      !hasReservedName(name.value) &&
      !RESERVED_KEYFRAME_NAMES.has(name.value.toLowerCase())
    if (!valid) {
      this.env.log.add('rule', '@keyframes')
      return ''
    }
    let frames = ''
    for (const frame of parseRuleList(block.nodes, false)) {
      if (!this.admit()) continue
      const selector = frame.kind === 'qualified' ? parseKeyframeSelector(frame.prelude) : null
      if (frame.kind !== 'qualified' || selector === null) {
        this.env.log.add('rule', 'keyframe')
        continue
      }
      const declarations = filterDeclarationNodes(frame.block.nodes, this.env)
      if (declarations !== '') frames += `${selector}{${declarations}}`
    }
    return frames === '' ? '' : `@keyframes ${name.value}{${frames}}`
  }

  private conditional(rule: RawAtRule, name: 'media' | 'supports', block: CssBlock, depth: number): string {
    if (depth >= MAX_RULE_NESTING) {
      this.env.log.add('limit', 'css-nesting')
      return ''
    }
    const prelude =
      name === 'media' ? parseMediaQueryList(rule.prelude) : parseSupportsCondition(rule.prelude, this.env, 0)
    if (prelude === null) {
      this.env.log.add('rule', `@${name}`)
      return ''
    }
    const inner = this.ruleList(parseRuleList(block.nodes, false), depth + 1)
    return inner === '' ? '' : `@${name} ${prelude}{${inner}}`
  }

  private atRule(rule: RawAtRule, depth: number): string {
    const name = rule.escaped ? '' : rule.name.toLowerCase()
    if (rule.block !== null) {
      if (name === 'media' || name === 'supports') return this.conditional(rule, name, rule.block, depth)
      if (name === 'keyframes') return this.keyframes(rule, rule.block)
    }
    this.env.log.add('rule', KNOWN_AT_RULES.has(name) ? `@${name}` : '@other')
    return ''
  }

  ruleList(rules: readonly RawRule[], depth: number): string {
    let out = ''
    for (const rule of rules) {
      if (!this.admit()) continue
      out += rule.kind === 'at' ? this.atRule(rule, depth) : this.styleRule(rule.prelude, rule.block)
    }
    return out
  }
}

export function sanitizeStylesheet(css: string, env: CssEnv): string {
  const rules = parseRuleList(parseCssNodes(css), true)
  const out = new StylesheetFilter(env).ruleList(rules, 0)
  if (!out.includes('<') && !out.includes('\\')) return out
  env.log.add('limit', 'unsafe-output')
  return ''
}
