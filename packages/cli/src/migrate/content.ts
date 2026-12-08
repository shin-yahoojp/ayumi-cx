import { bundleDefinitionSchema, formatTimestamp, parseTimestamp, sanitizeContent } from '@ayumi-cx/core'
import type { BundleCampaign, BundleDefinition, Removal } from '@ayumi-cx/core'
import { parseFragment } from 'parse5'
import type { DefaultTreeAdapterMap } from 'parse5'
import type { DiscoveredFile } from './discover.js'
import { normalizeEventName, normalizePropertyKey } from './names.js'
import { uniqueSlug } from './plan.js'

type ChildNode = DefaultTreeAdapterMap['childNode']
type JsonObject = Readonly<Record<string, unknown>>

export type ContentKind = 'template' | 'definition'

export interface ContentCandidate {
  readonly kind: ContentKind
  readonly file: DiscoveredFile
  readonly count: number
}

export interface UnmappedKey {
  readonly file: string
  readonly path: string
}

export interface ContentProblem {
  readonly file: string
  readonly path: string
  readonly reason:
    | 'invalid_definition'
    | 'unsupported_placeholder'
    | 'css_without_markup'
    | 'too_many_campaigns'
    | 'invalid_json'
}

export interface ContentResult {
  readonly campaigns: BundleCampaign[]
  readonly files: Map<string, string>
  readonly removals: { campaign: string; variant: string; removed: { html: Removal[]; css: Removal[] } }[]
  readonly unmapped: UnmappedKey[]
  readonly problems: ContentProblem[]
  readonly imageOrigins: string[]
}

