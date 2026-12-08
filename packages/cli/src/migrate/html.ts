import { parse as parseScript } from '@babel/parser'
import type { Expression, Node, Statement } from '@babel/types'
import { parse } from 'parse5'
import type { DefaultTreeAdapterMap } from 'parse5'
import { scanScript, walk } from './js.js'
import type { CallCandidate } from './model.js'

type ParentNode = DefaultTreeAdapterMap['parentNode']
type ChildNode = DefaultTreeAdapterMap['childNode']
type Element = DefaultTreeAdapterMap['element']

export interface TagCandidate {
  readonly host: string
  readonly kind: 'external' | 'loader'
  readonly file: string
  readonly line: number
  readonly start: number
  readonly end: number
  readonly inHead: boolean
  readonly convertible: boolean
}

export interface HtmlResult {
  readonly calls: CallCandidate[]
  readonly tags: TagCandidate[]
  readonly syntaxErrors: boolean
  readonly headEnd: number | null
}

const SCRIPT_TYPES = ['', 'text/javascript', 'application/javascript', 'module', 'text/ecmascript']
const MAX_ELEMENTS = 200_000
const URL_PREFIX = /^\s*(?:https?:)?\/\/[^/?#\s]+[/?#]/i
const INSERTING_METHODS = new Set(['appendChild', 'insertBefore', 'append', 'prepend'])
const LOOKUP_METHODS = new Set(['getElementsByTagName', 'querySelector', 'getElementById'])
const SIDE_EFFECT_FREE_CALLS = new Set(['Date.now', 'Math.random', 'Math.floor', 'Math.round'])

function attribute(element: Element, name: string): string | null {
  return element.attrs.find((attr) => attr.name === name)?.value ?? null
}

export function externalHost(src: string): string | null {
  const trimmed = src.trim()
  if (!/^(?:https?:)?\/\//i.test(trimmed)) return null
  try {
    const url = new URL(trimmed.startsWith('//') ? `https:${trimmed}` : trimmed)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url.hostname.toLowerCase()
  } catch {
    return null
  }
}

interface LoaderAnalysis {
  readonly host: string
  readonly convertible: boolean
}

function propertyName(node: Node): string | null {
  if (node.type !== 'MemberExpression') return null
  if (!node.computed && node.property.type === 'Identifier') return node.property.name
  return node.computed && node.property.type === 'StringLiteral' ? node.property.value : null
}

function isScriptCreation(node: Node): boolean {
  if (node.type !== 'CallExpression' || propertyName(node.callee) !== 'createElement') return false
  const tag = node.arguments[0]
  return node.arguments.length === 1 && tag?.type === 'StringLiteral' && tag.value.toLowerCase() === 'script'
}

function calleeText(node: Node): string | null {
  if (node.type !== 'MemberExpression' || node.object.type !== 'Identifier') return null
  const name = propertyName(node)
  return name === null ? null : `${node.object.name}.${name}`
}

function isPure(node: Node | null | undefined): boolean {
  if (node === null || node === undefined) return true
  switch (node.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
    case 'NullLiteral':
    case 'Identifier':
    case 'ThisExpression':
      return true
    case 'TemplateLiteral':
      return node.expressions.every((expression) => isPure(expression))
    case 'BinaryExpression':
    case 'LogicalExpression':
      return isPure(node.left) && isPure(node.right)
    case 'ConditionalExpression':
      return isPure(node.test) && isPure(node.consequent) && isPure(node.alternate)
    case 'UnaryExpression':
      return node.operator !== 'delete' && isPure(node.argument)
    case 'MemberExpression':
      return isPure(node.object) && (!node.computed || isPure(node.property))
    case 'NewExpression':
      return node.callee.type === 'Identifier' && node.callee.name === 'Date' && node.arguments.length === 0
    case 'CallExpression':
      return isPureCall(node)
    default:
      return false
  }
}

function isPureCall(node: Node & { type: 'CallExpression' }): boolean {
  if (!node.arguments.every((argument) => isPure(argument))) return false
  if (isScriptCreation(node)) return true
  const name = propertyName(node.callee)
  if (node.callee.type !== 'MemberExpression' || name === null) return false
  if (LOOKUP_METHODS.has(name)) return isPure(node.callee.object)
  if (name === 'getTime') return isPure(node.callee.object) && node.arguments.length === 0
  return SIDE_EFFECT_FREE_CALLS.has(calleeText(node.callee) ?? '')
}

function elementNames(program: Node): Set<string> | null {
  const names = new Set<string>()
  for (const { node, parent } of walk(program)) {
    if (!isScriptCreation(node)) continue
    if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier') names.add(parent.id.name)
    else if (parent?.type === 'AssignmentExpression' && parent.left.type === 'Identifier')
      names.add(parent.left.name)
    else return null
  }
  return names.size === 0 ? null : names
}

function staticPrefix(node: Node): { text: string; complete: boolean } | null {
  if (node.type === 'StringLiteral') return { text: node.value, complete: true }
  if (node.type === 'TemplateLiteral') {
    const text = node.quasis[0]?.value.cooked
    return text === undefined || text === null ? null : { text, complete: node.expressions.length === 0 }
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticPrefix(node.left)
    return left === null ? null : { text: left.text, complete: false }
  }
  return null
}

function sourceHost(node: Node): string | null {
  const prefix = staticPrefix(node)
  if (prefix === null || (!prefix.complete && !URL_PREFIX.test(prefix.text))) return null
  return externalHost(prefix.text)
}

function isElement(node: Node, elements: ReadonlySet<string>): boolean {
  return node.type === 'Identifier' && elements.has(node.name)
}

function sourceAssignments(program: Node, elements: ReadonlySet<string>): Node[] | null {
  const sources: Node[] = []
  for (const { node } of walk(program)) {
    if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression') {
      if (isElement(node.left.object, elements) && propertyName(node.left) === 'src') sources.push(node.right)
    }
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') continue
    if (!isElement(node.callee.object, elements) || propertyName(node.callee) !== 'setAttribute') continue
    const [name, value] = node.arguments
    if (name?.type !== 'StringLiteral' || name.value.toLowerCase() !== 'src') continue
    if (value === undefined) return null
    sources.push(value)
  }
  return sources
}

function isLoaderExpression(node: Expression, elements: ReadonlySet<string>): boolean {
  if (node.type === 'AssignmentExpression') {
    if (node.operator !== '=') return false
    if (node.left.type === 'Identifier') return elements.has(node.left.name) && isScriptCreation(node.right)
    return (
      node.left.type === 'MemberExpression' && isElement(node.left.object, elements) && isPure(node.right)
    )
  }
  if (node.type === 'SequenceExpression')
    return node.expressions.every((expression) => isLoaderExpression(expression, elements))
  if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return false
  if (!node.arguments.every((argument) => isPure(argument))) return false
  const name = propertyName(node.callee) ?? ''
  if (name === 'setAttribute') return isElement(node.callee.object, elements)
  const first = node.arguments[0]
  return (
    INSERTING_METHODS.has(name) &&
    first !== undefined &&
    isElement(first, elements) &&
    isPure(node.callee.object)
  )
}

function isLoaderStatement(statement: Statement, elements: ReadonlySet<string>): boolean {
  if (statement.type === 'EmptyStatement') return true
  if (statement.type === 'VariableDeclaration')
    return statement.declarations.every(
      (declarator) => declarator.id.type === 'Identifier' && isPure(declarator.init),
    )
  return statement.type === 'ExpressionStatement' && isLoaderExpression(statement.expression, elements)
}

function loaderBody(body: readonly Statement[]): readonly Statement[] {
  const only = body.length === 1 ? body[0] : undefined
  if (only?.type !== 'ExpressionStatement') return body
  let expression = only.expression
  if (
    expression.type === 'UnaryExpression' &&
    (expression.operator === '!' || expression.operator === 'void')
  )
    expression = expression.argument
  if (expression.type !== 'CallExpression' || !expression.arguments.every((argument) => isPure(argument)))
    return body
  const callee = expression.callee
  if (callee.type !== 'FunctionExpression' && callee.type !== 'ArrowFunctionExpression') return body
  if (callee.body.type !== 'BlockStatement') return body
  return callee.params.every((param) => param.type === 'Identifier') ? callee.body.body : body
}

// The host is taken only from the value given to the created element's src, and a loader is
// removed only when every statement of the script belongs to it, so that no other code is deleted.
function analyzeLoader(code: string): LoaderAnalysis | null {
  if (!/createElement/.test(code)) return null
  let program
  try {
    const file = parseScript(code, {
      sourceType: 'script',
      allowReturnOutsideFunction: true,
      attachComment: false,
    })
    program = file.program
  } catch {
    return null
  }
  const elements = elementNames(program)
  if (elements === null) return null
  const sources = sourceAssignments(program, elements)
  if (sources === null || sources.length === 0) return null
  const hosts = new Set(sources.map((source) => sourceHost(source)))
  const host = hosts.size === 1 ? [...hosts][0] : null
  if (host === null || host === undefined) return null
  const convertible = loaderBody(program.body).every((statement) => isLoaderStatement(statement, elements))
  return { host, convertible }
}

function* elements(root: ParentNode): Generator<{ element: Element; inHead: boolean }> {
  const stack: { node: ChildNode | ParentNode; inHead: boolean }[] = [{ node: root, inHead: false }]
  let count = 0
  while (stack.length > 0) {
    const entry = stack.pop()
    if (entry === undefined) break
    count += 1
    if (count > MAX_ELEMENTS) throw new RangeError('the document is too large')
    const node = entry.node
    const isElement = 'tagName' in node
    const inHead = entry.inHead || (isElement && node.tagName === 'head')
    if (isElement) yield { element: node, inHead }
    if (!('childNodes' in node)) continue
    const children = node.childNodes
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index]
      if (child !== undefined) stack.push({ node: child, inHead })
    }
  }
}

