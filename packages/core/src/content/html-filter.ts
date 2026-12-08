import { MAX_CLICK_LABEL_UNITS } from '../model/limits.js'
import type { CssEnv } from './css-filter.js'
import { sanitizeDeclarations } from './css-filter.js'
import type { SafeElement, SafeNode, SourceElement, SourceNode, SourceParent } from './html-tree.js'
import { HTML_NAMESPACE, isSourceElement, isSourceText, parseMarkup, serializeNodes } from './html-tree.js'
import { safeName } from './removals.js'
import { ALLOWED_ELEMENTS, DROPPED_WITH_CONTENT, RESERVED_PREFIX, VOID_ELEMENTS } from './tables.js'
import { cleanText } from './text.js'
import { checkImage, checkLink } from './url.js'

export const MAX_DEPTH = 32
export const MAX_NODES = 2000
export const MAX_STYLE_ATTRIBUTES = 400
export const MAX_LINKS = 400

const LANG = /^[A-Za-z0-9-]{1,35}$/
const ROLE = /^[a-z]{1,32}$/
const ARIA_NAME = /^aria-[a-z]{1,40}$/
const DATA_NAME = /^data-[a-z0-9-]{1,40}$/
const UNSIGNED = /^[0-9]{1,5}$/
const SIGNED = /^-?[0-9]{1,9}$/

const ELEMENT_ATTRIBUTES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['a', new Set(['href', 'target', 'rel'])],
  ['img', new Set(['src', 'alt', 'width', 'height', 'loading', 'decoding'])],
  ['button', new Set(['type', 'disabled'])],
  ['td', new Set(['colspan', 'rowspan', 'scope'])],
  ['th', new Set(['colspan', 'rowspan', 'scope'])],
  ['ol', new Set(['start', 'reversed', 'type'])],
  ['li', new Set(['value'])],
  ['col', new Set(['span'])],
  ['colgroup', new Set(['span'])],
  ['time', new Set(['datetime'])],
  ['details', new Set(['open'])],
])

const KEYWORD_VALUES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['dir', new Set(['ltr', 'rtl', 'auto'])],
  ['target', new Set(['_blank', '_self'])],
  ['loading', new Set(['lazy', 'eager'])],
  ['decoding', new Set(['sync', 'async', 'auto'])],
  ['scope', new Set(['row', 'col', 'rowgroup', 'colgroup'])],
  ['data-ayumi-action', new Set(['close', 'click'])],
])

const REL_TOKENS: ReadonlySet<string> = new Set(['nofollow', 'noopener', 'noreferrer', 'external'])
const OL_TYPES: ReadonlySet<string> = new Set(['1', 'a', 'A', 'i', 'I'])
const BOOLEAN_ATTRIBUTES: ReadonlySet<string> = new Set(['hidden', 'disabled', 'reversed', 'open'])
const UNSIGNED_ATTRIBUTES: ReadonlySet<string> = new Set(['width', 'height', 'colspan', 'rowspan', 'span'])
const SIGNED_ATTRIBUTES: ReadonlySet<string> = new Set(['start', 'value'])
const TEXT_ATTRIBUTES: ReadonlySet<string> = new Set(['title', 'alt'])
const FORCED_REL = 'noopener noreferrer'

interface FilterState {
  readonly env: CssEnv
  nodes: number
  styles: number
  links: number
}

function splitTokens(value: string): string[] {
  const tokens: string[] = []
  let current = ''
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i)
    if (c === 32 || c === 9 || c === 10 || c === 12 || c === 13) {
      if (current !== '') tokens.push(current)
      current = ''
    } else {
      current += value.charAt(i)
    }
  }
  if (current !== '') tokens.push(current)
  return tokens
}

function isReserved(token: string): boolean {
  return token.slice(0, RESERVED_PREFIX.length).toLowerCase() === RESERVED_PREFIX
}

function filterClass(value: string): string | null {
  const kept = splitTokens(value).filter((token) => !isReserved(token))
  return kept.length === 0 ? null : kept.join(' ')
}