const TEMPLATE_WORDS = ['popup', 'modal', 'overlay', 'banner', 'campaign']
const CONTENT_KEYS = ['html', 'template', 'css', 'style']
const PAGE_KEYS = ['url', 'urls', 'path', 'paths', 'pageurl', 'urlpattern']
const EXCLUDE_KEYS = ['excludeurl', 'excludepaths']
const DWELL_KEYS = [
  'delay',
  'delayseconds',
  'timeonpage',
  'dwell',
  'staytime',
  'delayms',
  'timeonpagems',
  'dwellms',
  'staytimems',
]
const SCROLL_KEYS = ['scroll', 'scrolldepth', 'scrollpercent']
const EVENT_KEYS = ['event', 'eventname', 'triggerevent']
const FREQUENCY_KEYS = ['frequency', 'maxdisplays', 'maximpressions', 'cap']
const SESSION_KEYS = ['oncepersession']
const START_KEYS = ['startdate', 'startat']
const END_KEYS = ['enddate', 'endat']
const AUDIENCE_KEYS = ['loggedin', 'memberonly', 'audience']
const DEVICE_KEYS = ['device', 'devices']
const VARIANT_KEYS = ['variants', 'patterns', 'abtest']
const WEIGHT_KEYS = ['ratio', 'weight', 'rate']
const LAYOUT_KEYS = ['position', 'overlay', 'backdrop']
const NAME_KEYS = ['name', 'title', 'id']
const CONDITION_KEYS = [
  ...PAGE_KEYS,
  ...EXCLUDE_KEYS,
  ...DWELL_KEYS,
  ...SCROLL_KEYS,
  ...EVENT_KEYS,
  ...FREQUENCY_KEYS,
  ...SESSION_KEYS,
  ...START_KEYS,
  ...END_KEYS,
  ...AUDIENCE_KEYS,
  ...DEVICE_KEYS,
  ...VARIANT_KEYS,
]
const FORBIDDEN_KEYS = ['__proto__', 'prototype', 'constructor']
const MAX_DEPTH = 32
const MAX_CAMPAIGNS = 50
const MAX_VARIANTS = 5
const FULL_ALLOCATION = 10_000
const POSITIONS = ['center', 'top', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right']
const PLACEHOLDER =
  /\{\{\s*([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}|\$\{([A-Za-z_][A-Za-z0-9_]{0,63})\}|#\{([A-Za-z_][A-Za-z0-9_]{0,63})\}|%([A-Za-z_][A-Za-z0-9_]{0,63})%/g
const IMAGE_URL =
  /\b(?:src|srcset|poster)\s*=\s*["']?(?:https?:)?\/\/([A-Za-z0-9.-]{1,253})|url\(\s*["']?(?:https?:)?\/\/([A-Za-z0-9.-]{1,253})/gi

function foldKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '')
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function entries(object: JsonObject): [string, unknown][] {
  return Object.entries(object).filter(([key]) => !FORBIDDEN_KEYS.includes(key))
}

function hasKey(object: JsonObject, keys: readonly string[]): boolean {
  return entries(object).some(([key]) => keys.includes(foldKey(key)))
}

export function isTemplateName(display: string): boolean {
  const name = display.slice(display.lastIndexOf('/') + 1).toLowerCase()
  return TEMPLATE_WORDS.some((word) => name.includes(word))
}

function hasVariantContent(object: JsonObject): boolean {
  return entries(object).some(
    ([key, value]) =>
      VARIANT_KEYS.includes(foldKey(key)) &&
      Array.isArray(value) &&
      value.some((item) => isObject(item) && hasKey(item, CONTENT_KEYS)),
  )
}

export function isDefinitionObject(object: JsonObject): boolean {
  return (hasKey(object, CONTENT_KEYS) || hasVariantContent(object)) && hasKey(object, CONDITION_KEYS)
}

export function parseJson(text: string): unknown {
  return JSON.parse(text, (key, value: unknown) => (FORBIDDEN_KEYS.includes(key) ? undefined : value))
}

function findDefinitions(
  value: unknown,
  forced: boolean,
  depth: number,
  path: string,
  found: { path: string; object: JsonObject }[],
): void {
  if (depth > MAX_DEPTH) return
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      findDefinitions(item, forced && depth === 0, depth + 1, `${path}[${index}]`, found)
    })
    return
  }
  if (!isObject(value)) return
  if (forced || isDefinitionObject(value)) {
    found.push({ path, object: value })
    return
  }
  for (const [key, child] of entries(value)) findDefinitions(child, false, depth + 1, `${path}.${key}`, found)
}

export function definitionsIn(
  file: DiscoveredFile,
  forced: boolean,
): { path: string; object: JsonObject }[] | null {
  let parsed: unknown
  try {
    parsed = parseJson(file.text)
  } catch {
    return null
  }
  const found: { path: string; object: JsonObject }[] = []
  findDefinitions(parsed, forced, 0, '$', found)
  return found
}

function markupFields(
  value: unknown,
  depth: number,
  path: string,
  found: { path: string; html: string }[],
): void {
  if (depth > MAX_DEPTH) return
  if (typeof value === 'string' && /^\s*</.test(value)) found.push({ path, html: value })
  if (Array.isArray(value))
    value.forEach((item, index) => {
      markupFields(item, depth + 1, `${path}[${index}]`, found)
    })
  if (isObject(value))
    for (const [key, child] of entries(value)) markupFields(child, depth + 1, `${path}.${key}`, found)
}

export function contentCandidates(
  files: readonly DiscoveredFile[],
  explicit: ReadonlySet<string>,
  forcedDefinitions: (file: DiscoveredFile) => boolean,
): ContentCandidate[] {
  const candidates: ContentCandidate[] = []
  for (const file of files) {
    if (file.language === 'json') {
      const forced = forcedDefinitions(file)
      const definitions = definitionsIn(file, forced)
      if (definitions !== null && definitions.length > 0) {
        candidates.push({ kind: 'definition', file, count: definitions.length })
        continue
      }
      if (definitions === null || (!isTemplateName(file.display) && !explicit.has(file.absolute))) continue
      const markup: { path: string; html: string }[] = []
      markupFields(parseJson(file.text), 0, '$', markup)
      if (markup.length > 0) candidates.push({ kind: 'template', file, count: markup.length })
      continue
    }
    if (file.language !== 'html' && file.language !== 'css') continue
    if (isTemplateName(file.display) || explicit.has(file.absolute))
      candidates.push({ kind: 'template', file, count: 1 })
  }
  return candidates
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function cleanName(value: string, maxUnits: number): string {
  let name = ''
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    name += code < 0x20 || (code >= 0x7f && code <= 0x9f) ? ' ' : character
  }
  name = name.trim().replace(/\s+/g, ' ')
  let result = ''
  for (const character of name) {
    if (result.length + character.length > maxUnits) break
    result += character
  }
  return result.trim()
}

interface Converted {
  readonly html: string
  readonly unsupported: number
}

function textRanges(html: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = []
  const stack: ChildNode[] = [...parseFragment(html, { sourceCodeLocationInfo: true }).childNodes]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === undefined) break
    if (node.nodeName === '#text') {
      const location = node.sourceCodeLocation
      if (location !== undefined && location !== null)
        ranges.push({ start: location.startOffset, end: location.endOffset })
      continue
    }
    if (node.nodeName === 'script' || node.nodeName === 'style' || node.nodeName === 'template') continue
    if ('childNodes' in node) stack.push(...node.childNodes)
  }
  return ranges.sort((a, b) => a.start - b.start)
}