function inlineScript(element: Element, html: string) {
  const first = element.childNodes[0]
  const last = element.childNodes.at(-1)
  const startLocation = first?.sourceCodeLocation
  const endLocation = last?.sourceCodeLocation
  if (
    startLocation === undefined ||
    startLocation === null ||
    endLocation === undefined ||
    endLocation === null
  )
    return null
  return {
    offset: startLocation.startOffset,
    text: html.slice(startLocation.startOffset, endLocation.endOffset),
    line: startLocation.startLine,
    column: startLocation.startCol,
  }
}

export function scanHtml(path: string, html: string, extraCalls: ReadonlySet<string>): HtmlResult {
  const document = parse(html, { sourceCodeLocationInfo: true })
  const calls: CallCandidate[] = []
  const tags: TagCandidate[] = []
  let syntaxErrors = false
  let headEnd: number | null = null
  for (const { element, inHead } of elements(document)) {
    const location = element.sourceCodeLocation
    const endTag = location?.endTag
    if (element.tagName === 'head' && endTag !== undefined) headEnd = endTag.startOffset
    if (element.tagName !== 'script' || location === undefined || location === null) continue
    const type = (attribute(element, 'type') ?? '').trim().toLowerCase()
    if (!SCRIPT_TYPES.includes(type)) continue
    const src = attribute(element, 'src')
    const range = { start: location.startOffset, end: location.endOffset, line: location.startLine }
    if (src !== null) {
      const host = externalHost(src)
      if (host !== null)
        tags.push({ host, kind: 'external', file: path, ...range, inHead, convertible: true })
      continue
    }
    const script = inlineScript(element, html)
    if (script === null) continue
    const loader = analyzeLoader(script.text)
    if (loader !== null) {
      tags.push({ ...loader, kind: 'loader', file: path, ...range, inHead })
      if (loader.convertible) continue
    }
    const result = scanScript({
      path,
      language: 'html',
      text: script.text,
      offset: script.offset,
      lineOffset: script.line - 1,
      columnOffset: script.column - 1,
      flavor: 'inline',
      extraCalls,
    })
    if (result === null) {
      syntaxErrors = true
      continue
    }
    syntaxErrors ||= result.syntaxErrors
    calls.push(...result.calls)
  }
  return { calls, tags, syntaxErrors, headEnd }
}
