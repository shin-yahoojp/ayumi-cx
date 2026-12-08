import { escapeScriptString } from '@ayumi-cx/core'
import type { AnalyzedFile, Analysis } from './analyze.js'
import { buildCatalog } from './catalog.js'
import type { Catalog } from './catalog.js'
import { applyEdits, EditConflictError, sortEdits, unifiedDiff } from './diff.js'
import type { DiscoveredFile } from './discover.js'
import { convertCall } from './edits.js'
import type { CallOutcome, FileContext, SkipReason } from './edits.js'
import type { TagCandidate } from './html.js'
import { KOTLIN_LOGGER_PACKAGE, LOGGER_FILES } from './loggers.js'
import type { CallCandidate, LoggerPlatform, TextEdit } from './model.js'

export interface Selection {
  readonly all: boolean
  readonly receivers: ReadonlySet<string>
  readonly calls: ReadonlySet<string>
  readonly tagHosts: ReadonlySet<string>
  readonly contentFiles: ReadonlySet<string>
}

export interface CandidateGroup {
  readonly id: string
  readonly kind: GroupKind
  readonly key: string
  readonly count: number
  readonly files: number
}

export type TagOutcome =
  | { readonly status: 'converted' }
  | {
      readonly status: 'not_converted'
      readonly reason: 'needs_endpoint' | 'not_selected' | 'overlapping' | 'mixed_script'
    }

export type PlanOutcome =
  CallOutcome | { readonly status: 'not_converted'; readonly reason: 'not_selected' | 'overlapping' }

export interface CallRecord {
  readonly call: CallCandidate
  readonly outcome: PlanOutcome
}

export interface TagRecord {
  readonly tag: TagCandidate
  readonly outcome: TagOutcome
}

export interface FilePlan {
  readonly file: DiscoveredFile
  readonly edits: readonly TextEdit[]
  readonly patch: string
  readonly diff: string
  readonly newText: string
}

export interface MigrationPlan {
  readonly catalog: Catalog
  readonly calls: readonly CallRecord[]
  readonly tags: readonly TagRecord[]
  readonly files: readonly FilePlan[]
}

export interface PlanOptions {
  readonly outDirectory: string
  readonly snippet: string | null
}

export type GroupKind = 'calls' | 'tags' | 'templates' | 'definitions'

export function groupId(kind: GroupKind, key: string): string {
  return `${kind}:${key}`
}