export function convertPlaceholders(html: string): Converted {
  const ranges = textRanges(html)
  let result = ''
  let cursor = 0
  let converted = 0
  for (const range of ranges) {
    const slice = html.slice(range.start, range.end)
    PLACEHOLDER.lastIndex = 0
    const replaced = slice.replace(
      PLACEHOLDER,
      (_match: string, a?: string, b?: string, c?: string, d?: string) => {
        converted += 1
        return `{{ profile.${normalizePropertyKey(a ?? b ?? c ?? d ?? 'value')} }}`
      },
    )
    result += html.slice(cursor, range.start) + replaced
    cursor = range.end
  }
  result += html.slice(cursor)
  PLACEHOLDER.lastIndex = 0
  const total = [...html.matchAll(PLACEHOLDER)].length
  return { html: result, unsupported: total - converted }
}

function countPlaceholders(css: string): number {
  return [...css.matchAll(PLACEHOLDER)].length
}

export function imageOrigins(html: string, css: string): string[] {
  const hosts = new Set<string>()
  for (const source of [html, css]) {
    for (const match of source.matchAll(IMAGE_URL)) {
      const host = (match[1] ?? match[2] ?? '').toLowerCase()
      if (host !== '') hosts.add(host)
    }
  }
  return [...hosts]
}

interface RawVariant {
  readonly name: string
  readonly html: string
  readonly css: string
  readonly weight: number | null
  readonly control: boolean
  readonly layout: JsonObject
}

function valueOf(object: JsonObject, keys: readonly string[]): { key: string; value: unknown } | null {
  for (const [key, value] of entries(object)) if (keys.includes(foldKey(key))) return { key, value }
  return null
}

function rawVariant(object: JsonObject, name: string, fallbackLayout: JsonObject): RawVariant {
  const html = text(valueOf(object, ['html', 'template'])?.value) ?? ''
  const css = text(valueOf(object, ['css', 'style'])?.value) ?? ''
  const weight = valueOf(object, WEIGHT_KEYS)?.value
  const ownName = text(valueOf(object, NAME_KEYS)?.value)
  const label = cleanName(ownName ?? name, 60) || name
  return {
    name: label,
    html,
    css,
    weight: typeof weight === 'number' && Number.isFinite(weight) && weight >= 0 ? weight : null,
    control: /^(?:control|holdout|original)$/i.test(label) || (html === '' && css === ''),
    layout: hasKey(object, LAYOUT_KEYS) ? object : fallbackLayout,
  }
}

function layoutOf(object: JsonObject) {
  const position =
    text(valueOf(object, ['position'])?.value)
      ?.toLowerCase()
      .replace(/[\s_]/g, '-') ?? 'center'
  const backdropValue = valueOf(object, ['overlay', 'backdrop'])?.value
  const backdrop = typeof backdropValue === 'boolean' ? backdropValue : position === 'center'
  return {
    position: POSITIONS.includes(position) ? position : 'center',
    backdrop,
    dismissOnBackdrop: backdrop,
    closeButton: true,
  }
}

