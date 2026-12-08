import type { DefaultTreeAdapterTypes } from 'parse5'
import { defaultTreeAdapter, html, parseFragment } from 'parse5'
import { VOID_ELEMENTS } from './tables.js'

export interface SafeElement {
  tag: string
  attrs: [name: string, value: string][]
  children: SafeNode[]
}

export type SafeNode = SafeElement | string

export type SourceElement = DefaultTreeAdapterTypes.Element
export type SourceParent = DefaultTreeAdapterTypes.ParentNode
export type SourceNode = DefaultTreeAdapterTypes.ChildNode

export const HTML_NAMESPACE = html.NS.HTML

export function parseMarkup(markup: string): DefaultTreeAdapterTypes.DocumentFragment {
  const context = defaultTreeAdapter.createElement('div', html.NS.HTML, [])
  return parseFragment(context, markup, { scriptingEnabled: false })
}

export function isSourceElement(node: SourceNode): node is SourceElement {
  return 'tagName' in node
}

export function isSourceText(node: SourceNode): node is DefaultTreeAdapterTypes.TextNode {
  return node.nodeName === '#text'
}

export function sourceChildren(node: SourceParent): readonly SourceNode[] {
  if (node.nodeName === 'template' && 'content' in node) return node.content.childNodes
  return node.childNodes
}

export function escapeText(text: string): string {
  let out = ''
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    let entity: string
    if (c === 38) entity = '&amp;'
    else if (c === 60) entity = '&lt;'
    else if (c === 62) entity = '&gt;'
    else if (c === 160) entity = '&nbsp;'
    else continue
    out += text.slice(start, i) + entity
    start = i + 1
  }
  return start === 0 ? text : out + text.slice(start)
}

export function escapeAttribute(text: string): string {
  let out = ''
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    let entity: string
    if (c === 38) entity = '&amp;'
    else if (c === 34) entity = '&quot;'
    else if (c === 39) entity = '&#39;'
    else if (c === 60) entity = '&lt;'
    else if (c === 62) entity = '&gt;'
    else if (c === 160) entity = '&nbsp;'
    else continue
    out += text.slice(start, i) + entity
    start = i + 1
  }
  return start === 0 ? text : out + text.slice(start)
}

export function openTag(element: SafeElement): string {
  let out = `<${element.tag}`
  for (const [name, value] of element.attrs) out += ` ${name}="${escapeAttribute(value)}"`
  return `${out}>`
}

export function needsLeadingNewline(element: SafeElement): boolean {
  const first = element.children[0]
  return element.tag === 'pre' && typeof first === 'string' && first.startsWith('\n')
}

export function closeTag(element: SafeElement): string {
  return VOID_ELEMENTS.has(element.tag) ? '' : `</${element.tag}>`
}

export function serializeNodes(nodes: readonly SafeNode[]): string {
  let out = ''
  const stack: { nodes: readonly SafeNode[]; index: number; close: string }[] = [
    { nodes, index: 0, close: '' },
  ]
  for (let frame = stack[stack.length - 1]; frame !== undefined; frame = stack[stack.length - 1]) {
    const node = frame.nodes[frame.index]
    if (node === undefined) {
      out += frame.close
      stack.pop()
      continue
    }
    frame.index += 1
    if (typeof node === 'string') {
      out += escapeText(node)
      continue
    }
    out += openTag(node)
    if (needsLeadingNewline(node)) out += '\n'
    stack.push({ nodes: VOID_ELEMENTS.has(node.tag) ? [] : node.children, index: 0, close: closeTag(node) })
  }
  return out
}

export function getAttribute(element: SafeElement, name: string): string | null {
  for (const [key, value] of element.attrs) {
    if (key === name) return value
  }
  return null
}

export function eachElement(nodes: readonly SafeNode[], visit: (element: SafeElement) => void): void {
  const stack: SafeNode[][] = [[...nodes].reverse()]
  for (let level = stack[stack.length - 1]; level !== undefined; level = stack[stack.length - 1]) {
    const node = level.pop()
    if (node === undefined) {
      stack.pop()
      continue
    }
    if (typeof node === 'string') continue
    visit(node)
    stack.push([...node.children].reverse())
  }
}
