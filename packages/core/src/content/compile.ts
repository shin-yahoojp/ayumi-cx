import { utf8Encode } from '../conventions/bytes.js'
import type {
  AppContent,
  Content,
  ContentPolicy,
  Layout,
  ProfileProperties,
  WebContent,
} from '../model/primitives.js'
import { MAX_NAME_UNITS } from '../model/limits.js'
import {
  MAX_APP_DOCUMENT_BYTES,
  MAX_SANITIZED_CSS_BYTES,
  MAX_SANITIZED_HTML_BYTES,
} from '../model/primitives.js'
import { BRIDGE_SCRIPT, BRIDGE_SCRIPT_HASH } from './bridge-script.js'
import { FRAME_CSS, buildFrame, normalizeLayout } from './frame.js'
import { sanitizeMarkupTree } from './html-filter.js'
import type { SafeElement, SafeNode } from './html-tree.js'
import { closeTag, escapeAttribute, escapeText, needsLeadingNewline, openTag } from './html-tree.js'
import type { ResolvedPolicy } from './policy.js'
import { resolvePolicy } from './policy.js'
import { RemovalLog } from './removals.js'
import { sanitizeResolved } from './sanitize.js'
import { VARIABLE_ATTRIBUTES, cleanValue, formatProfileValue, scanTemplate, sortedKeys } from './template.js'
import { cutUnits } from './text.js'
import { isRelativeReference } from './url.js'

export const MAX_SUBSTITUTED_BYTES = 12_288
const APP_PAGE_CSS = 'html,body{margin:0;padding:0;background:transparent}'

type SerializedContentBound = CompiledContent['maxSerializedBytes']

export interface CompiledContent {
  readonly requiredVariables: readonly string[]
  readonly maxSerializedBytes: { readonly web: number; readonly app: number }
}

export type RenderOutcome<T> =
  { ok: true; content: T } | { ok: false; reason: 'missing_variable'; key: string }

interface Slot {
  readonly key: string
  readonly fallback: string | null
  readonly attribute: boolean
}

type Part = string | Slot

interface Program {
  readonly parts: readonly Part[]
  readonly fixedBytes: number
}

interface Compiled {
  readonly layout: Layout
  readonly frame: string
  readonly css: string
  readonly web: Program
  readonly app: Program
  readonly appPrefix: string
  readonly appSuffix: string
  readonly appFixedBytes: number
  readonly links: readonly string[]
  readonly policy: ResolvedPolicy
  readonly label: string | undefined
}

const registry = new WeakMap<CompiledContent, Compiled>()
function byteLength(text: string): number {
  return utf8Encode(text).length
}

class PartList {
  readonly parts: Part[] = []
  private pending = ''
  private bytes = 0

  text(text: string): void {
    this.pending += text
  }

  slot(slot: Slot): void {
    this.flush()
    this.parts.push(slot)
  }

  private flush(): void {
    if (this.pending === '') return
    this.parts.push(this.pending)
    this.bytes += byteLength(this.pending)
    this.pending = ''
  }

  finish(): Program {
    this.flush()
    return { parts: this.parts, fixedBytes: this.bytes }
  }
}

class Hoister {
  private readonly indexes = new Map<string, number>()

  indexOf(declarations: string): number {
    const known = this.indexes.get(declarations)
    if (known !== undefined) return known
    const index = this.indexes.size
    this.indexes.set(declarations, index)
    return index
  }

  rules(): string {
    let css = ''
    for (const [declarations, index] of this.indexes) {
      css += `[data-ayumi-s="${index}"]:not(#ayumi-x):not(#ayumi-x){${declarations}}`
    }
    return css
  }
}

class LinkTable {
  readonly urls: string[] = []
  private readonly indexes = new Map<string, number>()

  indexOf(url: string): number {
    const known = this.indexes.get(url)
    if (known !== undefined) return known
    const index = this.urls.length
    this.urls.push(url)
    this.indexes.set(url, index)
    return index
  }
}

interface EmitContext {
  readonly out: PartList
  readonly hoister: Hoister
  readonly links: LinkTable | null
  readonly required: Set<string>
}

function emitTemplate(text: string, attribute: boolean, context: EmitContext): void {
  const escape = attribute ? escapeAttribute : escapeText
  if (!text.includes('{{')) {
    context.out.text(escape(text))
    return
  }
  for (const part of scanTemplate(text).parts) {
    if (typeof part === 'string') {
      context.out.text(escape(part))
      continue
    }
    if (part.fallback === null) context.required.add(part.key)
    context.out.slot({ key: part.key, fallback: part.fallback, attribute })
  }
}

