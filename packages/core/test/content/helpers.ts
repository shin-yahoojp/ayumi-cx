import type { DefaultTreeAdapterTypes } from 'parse5'
import { defaultTreeAdapter, html as htmlNames, parse, parseFragment } from 'parse5'
import type { ContentPolicy, Layout } from '../../src/model/primitives.js'

export const ASSET_ORIGIN = 'https://assets.example.com'

export const POLICY: ContentPolicy = {
  assetOrigins: [ASSET_ORIGIN],
  linkSchemes: ['exampleapp'],
  allowHttpLinks: false,
}

export const LAYOUT: Layout = {
  position: 'center',
  backdrop: true,
  dismissOnBackdrop: true,
  closeButton: true,
}

export const PIXEL = 'data:image/png;base64,iVBORw0KGgo='

type Element = DefaultTreeAdapterTypes.Element
type Parent = DefaultTreeAdapterTypes.ParentNode

const CHECKER_ELEMENTS = new Set([
  'a',
  'abbr',
  'article',
  'aside',
  'b',
  'blockquote',
  'br',
  'button',
  'caption',
  'cite',
  'code',
  'col',
  'colgroup',
  'dd',
  'del',
  'details',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'i',
  'img',
  'ins',
  'kbd',
  'li',
  'main',
  'mark',
  'nav',
  'ol',
  'p',
  'pre',
  'q',
  's',
  'section',
  'small',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'u',
  'ul',
])

const CHECKER_GLOBAL = new Set(['class', 'id', 'title', 'lang', 'dir', 'hidden', 'role', 'tabindex', 'style'])

const CHECKER_SPECIFIC: Record<string, string[]> = {
  a: ['href', 'target', 'rel'],
  img: ['src', 'alt', 'width', 'height', 'loading', 'decoding'],
  button: ['type', 'disabled'],
  td: ['colspan', 'rowspan', 'scope'],
  th: ['colspan', 'rowspan', 'scope'],
  ol: ['start', 'reversed', 'type'],
  li: ['value'],
  col: ['span'],
  colgroup: ['span'],
  time: ['datetime'],
  details: ['open'],
}

export interface CheckOptions {
  policy?: ContentPolicy
  delivered?: 'web' | 'app'
}

const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp|avif|svg\+xml);base64,[A-Za-z0-9+/]*={0,2}$/
const BAD_CSS_WORDS =
  /expression\s*\(|@import|@font-face|@charset|@namespace|(^|[;{\s])(-[a-z]+-)?behavior\s*:|-moz-binding|javascript:|vbscript:/i

function isAllowedImage(value: string, policy: ContentPolicy): boolean {
  if (DATA_IMAGE.test(value)) return true
  if (!value.startsWith('https://')) return false
  try {
    const url = new URL(value)
    return policy.assetOrigins.includes(url.origin) && url.username === '' && url.password === ''
  } catch {
    return false
  }
}

export function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i)
    if (c <= 0x20 || (c >= 0x7f && c <= 0x9f)) return true
  }
  return false
}

export function withoutControlsAndSpaces(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    if (!hasControlOrSpace(value.charAt(i))) out += value.charAt(i)
  }
  return out
}

export function hasBidiOverride(value: string): boolean {
  return /[\u202a-\u202e\u2066-\u2069]/.test(value)
}

function isAllowedLink(value: string, policy: ContentPolicy, delivered: CheckOptions['delivered']): boolean {
  if (delivered === 'app') return value === '#'
  if (hasControlOrSpace(value) || value.includes('\\')) return false
  if (value.startsWith('/')) return !value.startsWith('//')
  if (value.startsWith('?') || value.startsWith('#')) return true
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(value)?.[1]
  if (scheme === undefined) return false
  const allowed = [
    'https',
    'mailto',
    'tel',
    ...policy.linkSchemes,
    ...(policy.allowHttpLinks ? ['http'] : []),
  ]
  if (!allowed.includes(scheme)) return false
  try {
    const url = new URL(value)
    if (url.username !== '' || url.password !== '') return false
    return scheme === 'https' || scheme === 'http'
      ? value.startsWith(`${scheme}://`) && url.href === value
      : true
  } catch {
    return false
  }
}