export function candidateGroups(
  analysis: Analysis,
  content: readonly { kind: 'template' | 'definition'; file: { display: string }; count: number }[] = [],
): CandidateGroup[] {
  const groups = new Map<string, { kind: GroupKind; key: string; count: number; files: Set<string> }>()
  const add = (kind: GroupKind, key: string, file: string): void => {
    const id = groupId(kind, key)
    const group = groups.get(id) ?? { kind, key, count: 0, files: new Set<string>() }
    group.count += 1
    group.files.add(file)
    groups.set(id, group)
  }
  for (const file of analysis.files) {
    for (const call of file.calls) add('calls', call.group, file.file.display)
    for (const tag of file.tags) add('tags', tag.host, file.file.display)
  }
  for (const candidate of content) {
    const kind = candidate.kind === 'template' ? 'templates' : 'definitions'
    for (let index = 0; index < candidate.count; index += 1)
      add(kind, candidate.file.display, candidate.file.display)
  }
  return [...groups.entries()]
    .map(([id, group]) => ({
      id,
      kind: group.kind,
      key: group.key,
      count: group.count,
      files: group.files.size,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export function isCallSelected(call: CallCandidate, selection: Selection): boolean {
  return (
    selection.all ||
    selection.receivers.has(call.group) ||
    selection.calls.has(`${call.receiver}.${call.method}`)
  )
}

export function isTagSelected(tag: TagCandidate, selection: Selection): boolean {
  return selection.all || selection.tagHosts.has(tag.host)
}

function directoryOf(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash <= 0 ? '/' : path.slice(0, slash)
}

export function relativePath(fromDirectory: string, to: string): string {
  const from = fromDirectory.split('/').filter((segment) => segment !== '')
  const target = to.split('/').filter((segment) => segment !== '')
  let common = 0
  while (common < from.length && common < target.length && from[common] === target[common]) common += 1
  const up = from.slice(common).map(() => '..')
  const relative = [...up, ...target.slice(common)].join('/')
  return relative.startsWith('.') ? relative : `./${relative}`
}

const DIRECTIVE_LINE = /^\s*(?:import|export|library|part|package)\b[^\n]*$/
const SKIPPABLE_LINE = /^\s*(?:\/\/[^\n]*|@file:[^\n]*|)$/

function afterDirectives(text: string): number {
  let offset = 0
  let insertAt = 0
  let inComment = false
  for (const line of text.split('\n')) {
    const next = offset + line.length + 1
    const trimmed = line.trim()
    if (inComment) {
      if (trimmed.includes('*/')) inComment = false
    } else if (trimmed.startsWith('/*')) {
      inComment = !trimmed.includes('*/')
    } else if (DIRECTIVE_LINE.test(line)) {
      insertAt = Math.min(next, text.length)
    } else if (!SKIPPABLE_LINE.test(line)) {
      break
    }
    offset = next
  }
  return insertAt
}

function importLine(text: string, insertAt: number, line: string): TextEdit {
  if (insertAt === 0) return { start: 0, end: 0, text: `${line}\n` }
  const needsNewline = text[insertAt - 1] !== '\n'
  return { start: insertAt, end: insertAt, text: needsNewline ? `\n${line}\n` : `${line}\n` }
}

function loggerPath(options: PlanOptions, platform: LoggerPlatform): string {
  return `${options.outDirectory}/${LOGGER_FILES[platform]}`
}

function importEdit(
  analyzed: AnalyzedFile,
  options: PlanOptions,
  context: FileContext,
  usesEvents: boolean,
  usesClient: boolean,
): TextEdit | null {
  const file = analyzed.file
  const directory = directoryOf(file.absolute)
  const text = file.text
  if (file.language === 'js' || file.language === 'ts') {
    if (!context.module || (!usesEvents && !usesClient)) return null
    const specifier = relativePath(directory, loggerPath(options, 'web').replace(/\.ts$/, ''))
    const line = `import * as ${context.namespace} from '${escapeScriptString(specifier)}'`
    const at = analyzed.importInsertAt
    if (at === 0) return { start: 0, end: 0, text: `${line}\n` }
    const newline = text.indexOf('\n', at)
    if (newline >= 0 && text.slice(at, newline).trim() === '') {
      return { start: newline + 1, end: newline + 1, text: `${line}\n` }
    }
    return { start: at, end: at, text: `\n${line}` }
  }
  if (file.language === 'dart' && (usesEvents || usesClient)) {
    const specifier = relativePath(directory, loggerPath(options, 'flutter'))
    return importLine(text, afterDirectives(text), `import '${specifier.replace(/'/g, '')}';`)
  }
  if (file.language === 'kotlin' || file.language === 'java') {
    return jvmImportEdit(text, file.language, usesEvents, usesClient)
  }
  return null
}

const IMPORTS_CLIENT = {
  kotlin: /^\s*import\s+ayumi\.(?:\*|Ayumi)\s*$/m,
  java: /^\s*import\s+ayumi\.(?:\*|Ayumi)\s*;/m,
}
const IMPORTS_EVENTS = {
  kotlin: /^\s*import\s+ayumi\.events\.(?:\*|AyumiEvents)\s*$/m,
  java: /^\s*import\s+ayumi\.events\.(?:\*|AyumiEvents)\s*;/m,
}

function jvmImportEdit(
  text: string,
  language: 'kotlin' | 'java',
  usesEvents: boolean,
  usesClient: boolean,
): TextEdit | null {
  const terminator = language === 'java' ? ';' : ''
  const lines: string[] = []
  if (usesClient && !IMPORTS_CLIENT[language].test(text)) lines.push(`import ayumi.Ayumi${terminator}`)
  if (usesEvents && !IMPORTS_EVENTS[language].test(text)) {
    lines.push(`import ${KOTLIN_LOGGER_PACKAGE}.AyumiEvents${terminator}`)
  }
  return lines.length === 0 ? null : importLine(text, afterDirectives(text), lines.join('\n'))
}

function namespaceFor(analyzed: AnalyzedFile): string {
  for (let attempt = 1; ; attempt += 1) {
    const name = attempt === 1 ? 'ayumiEvents' : `ayumiEvents${attempt}`
    if (!analyzed.takenNames.has(name)) return name
  }
}

function fits(edits: readonly TextEdit[], added: readonly TextEdit[]): boolean {
  try {
    sortEdits([...edits, ...added])
    return true
  } catch (error) {
    if (error instanceof EditConflictError) return false
    throw error
  }
}

function slugOf(path: string): string {
  const slug = path
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56)
    .replace(/-+$/, '')
  return slug === '' ? 'source' : slug
}

export function uniqueSlug(path: string, taken: Set<string>): string {
  const base = slugOf(path)
  for (let attempt = 1; ; attempt += 1) {
    const slug = attempt === 1 ? base : `${base}-${attempt}`
    if (taken.has(slug)) continue
    taken.add(slug)
    return slug
  }
}

interface FileWork {
  readonly edits: TextEdit[]
  usesEvents: boolean
  usesClient: boolean
}

function planCalls(
  analyzed: AnalyzedFile,
  catalog: Catalog,
  selection: Selection,
  work: FileWork,
  context: FileContext,
): CallRecord[] {
  const records: CallRecord[] = []
  for (const call of analyzed.calls) {
    if (!isCallSelected(call, selection)) {
      records.push({ call, outcome: { status: 'not_converted', reason: 'not_selected' } })
      continue
    }
    const outcome = convertCall(call, catalog, context)
    if (outcome.status === 'converted' && !fits(work.edits, outcome.edits)) {
      records.push({ call, outcome: { status: 'not_converted', reason: 'overlapping' } })
      continue
    }
    if (outcome.status === 'converted') {
      work.edits.push(...outcome.edits)
      if (!outcome.removed) {
        if (call.kind === 'event') work.usesEvents = true
        else work.usesClient = true
      }
    }
    records.push({ call, outcome })
  }
  return records
}

function tagRemoval(text: string, tag: TagCandidate): TextEdit {
  const lineStart = text.lastIndexOf('\n', tag.start - 1) + 1
  const newline = text.indexOf('\n', tag.end)
  const lineEnd = newline < 0 ? text.length : newline + 1
  const alone =
    /^\s*$/.test(text.slice(lineStart, tag.start)) &&
    /^\s*$/.test(text.slice(tag.end, newline < 0 ? text.length : newline))
  return alone ? { start: lineStart, end: lineEnd, text: '' } : { start: tag.start, end: tag.end, text: '' }
}

function planTags(
  analyzed: AnalyzedFile,
  selection: Selection,
  work: FileWork,
  options: PlanOptions,
): TagRecord[] {
  const records: TagRecord[] = []
  let snippetPlaced = false
  for (const tag of analyzed.tags) {
    if (!isTagSelected(tag, selection)) {
      records.push({ tag, outcome: { status: 'not_converted', reason: 'not_selected' } })
      continue
    }
    if (!tag.convertible) {
      records.push({ tag, outcome: { status: 'not_converted', reason: 'mixed_script' } })
      continue
    }
    if (options.snippet === null) {
      records.push({ tag, outcome: { status: 'not_converted', reason: 'needs_endpoint' } })
      continue
    }
    const removal = tagRemoval(analyzed.file.text, tag)
    const insertion = snippetPlaced
      ? ''
      : options.snippet.endsWith('\n')
        ? options.snippet
        : `${options.snippet}\n`
    const replacement: TextEdit =
      removal.end - removal.start === tag.end - tag.start
        ? { ...removal, text: insertion.replace(/\n$/, '') }
        : { ...removal, text: insertion }
    if (!fits(work.edits, [replacement])) {
      records.push({ tag, outcome: { status: 'not_converted', reason: 'overlapping' } })
      continue
    }
    work.edits.push(replacement)
    snippetPlaced = true
    records.push({ tag, outcome: { status: 'converted' } })
  }
  return records
}

export function buildPlan(analysis: Analysis, selection: Selection, options: PlanOptions): MigrationPlan {
  const selectedCalls = analysis.files.flatMap((file) =>
    file.calls.filter((call) => isCallSelected(call, selection)),
  )
  const catalog = buildCatalog(selectedCalls)
  const calls: CallRecord[] = []
  const tags: TagRecord[] = []
  const files: FilePlan[] = []
  const slugs = new Set<string>()
  for (const analyzed of analysis.files) {
    const context: FileContext = {
      text: analyzed.file.text,
      language: analyzed.file.language,
      module: analyzed.module,
      namespace: namespaceFor(analyzed),
    }
    const work: FileWork = { edits: [], usesEvents: false, usesClient: false }
    calls.push(...planCalls(analyzed, catalog, selection, work, context))
    tags.push(...planTags(analyzed, selection, work, options))
    if (work.edits.length === 0) continue
    const extra = importEdit(analyzed, options, context, work.usesEvents, work.usesClient)
    if (extra !== null && fits(work.edits, [extra])) work.edits.push(extra)
    const edits = sortEdits(work.edits)
    const patch = `patches/${uniqueSlug(analyzed.file.display, slugs)}.patch`
    files.push({
      file: analyzed.file,
      edits,
      patch,
      diff: unifiedDiff(analyzed.file.display, analyzed.file.text, edits),
      newText: applyEdits(analyzed.file.text, edits),
    })
  }
  return { catalog, calls, tags, files }
}

export type { SkipReason }