function emitAttribute(element: SafeElement, name: string, value: string, context: EmitContext): void {
  const { out } = context
  if (name === 'style') {
    out.text(` data-ayumi-s="${context.hoister.indexOf(value)}"`)
    return
  }
  if (element.tag === 'a' && name === 'href' && context.links !== null) {
    if (isRelativeReference(value)) return
    out.text(` href="#" data-ayumi-link="${context.links.indexOf(value)}"`)
    return
  }
  if (!VARIABLE_ATTRIBUTES.has(name)) {
    out.text(` ${name}="${escapeAttribute(value)}"`)
    return
  }
  out.text(` ${name}="`)
  emitTemplate(value, true, context)
  out.text('"')
}

function emitOpenTag(element: SafeElement, context: EmitContext): void {
  const needsParts = element.attrs.some(
    ([name]) => name === 'style' || name === 'href' || VARIABLE_ATTRIBUTES.has(name),
  )
  if (!needsParts) {
    context.out.text(openTag(element))
    return
  }
  context.out.text(`<${element.tag}`)
  for (const [name, value] of element.attrs) emitAttribute(element, name, value, context)
  context.out.text('>')
}

function emitNodes(nodes: readonly SafeNode[], context: EmitContext): void {
  const stack: { nodes: readonly SafeNode[]; index: number; close: string }[] = [
    { nodes, index: 0, close: '' },
  ]
  for (let frame = stack[stack.length - 1]; frame !== undefined; frame = stack[stack.length - 1]) {
    const node = frame.nodes[frame.index]
    if (node === undefined) {
      context.out.text(frame.close)
      stack.pop()
      continue
    }
    frame.index += 1
    if (typeof node === 'string') {
      emitTemplate(node, false, context)
      continue
    }
    emitOpenTag(node, context)
    if (needsLeadingNewline(node)) context.out.text('\n')
    stack.push({ nodes: node.children, index: 0, close: closeTag(node) })
  }
}

function contentSecurityPolicy(policy: ResolvedPolicy): string {
  const images = ['data:', ...policy.assetOriginList].join(' ')
  return (
    `default-src 'none'; img-src ${images}; style-src 'unsafe-inline'; ` +
    `script-src '${BRIDGE_SCRIPT_HASH}'; base-uri 'none'; form-action 'none'`
  )
}

function appPrefix(frame: string, css: string, policy: ResolvedPolicy): string {
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' +
    `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(policy)}">` +
    `<style>${APP_PAGE_CSS}${FRAME_CSS}</style><script>${BRIDGE_SCRIPT}</script></head>` +
    `<body>${frame}<template id="ayumi-template"><style>${css}</style>`
  )
}

function compileResolved(
  content: Content,
  policy: ResolvedPolicy,
): { compiled: Compiled; required: string[] } {
  const layout = normalizeLayout(content.layout)
  const label =
    typeof content.label === 'string' ? cutUnits(cleanValue(content.label), MAX_NAME_UNITS) : undefined
  const clean = sanitizeResolved({ html: content.html, css: content.css }, policy)
  if (byteLength(clean.html) > MAX_SANITIZED_HTML_BYTES || byteLength(clean.css) > MAX_SANITIZED_CSS_BYTES) {
    throw new RangeError('sanitized content exceeds the size limit')
  }
  const tree = sanitizeMarkupTree(clean.html, { policy, log: new RemovalLog() })
  const hoister = new Hoister()
  const required = new Set<string>()
  const links = new LinkTable()
  const web = new PartList()
  emitNodes(tree, { out: web, hoister, links: null, required })
  const app = new PartList()
  emitNodes(tree, { out: app, hoister, links, required })
  const css = clean.css + hoister.rules()
  if (css.includes('<') || css.includes('\\')) throw new RangeError('stylesheet failed the output check')
  const prefix = appPrefix(buildFrame({ layout, label, backdrop: false, inner: '' }), css, policy)
  const suffix = '</template></body></html>'
  const appProgram = app.finish()
  const compiled: Compiled = {
    layout,
    frame: buildFrame({ layout, label, backdrop: true, inner: '' }),
    css,
    web: web.finish(),
    app: appProgram,
    appPrefix: prefix,
    appSuffix: suffix,
    appFixedBytes: byteLength(prefix) + byteLength(suffix) + appProgram.fixedBytes,
    links: links.urls,
    policy,
    label,
  }
  return { compiled, required: sortedKeys(required) }
}

function fixedText(program: Program): string {
  let text = ''
  for (const part of program.parts) if (typeof part === 'string') text += part
  return text
}

function serializedBytes(content: WebContent | AppContent): number {
  return byteLength(JSON.stringify(content))
}