function allocations(variants: readonly RawVariant[]): number[] {
  const weighted = variants.every((variant) => variant.weight !== null)
  const weights = variants.map((variant) => (weighted ? (variant.weight ?? 0) : variant.control ? 0 : 1))
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  if (total <= 0) return variants.map(() => 0)
  return weights.map((weight) => Math.floor((weight / total) * FULL_ALLOCATION))
}

function pageRule(value: string) {
  const trimmed = value.trim()
  const field = /^https?:\/\//i.test(trimmed) ? ('url' as const) : ('path' as const)
  if (trimmed.includes('*')) return { field, operator: 'glob' as const, value: trimmed }
  return { field, operator: field === 'url' ? ('equals' as const) : ('contains' as const), value: trimmed }
}

function pageRules(value: unknown) {
  const list = Array.isArray(value) ? value : [value]
  return list.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(pageRule)
}

function seconds(key: string, value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  const result = foldKey(key).endsWith('ms') ? Math.round(value / 1000) : Math.round(value)
  return Math.min(Math.max(result, 1), 3600)
}

function timestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const epoch = Date.parse(value)
  if (!Number.isFinite(epoch)) return null
  const formatted = formatTimestamp(epoch)
  return parseTimestamp(formatted) === null ? null : formatted
}

function audienceOf(key: string, value: unknown): 'all' | 'anonymous' | 'identified' | null {
  if (foldKey(key) !== 'audience')
    return typeof value === 'boolean' ? (value ? 'identified' : 'anonymous') : null
  if (typeof value !== 'string') return null
  const folded = foldKey(value)
  if (['all', 'everyone'].includes(folded)) return 'all'
  if (['identified', 'member', 'members', 'loggedin', 'user', 'users'].includes(folded)) return 'identified'
  if (['anonymous', 'guest', 'guests', 'visitor', 'visitors'].includes(folded)) return 'anonymous'
  return null
}

function deviceTypes(value: unknown): ('mobile' | 'tablet' | 'desktop')[] | null {
  const list = Array.isArray(value) ? value : [value]
  const result: ('mobile' | 'tablet' | 'desktop')[] = []
  for (const item of list) {
    if (typeof item !== 'string') return null
    const folded = foldKey(item)
    const type = ['mobile', 'sp', 'smartphone', 'phone'].includes(folded)
      ? 'mobile'
      : ['tablet'].includes(folded)
        ? 'tablet'
        : ['desktop', 'pc'].includes(folded)
          ? 'desktop'
          : null
    if (type === null) return null
    if (!result.includes(type)) result.push(type)
  }
  return result.length === 0 ? null : result
}

interface DraftDefinition {
  targeting: BundleDefinition['targeting']
  schedule: { startAt?: string; endAt?: string }
  trigger: BundleDefinition['trigger']
  frequency: { maxImpressionsTotal?: number; maxImpressionsPerSession?: number; stopAfterConversion: boolean }
}

function emptyDraft(): DraftDefinition {
  return {
    targeting: {
      platforms: ['web'],
      audience: 'all',
      segments: { include: [], includeMode: 'any', exclude: [] },
      pages: { include: [], exclude: [] },
      screens: { include: [], exclude: [] },
    },
    schedule: {},
    trigger: { type: 'immediate' },
    frequency: { stopAfterConversion: true },
  }
}