function stripStrings(css: string, policy: ContentPolicy, problems: string[]): string {
  let stripped = ''
  let index = 0
  while (index < css.length) {
    const char = css.charAt(index)
    if (char !== '"' && char !== "'") {
      stripped += char
      index += 1
      continue
    }
    const end = css.indexOf(char, index + 1)
    if (end === -1) {
      problems.push('unterminated string')
      return stripped
    }
    const text = css.slice(index + 1, end)
    if (/[\n\r\f]/.test(text)) problems.push('line break inside a string')
    const isUrlArgument = stripped.toLowerCase().endsWith('url(') && css.charAt(end + 1) === ')'
    if (isUrlArgument && !isAllowedImage(text, policy))
      problems.push(`css url not allowed: ${text.slice(0, 80)}`)
    stripped += '""'
    index = end + 1
  }
  return stripped
}

export function checkCssText(css: string, policy: ContentPolicy = POLICY): string[] {
  const problems: string[] = []
  if (css.includes('<')) problems.push('css contains <')
  if (css.includes('\\')) problems.push('css contains a backslash')
  const stripped = stripStrings(css, policy, problems)
  if (BAD_CSS_WORDS.test(stripped))
    problems.push(`css contains a forbidden construct: ${stripped.slice(0, 120)}`)
  if (
    stripped
      .replace(/url\(""\)/gi, '')
      .toLowerCase()
      .includes('url(')
  )
    problems.push('css url without a quoted argument')
  if (stripped.includes('/*')) problems.push('css contains a comment')
  return problems
}