// JSON escaping at most doubles an escaped substituted value (only '"' and '\\' grow; control characters are removed).
const MAX_SERIALIZED_SUBSTITUTION_BYTES = 2 * MAX_SUBSTITUTED_BYTES

function serializedBound(compiled: Compiled): SerializedContentBound {
  const web: WebContent = {
    frame: compiled.frame,
    frameCss: FRAME_CSS,
    html: fixedText(compiled.web),
    css: compiled.css,
  }
  const app: AppContent = {
    document: compiled.appPrefix + fixedText(compiled.app) + compiled.appSuffix,
    links: [...compiled.links],
  }
  return Object.freeze({
    web: serializedBytes(web) + MAX_SERIALIZED_SUBSTITUTION_BYTES,
    app: serializedBytes(app) + MAX_SERIALIZED_SUBSTITUTION_BYTES,
  })
}

export function compileContent(content: Content, policy: ContentPolicy): CompiledContent {
  const { compiled, required } = compileResolved(content, resolvePolicy(policy))
  const handle: CompiledContent = Object.freeze({
    requiredVariables: Object.freeze(required),
    maxSerializedBytes: serializedBound(compiled),
  })
  registry.set(handle, compiled)
  return handle
}

function lookup(handle: CompiledContent): Compiled {
  const compiled = registry.get(handle)
  if (compiled === undefined) throw new TypeError('not a compiled content')
  return compiled
}

type Assembly = { ok: true; text: string; bytes: number } | { ok: false; key: string }

function assemble(program: Program, profile: ProfileProperties, keepMissing: boolean): Assembly {
  const values = new Map<string, string | null>()
  let text = ''
  let bytes = 0
  for (const part of program.parts) {
    if (typeof part === 'string') {
      text += part
      continue
    }
    let value = values.get(part.key)
    if (value === undefined) {
      value = formatProfileValue(profile, part.key)
      values.set(part.key, value)
    }
    let shown = value ?? part.fallback
    if (shown === null) {
      if (!keepMissing) return { ok: false, key: part.key }
      shown = `{{ profile.${part.key} }}`
    }
    const escaped = part.attribute ? escapeAttribute(shown) : escapeText(shown)
    bytes += byteLength(escaped)
    if (bytes > MAX_SUBSTITUTED_BYTES) throw new RangeError('substituted values exceed the size limit')
    text += escaped
  }
  return { ok: true, text, bytes }
}

function firstMissing(handle: CompiledContent, profile: ProfileProperties): string | null {
  for (const key of handle.requiredVariables) {
    if (formatProfileValue(profile, key) === null) return key
  }
  return null
}

function profileOf(profile: ProfileProperties): ProfileProperties {
  const candidate: unknown = profile
  if (typeof candidate !== 'object' || candidate === null) throw new TypeError('profile properties expected')
  return profile
}

export function renderWebContent(
  handle: CompiledContent,
  profile: ProfileProperties,
): RenderOutcome<WebContent> {
  const compiled = lookup(handle)
  const missing = firstMissing(handle, profileOf(profile))
  if (missing !== null) return { ok: false, reason: 'missing_variable', key: missing }
  const html = assemble(compiled.web, profile, false)
  if (!html.ok) return { ok: false, reason: 'missing_variable', key: html.key }
  return {
    ok: true,
    content: { frame: compiled.frame, frameCss: FRAME_CSS, html: html.text, css: compiled.css },
  }
}

export function renderAppContent(
  handle: CompiledContent,
  profile: ProfileProperties,
): RenderOutcome<AppContent> {
  const compiled = lookup(handle)
  const missing = firstMissing(handle, profileOf(profile))
  if (missing !== null) return { ok: false, reason: 'missing_variable', key: missing }
  const html = assemble(compiled.app, profile, false)
  if (!html.ok) return { ok: false, reason: 'missing_variable', key: html.key }
  if (compiled.appFixedBytes + html.bytes > MAX_APP_DOCUMENT_BYTES) {
    throw new RangeError('app document exceeds the size limit')
  }
  return {
    ok: true,
    content: { document: compiled.appPrefix + html.text + compiled.appSuffix, links: [...compiled.links] },
  }
}

export function renderPreviewParts(
  content: Content,
  sampleProfile: ProfileProperties,
  policy: ContentPolicy,
) {
  const resolved = resolvePolicy(policy)
  const { compiled } = compileResolved(content, resolved)
  const html = assemble(compiled.web, profileOf(sampleProfile), true)
  return {
    layout: compiled.layout,
    label: compiled.label,
    css: compiled.css,
    html: html.ok ? html.text : '',
    imageSources: ['data:', ...resolved.assetOriginList].join(' '),
  }
}