function applyKey(draft: DraftDefinition, key: string, value: unknown): boolean {
  const folded = foldKey(key)
  if (PAGE_KEYS.includes(folded)) {
    draft.targeting.pages.include.push(...pageRules(value))
    return true
  }
  if (EXCLUDE_KEYS.includes(folded)) {
    draft.targeting.pages.exclude.push(...pageRules(value))
    return true
  }
  if (DWELL_KEYS.includes(folded)) {
    const value_ = seconds(key, value)
    if (value_ === null || draft.trigger.type !== 'immediate') return false
    draft.trigger = { type: 'dwell', seconds: value_ }
    return true
  }
  if (SCROLL_KEYS.includes(folded)) {
    if (typeof value !== 'number' || value < 1 || value > 100 || draft.trigger.type !== 'immediate')
      return false
    draft.trigger = { type: 'scroll', percent: Math.round(value) }
    return true
  }
  if (EVENT_KEYS.includes(folded)) {
    if (typeof value !== 'string' || value.trim() === '' || draft.trigger.type !== 'immediate') return false
    draft.trigger = { type: 'event', name: normalizeEventName(value) }
    return true
  }
  if (FREQUENCY_KEYS.includes(folded)) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1000) return false
    draft.frequency.maxImpressionsTotal = value
    return true
  }
  if (SESSION_KEYS.includes(folded)) {
    if (value !== true) return value === false
    draft.frequency.maxImpressionsPerSession = 1
    return true
  }
  if (START_KEYS.includes(folded) || END_KEYS.includes(folded)) {
    const at = timestamp(value)
    if (at === null) return false
    if (START_KEYS.includes(folded)) draft.schedule.startAt = at
    else draft.schedule.endAt = at
    return true
  }
  if (AUDIENCE_KEYS.includes(folded)) {
    const audience = audienceOf(key, value)
    if (audience === null) return false
    draft.targeting.audience = audience
    return true
  }
  if (DEVICE_KEYS.includes(folded)) {
    const types = deviceTypes(value)
    if (types === null) return false
    draft.targeting.deviceTypes = types
    return true
  }
  return false
}

const VARIANT_OWN_KEYS = [...CONTENT_KEYS, ...WEIGHT_KEYS, ...LAYOUT_KEYS, ...NAME_KEYS]
const DEFINITION_OWN_KEYS = [...CONTENT_KEYS, ...LAYOUT_KEYS, ...NAME_KEYS, ...VARIANT_KEYS]

interface Builder {
  readonly result: ContentResult
  readonly slugs: Set<string>
  readonly policy: { assetOrigins: string[]; linkSchemes: string[]; allowHttpLinks: boolean }
}

function variantList(object: JsonObject, file: string, path: string, builder: Builder): RawVariant[] {
  const listed = valueOf(object, VARIANT_KEYS)
  if (listed === null || !Array.isArray(listed.value)) return [rawVariant(object, 'A', object)]
  const variants: RawVariant[] = []
  listed.value.forEach((item, index) => {
    if (!isObject(item)) return
    variants.push(rawVariant(item, String.fromCharCode(65 + index), object))
    for (const [key] of entries(item)) {
      if (!VARIANT_OWN_KEYS.includes(foldKey(key)))
        builder.result.unmapped.push({ file, path: `${path}.${listed.key}[${index}].${key}` })
    }
  })
  return variants
}

function addCampaign(
  builder: Builder,
  file: string,
  path: string,
  name: string,
  draft: DraftDefinition,
  variants: readonly RawVariant[],
): void {
  const result = builder.result
  if (result.campaigns.length >= MAX_CAMPAIGNS) {
    result.problems.push({ file, path, reason: 'too_many_campaigns' })
    return
  }
  const slug = uniqueSlug(name, builder.slugs)
  const shares = allocations(variants)
  const shown = variants.flatMap((variant, index) =>
    variant.control ? [] : [{ variant, allocation: shares[index] ?? 0 }],
  )
  const variantInputs = shown.slice(0, MAX_VARIANTS).map(({ variant, allocation }, index) => {
    const converted = convertPlaceholders(variant.html)
    const unsupported = converted.unsupported + countPlaceholders(variant.css)
    if (unsupported > 0) result.problems.push({ file, path, reason: 'unsupported_placeholder' })
    for (const host of imageOrigins(variant.html, variant.css))
      if (!result.imageOrigins.includes(host)) result.imageOrigins.push(host)
    const sanitized = sanitizeContent({ html: converted.html, css: variant.css }, builder.policy)
    const variantSlug = `variant-${String.fromCharCode(97 + index)}`
    result.files.set(`content/${slug}/${variantSlug}.html`, sanitized.html)
    result.files.set(`content/${slug}/${variantSlug}.css`, sanitized.css)
    result.removals.push({ campaign: name, variant: variant.name, removed: sanitized.removed })
    return {
      name: variant.name,
      allocation: allocation,
      enabled: true,
      content: { html: sanitized.html, css: sanitized.css, layout: layoutOf(variant.layout) },
    }
  })
  const definition = bundleDefinitionSchema.safeParse({ ...draft, variants: variantInputs })
  if (!definition.success) {
    result.problems.push({ file, path, reason: 'invalid_definition' })
    return
  }
  result.campaigns.push({ name, definition: definition.data })
}