function filterId(value: string): string | null {
  const tokens = splitTokens(value)
  const only = tokens[0]
  return tokens.length !== 1 || only !== value || isReserved(only) ? null : value
}

function filterRel(value: string): string | null {
  const kept: string[] = []
  for (const token of splitTokens(value.toLowerCase())) {
    if (REL_TOKENS.has(token) && !kept.includes(token)) kept.push(token)
  }
  return kept.length === 0 ? null : kept.join(' ')
}

function filterData(name: string, value: string): string | null {
  if (!DATA_NAME.test(name)) return null
  if (!name.startsWith(`data-${RESERVED_PREFIX}`)) return value
  if (name === 'data-ayumi-action') return filterKeyword(name, value)
  if (name === 'data-ayumi-label')
    return value.length >= 1 && value.length <= MAX_CLICK_LABEL_UNITS ? value : null
  return null
}

function filterKeyword(name: string, value: string): string | null {
  const lower = value.toLowerCase()
  return KEYWORD_VALUES.get(name)?.has(lower) === true ? lower : null
}

function filterSimple(tag: string, name: string, value: string): string | null {
  if (name === 'class') return filterClass(value)
  if (name === 'id') return filterId(value)
  if (name === 'lang') return LANG.test(value) ? value : null
  if (name === 'role') return ROLE.test(value) ? value : null
  if (name === 'tabindex') return value === '0' || value === '-1' ? value : null
  if (name === 'dir') return filterKeyword(name, value)
  if (name === 'hidden') return ''
  if (name === 'title') return value
  if (name.startsWith('aria-')) return ARIA_NAME.test(name) ? value : null
  if (name.startsWith('data-')) return filterData(name, value)
  if (ELEMENT_ATTRIBUTES.get(tag)?.has(name) !== true) return null
  if (BOOLEAN_ATTRIBUTES.has(name)) return ''
  if (TEXT_ATTRIBUTES.has(name)) return value
  if (UNSIGNED_ATTRIBUTES.has(name)) return UNSIGNED.test(value) ? value : null
  if (SIGNED_ATTRIBUTES.has(name)) return SIGNED.test(value) ? value : null
  if (KEYWORD_VALUES.has(name)) return filterKeyword(name, value)
  if (name === 'rel') return filterRel(value)
  if (name === 'type') return tag === 'button' ? 'button' : OL_TYPES.has(value) ? value : null
  if (name === 'datetime') return value.length <= 64 ? value : null
  return null
}

function filterStyle(value: string, state: FilterState): string | null {
  if (state.styles >= MAX_STYLE_ATTRIBUTES) {
    state.env.log.add('limit', 'style-attributes')
    return null
  }
  const declarations = sanitizeDeclarations(value, state.env)
  if (declarations === '') return null
  state.styles += 1
  return declarations
}

function filterHref(value: string, state: FilterState): string | null {
  const link = checkLink(value, state.env.policy)
  if (!link.ok) {
    state.env.log.add('url', 'href')
    return null
  }
  if (state.links >= MAX_LINKS) {
    state.env.log.add('limit', 'links')
    return null
  }
  state.links += 1
  return link.href
}

function forceAttribute(element: SafeElement, name: string, value: string): void {
  for (const attr of element.attrs) {
    if (attr[0] === name) {
      attr[1] = value
      return
    }
  }
  element.attrs.push([name, value])
}

function hasAttribute(element: SafeElement, name: string, value: string): boolean {
  return element.attrs.some((attr) => attr[0] === name && attr[1] === value)
}