function checkSelectorsCannotReachFrame(stripped: string, problems: string[]): void {
  const withoutGenerated = stripped.replace(/\[data-ayumi-s=""\]:not\(#ayumi-x\):not\(#ayumi-x\)/g, '')
  if (/:host|:root|:has\(|ayumi-|(^|[},\s>+~])(html|body)\b/i.test(withoutGenerated)) {
    problems.push(`css selector can reach the frame: ${withoutGenerated.slice(0, 120)}`)
  }
}

export function checkStylesheet(css: string, policy: ContentPolicy = POLICY): string[] {
  const problems = checkCssText(css, policy)
  const stripped = stripStrings(css, policy, [])
  checkSelectorsCannotReachFrame(stripped, problems)
  let depth = 0
  for (const char of stripped) {
    if (char === '{') depth += 1
    else if (char === '}') depth -= 1
    if (depth < 0) problems.push('unbalanced braces')
  }
  if (depth !== 0) problems.push('unterminated block')
  return problems
}

function checkTokens(value: string, name: string, problems: string[]): void {
  for (const token of value.split(/\s+/)) {
    if (token.toLowerCase().startsWith('ayumi-')) problems.push(`${name} token with the reserved prefix`)
  }
}

function checkDataAttribute(
  name: string,
  value: string,
  delivered: CheckOptions['delivered'],
): string | null {
  if (!/^data-[a-z0-9-]{1,40}$/.test(name)) return `bad data attribute name ${name}`
  if (!name.startsWith('data-ayumi-')) return null
  if (name === 'data-ayumi-action') return value === 'close' || value === 'click' ? null : 'bad action'
  if (name === 'data-ayumi-label') return value.length <= 64 ? null : 'label too long'
  if (delivered !== undefined && name === 'data-ayumi-s')
    return /^[0-9]+$/.test(value) ? null : 'bad style index'
  if (delivered === 'app' && name === 'data-ayumi-link')
    return /^[0-9]+$/.test(value) ? null : 'bad link index'
  return `reserved data attribute ${name}`
}

function checkAttribute(
  element: Element,
  name: string,
  value: string,
  options: Required<Pick<CheckOptions, 'policy'>> & CheckOptions,
): string | null {
  const tag = element.tagName
  if (name.startsWith('on')) return `event handler ${name}`
  if (name.includes(':')) return `namespaced attribute ${name}`
  if (name.startsWith('data-')) return checkDataAttribute(name, value, options.delivered)
  if (name.startsWith('aria-')) return /^aria-[a-z]+$/.test(name) ? null : `bad aria name ${name}`
  if (name === 'style') {
    if (options.delivered !== undefined) return 'style attribute in delivered markup'
    const problems = checkCssText(value, options.policy)
    if (/[{}]/.test(stripStrings(value, options.policy, []))) problems.push('braces in a style attribute')
    return problems[0] ?? null
  }
  if (CHECKER_GLOBAL.has(name)) {
    if (name === 'tabindex') return value === '0' || value === '-1' ? null : 'bad tabindex'
    if (name === 'role') return /^[a-z]+$/.test(value) ? null : 'bad role'
    if (name === 'dir') return ['ltr', 'rtl', 'auto'].includes(value) ? null : 'bad dir'
    return null
  }
  if (CHECKER_SPECIFIC[tag]?.includes(name) !== true) return `attribute ${name} on ${tag}`
  if (name === 'href')
    return isAllowedLink(value, options.policy, options.delivered)
      ? null
      : `link not allowed: ${value.slice(0, 80)}`
  if (name === 'src')
    return isAllowedImage(value, options.policy) ? null : `image not allowed: ${value.slice(0, 80)}`
  if (name === 'target') return value === '_blank' || value === '_self' ? null : 'bad target'
  if (name === 'type' && tag === 'button') return value === 'button' ? null : 'button type not forced'
  return null
}

function checkElement(
  element: Element,
  depth: number,
  options: Required<Pick<CheckOptions, 'policy'>> & CheckOptions,
  problems: string[],
): void {
  if (element.namespaceURI !== htmlNames.NS.HTML) problems.push(`foreign element ${element.tagName}`)
  if (!CHECKER_ELEMENTS.has(element.tagName)) problems.push(`element ${element.tagName}`)
  if (depth > 32) problems.push('too deep')
  const names = new Map(element.attrs.map((attr) => [attr.name, attr.value]))
  for (const attr of element.attrs) {
    if (attr.prefix !== undefined) problems.push(`prefixed attribute ${attr.name}`)
    const problem = checkAttribute(element, attr.name, attr.value, options)
    if (problem !== null) problems.push(problem)
  }
  checkTokens(names.get('class') ?? '', 'class', problems)
  checkTokens(names.get('id') ?? '', 'id', problems)
  if (element.tagName === 'img' && !names.has('src')) problems.push('img without src')
  if (element.tagName === 'button' && names.get('type') !== 'button') problems.push('button without type')
  if (
    element.tagName === 'a' &&
    names.get('target') === '_blank' &&
    names.get('rel') !== 'noopener noreferrer'
  ) {
    problems.push('target=_blank without the forced rel')
  }
}

export function parseBody(markup: string): DefaultTreeAdapterTypes.DocumentFragment {
  const context = defaultTreeAdapter.createElement('div', htmlNames.NS.HTML, [])
  return parseFragment(context, markup, { scriptingEnabled: false })
}

export function allElements(root: Parent): Element[] {
  const found: Element[] = []
  const visit = (parent: Parent): void => {
    for (const node of parent.childNodes) {
      if (!('tagName' in node)) continue
      found.push(node)
      visit(node)
      if ('content' in node) visit(node.content)
    }
  }
  visit(root)
  return found
}

export function checkMarkup(markup: string, options: CheckOptions = {}): string[] {
  const resolved = { ...options, policy: options.policy ?? POLICY }
  const problems: string[] = []
  let count = 0
  const walk = (parent: Parent, depth: number): void => {
    for (const node of parent.childNodes) {
      count += 1
      if (node.nodeName === '#comment' || node.nodeName === '#documentType')
        problems.push(`node ${node.nodeName}`)
      if (!('tagName' in node)) continue
      checkElement(node, depth, resolved, problems)
      if (depth <= 40) walk(node, depth + 1)
    }
  }
  walk(parseBody(markup), 1)
  if (count > 2000) problems.push(`too many nodes: ${count}`)
  return problems
}

export function parseDocument(document: string): DefaultTreeAdapterTypes.Document {
  return parse(document, { scriptingEnabled: true })
}

export function attributeOf(element: Element, name: string): string | undefined {
  return element.attrs.find((attr) => attr.name === name)?.value
}

export function textOf(node: Parent): string {
  let text = ''
  for (const child of node.childNodes) {
    if (child.nodeName === '#text' && 'value' in child) text += child.value
    else if ('tagName' in child) text += textOf(child)
  }
  return text
}

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length
}

export function templateContent(element: Element): Parent {
  if (!('content' in element)) throw new Error('not a template element')
  return (element as DefaultTreeAdapterTypes.Template).content
}