function definitionCampaign(
  builder: Builder,
  file: DiscoveredFile,
  path: string,
  object: JsonObject,
  index: number,
): void {
  const draft = emptyDraft()
  for (const [key, value] of entries(object)) {
    const folded = foldKey(key)
    if (DEFINITION_OWN_KEYS.includes(folded)) continue
    if (!applyKey(draft, key, value))
      builder.result.unmapped.push({ file: file.display, path: `${path}.${key}` })
  }
  const ownName = text(valueOf(object, NAME_KEYS)?.value)
  const name = cleanName(ownName ?? `${file.display} ${index + 1}`, 120) || `Imported ${index + 1}`
  addCampaign(builder, file.display, path, name, draft, variantList(object, file.display, path, builder))
}

function templateCampaigns(
  builder: Builder,
  file: DiscoveredFile,
  cssFor: (file: DiscoveredFile) => string,
): void {
  const layout = { position: 'center', overlay: true }
  if (file.language === 'css') {
    builder.result.problems.push({ file: file.display, path: '$', reason: 'css_without_markup' })
    return
  }
  if (file.language === 'html') {
    const variant: RawVariant = {
      name: 'A',
      html: file.text,
      css: cssFor(file),
      weight: null,
      control: false,
      layout,
    }
    addCampaign(builder, file.display, '$', cleanName(file.display, 120), emptyDraft(), [variant])
    return
  }
  const markup: { path: string; html: string }[] = []
  markupFields(parseJson(file.text), 0, '$', markup)
  for (const field of markup) {
    const variant: RawVariant = { name: 'A', html: field.html, css: '', weight: null, control: false, layout }
    addCampaign(
      builder,
      file.display,
      field.path,
      cleanName(`${file.display} ${field.path}`, 120),
      emptyDraft(),
      [variant],
    )
  }
}

export function buildContent(
  candidates: readonly ContentCandidate[],
  allFiles: readonly DiscoveredFile[],
  forcedDefinitions: (file: DiscoveredFile) => boolean,
  assetOrigins: readonly string[],
): ContentResult {
  const builder: Builder = {
    result: { campaigns: [], files: new Map(), removals: [], unmapped: [], problems: [], imageOrigins: [] },
    slugs: new Set(),
    policy: { assetOrigins: [...assetOrigins], linkSchemes: [], allowHttpLinks: false },
  }
  const cssFor = (file: DiscoveredFile): string => {
    const base = file.absolute.replace(/\.[A-Za-z]+$/, '')
    return allFiles.find((other) => other.language === 'css' && other.absolute === `${base}.css`)?.text ?? ''
  }
  const pairedCss = new Set(
    candidates
      .filter((candidate) => candidate.file.language === 'html')
      .map((candidate) => candidate.file.absolute.replace(/\.[A-Za-z]+$/, '.css')),
  )
  for (const candidate of candidates) {
    if (candidate.kind === 'template') {
      if (candidate.file.language === 'css' && pairedCss.has(candidate.file.absolute)) continue
      templateCampaigns(builder, candidate.file, cssFor)
      continue
    }
    const definitions = definitionsIn(candidate.file, forcedDefinitions(candidate.file))
    if (definitions === null) {
      builder.result.problems.push({ file: candidate.file.display, path: '$', reason: 'invalid_json' })
      continue
    }
    definitions.forEach(({ path, object }, index) => {
      definitionCampaign(builder, candidate.file, path, object, index)
    })
  }
  builder.result.imageOrigins.sort()
  return builder.result
}