function filterElement(tag: string, source: SourceElement, state: FilterState): SafeElement | null {
  const element: SafeElement = { tag, attrs: [], children: [] }
  let imageAccepted = false
  for (const attr of source.attrs) {
    const name = attr.name
    let value: string | null
    if (attr.prefix !== undefined || attr.namespace !== undefined || name.startsWith('on')) {
      value = null
    } else if (name === 'style') {
      value = filterStyle(attr.value, state)
      if (value === null) continue
    } else if (tag === 'a' && name === 'href') {
      value = filterHref(attr.value, state)
      if (value === null) continue
    } else if (tag === 'img' && name === 'src') {
      const image = checkImage(attr.value, state.env.policy)
      if (!image.ok) break
      imageAccepted = true
      value = image.src
    } else {
      const text = cleanText(attr.value)
      if (text !== attr.value) state.env.log.add('limit', 'control-characters')
      value = filterSimple(tag, name, text)
    }
    if (value === null) state.env.log.add('attribute', safeName(name, 'other'))
    else element.attrs.push([name, value])
  }
  if (tag === 'img' && !imageAccepted) {
    state.env.log.add('url', 'src')
    return null
  }
  if (tag === 'button') forceAttribute(element, 'type', 'button')
  if (tag === 'a' && hasAttribute(element, 'target', '_blank')) forceAttribute(element, 'rel', FORCED_REL)
  return element
}

function removedElementName(source: SourceElement): string {
  if (source.namespaceURI !== HTML_NAMESPACE) return safeName(source.tagName, 'foreign')
  return safeName(source.tagName, 'unknown')
}

interface Frame {
  readonly source: readonly SourceNode[]
  index: number
  readonly target: SafeNode[]
  readonly depth: number
}

function appendText(target: SafeNode[], raw: string, state: FilterState): void {
  const text = cleanText(raw)
  if (text !== raw) state.env.log.add('limit', 'control-characters')
  if (text === '') return
  const last = target[target.length - 1]
  if (typeof last === 'string') {
    target[target.length - 1] = last + text
    return
  }
  if (state.nodes >= MAX_NODES) {
    state.env.log.add('limit', 'nodes')
    return
  }
  state.nodes += 1
  target.push(text)
}

function enterElement(node: SourceElement, frame: Frame, state: FilterState): Frame | null {
  const tag = node.tagName
  if (node.namespaceURI !== HTML_NAMESPACE || DROPPED_WITH_CONTENT.has(tag)) {
    state.env.log.add('element', removedElementName(node))
    return null
  }
  if (!ALLOWED_ELEMENTS.has(tag)) {
    state.env.log.add('element', removedElementName(node))
    return { source: node.childNodes, index: 0, target: frame.target, depth: frame.depth }
  }
  if (frame.depth >= MAX_DEPTH) {
    state.env.log.add('limit', 'depth')
    return null
  }
  if (state.nodes >= MAX_NODES) {
    state.env.log.add('limit', 'nodes')
    return null
  }
  const element = filterElement(tag, node, state)
  if (element === null) return null
  state.nodes += 1
  frame.target.push(element)
  if (VOID_ELEMENTS.has(tag)) return null
  return { source: node.childNodes, index: 0, target: element.children, depth: frame.depth + 1 }
}

export function filterTree(root: SourceParent, env: CssEnv): SafeNode[] {
  const state: FilterState = { env, nodes: 0, styles: 0, links: 0 }
  const out: SafeNode[] = []
  const stack: Frame[] = [{ source: root.childNodes, index: 0, target: out, depth: 0 }]
  for (let frame = stack[stack.length - 1]; frame !== undefined; frame = stack[stack.length - 1]) {
    const node = frame.source[frame.index]
    if (node === undefined) {
      stack.pop()
      continue
    }
    frame.index += 1
    if (isSourceText(node)) {
      appendText(frame.target, node.value, state)
    } else if (isSourceElement(node)) {
      const child = enterElement(node, frame, state)
      if (child !== null) stack.push(child)
    } else {
      env.log.add('element', node.nodeName === '#comment' ? 'comment' : 'doctype')
    }
  }
  return out
}

export function sanitizeMarkupTree(markup: string, env: CssEnv): SafeNode[] {
  return filterTree(parseMarkup(markup), env)
}

export function sanitizeMarkup(markup: string, env: CssEnv): string {
  return serializeNodes(sanitizeMarkupTree(markup, env))
}
