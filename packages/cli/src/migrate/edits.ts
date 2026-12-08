import { escapeScriptString } from '@ayumi-cx/core'
import type { Catalog, CatalogEvent, CatalogProperty } from './catalog.js'
import { isCatalogCandidate } from './catalog.js'
import type { CallCandidate, PropertyOccurrence, SourceLanguage, TextEdit } from './model.js'
import { isSingleKeyProfileMethod } from './shapes.js'

export type SkipReason =
  | 'dynamic_name'
  | 'spread_argument'
  | 'properties_not_literal'
  | 'missing_argument'
  | 'syntax_errors'
  | 'duplicate_key'
  | 'view_arguments_with_code'
  | 'too_many_properties'
  | 'extra_arguments'
  | 'view_covered'

export type CallOutcome =
  | {
      readonly status: 'converted'
      readonly edits: TextEdit[]
      readonly event: string | null
      readonly removed: boolean
    }
  | { readonly status: 'not_converted'; readonly reason: SkipReason }

export interface FileContext {
  readonly text: string
  readonly language: SourceLanguage
  readonly module: boolean
  readonly namespace: string
}

const APP_LANGUAGES: readonly SourceLanguage[] = ['swift', 'kotlin', 'java', 'dart']

function isApp(language: SourceLanguage): boolean {
  return APP_LANGUAGES.includes(language)
}

function webPrefix(
  context: FileContext,
  command: 'record' | 'setUser' | 'setProfile' | 'page',
  name?: string,
) {
  if (context.module)
    return command === 'record' ? `${context.namespace}.${name ?? ''}(` : `${context.namespace}.${command}(`
  if (command === 'record') return `ayumi('record', '${escapeScriptString(name ?? '')}', `
  return `ayumi('${command}', `
}

function closeOnly(prefix: string): string {
  return prefix.endsWith(', ') ? `${prefix.slice(0, -2)})` : `${prefix})`
}

function keyEdit(occurrence: PropertyOccurrence, property: CatalogProperty): TextEdit | null {
  if (property.key === occurrence.key) return null
  if (occurrence.keyStart === occurrence.keyEnd) {
    return { start: occurrence.keyStart, end: occurrence.keyStart, text: `${property.key}: ` }
  }
  return { start: occurrence.keyStart, end: occurrence.keyEnd, text: property.key }
}

function propertyFor(event: CatalogEvent, occurrence: PropertyOccurrence): CatalogProperty {
  const property = event.properties.find((candidate) => candidate.legacyKey === occurrence.key)
  if (property === undefined) throw new RangeError('a property is missing from the catalogue')
  return property
}

function expectedArguments(call: CallCandidate): number {
  return call.shape === 'command' ? 3 : 2
}

function webEvent(call: CallCandidate, event: CatalogEvent, context: FileContext): CallOutcome {
  const prefix = webPrefix(context, 'record', context.module ? event.functionName : event.name)
  const occurrences = call.properties ?? []
  if (call.shape === 'push') {
    const fields = occurrences.map((occurrence) => {
      const value = context.text.slice(occurrence.valueStart, occurrence.valueEnd)
      return `${propertyFor(event, occurrence).key}: ${value}`
    })
    const text = fields.length === 0 ? closeOnly(prefix) : `${prefix}{ ${fields.join(', ')} })`
    return converted([{ start: call.start, end: call.end, text }], event.name)
  }
  if (call.argumentSources.length > expectedArguments(call))
    return { status: 'not_converted', reason: 'extra_arguments' }
  if (call.propertiesStart === null || call.propertiesEnd === null) {
    return converted([{ start: call.start, end: call.end, text: closeOnly(prefix) }], event.name)
  }
  const tail = context.text.slice(call.propertiesEnd, call.end)
  if (!/^\s*,?\s*\)$/.test(tail)) return { status: 'not_converted', reason: 'extra_arguments' }
  const edits: TextEdit[] = [{ start: call.start, end: call.propertiesStart, text: prefix }]
  for (const occurrence of occurrences) {
    const edit = keyEdit(occurrence, propertyFor(event, occurrence))
    if (edit !== null) edits.push(edit)
  }
  return converted(edits, event.name)
}

function converted(edits: TextEdit[], event: string | null, removed = false): CallOutcome {
  return { status: 'converted', edits, event, removed }
}

function removalRange(
  text: string,
  statement: { start: number; end: number },
): { start: number; end: number } {
  const lineStart = text.lastIndexOf('\n', statement.start - 1) + 1
  const newline = text.indexOf('\n', statement.end)
  const lineEnd = newline < 0 ? text.length : newline + 1
  const before = text.slice(lineStart, statement.start)
  const after = text.slice(statement.end, newline < 0 ? text.length : newline)
  if (/^\s*$/.test(before) && /^\s*;?\s*$/.test(after)) return { start: lineStart, end: lineEnd }
  return statement
}

function webOther(call: CallCandidate, context: FileContext): CallOutcome {
  const args = call.argumentSources
  if (call.kind === 'identity') {
    if (args.length === 0) return { status: 'not_converted', reason: 'missing_argument' }
    if (args.length > 2) return { status: 'not_converted', reason: 'extra_arguments' }
    const profile = args[1] === undefined ? '' : `, undefined, ${args[1]}`
    return converted(
      [
        {
          start: call.start,
          end: call.end,
          text: `${webPrefix(context, 'setUser')}${args[0] ?? ''}${profile})`,
        },
      ],
      null,
    )
  }
  if (call.kind === 'profile') {
    const single = isSingleKeyProfileMethod(call.method)
    if (args.length < (single ? 2 : 1)) return { status: 'not_converted', reason: 'missing_argument' }
    if (args.length > (single ? 2 : 1)) return { status: 'not_converted', reason: 'extra_arguments' }
    const profile = single ? `{ [${args[0] ?? ''}]: ${args[1] ?? ''} }` : (args[0] ?? '')
    return converted(
      [{ start: call.start, end: call.end, text: `${webPrefix(context, 'setProfile')}${profile})` }],
      null,
    )
  }
  if (call.statement !== null)
    return converted([{ ...removalRange(context.text, call.statement), text: '' }], null, true)
  return converted([{ start: call.start, end: call.end, text: closeOnly(webPrefix(context, 'page')) }], null)
}

const APP_CLIENT: Readonly<Record<string, string>> = {
  swift: 'Ayumi.shared',
  kotlin: 'Ayumi',
  java: 'Ayumi.INSTANCE',
  dart: 'Ayumi.instance',
}

function appArgument(language: SourceLanguage, property: CatalogProperty, source: string): string {
  const plainInteger = /^-?[0-9]+$/.test(source)
  if (property.type !== 'number' || !plainInteger) return source
  if (language === 'java') return property.integer ? `${source}L` : `${source}.0`
  if (language === 'kotlin' && !property.integer) return `${source}.0`
  return source
}

function appEvent(call: CallCandidate, event: CatalogEvent, context: FileContext): CallOutcome {
  if (call.argumentSources.length > 2) return { status: 'not_converted', reason: 'extra_arguments' }
  const sources = new Map<string, string>()
  for (const occurrence of call.properties ?? []) {
    const property = propertyFor(event, occurrence)
    sources.set(property.key, context.text.slice(occurrence.valueStart, occurrence.valueEnd))
  }
  const language = context.language
  const parts: string[] = []
  for (const property of event.properties) {
    const source = sources.get(property.key)
    if (language === 'java') {
      parts.push(source === undefined ? 'null' : appArgument(language, property, source))
      continue
    }
    if (source === undefined) continue
    const separator = language === 'kotlin' ? ' = ' : ': '
    parts.push(`${property.parameter}${separator}${appArgument(language, property, source)}`)
  }
  const text = `AyumiEvents.${event.functionName}(${parts.join(', ')})`
  return converted([{ start: call.start, end: call.end, text }], event.name)
}

function appOther(call: CallCandidate, context: FileContext): CallOutcome {
  const args = call.argumentSources
  const client = APP_CLIENT[context.language] ?? 'Ayumi'
  if (call.kind === 'view' && args.length === 0) {
    if (call.statement === null) return { status: 'not_converted', reason: 'view_covered' }
    return converted([{ ...removalRange(context.text, call.statement), text: '' }], null, true)
  }
  if (args.length === 0) return { status: 'not_converted', reason: 'missing_argument' }
  if (args.length > 1) return { status: 'not_converted', reason: 'extra_arguments' }
  const argument = args[0] ?? ''
  const method = call.kind === 'identity' ? 'setUser' : call.kind === 'profile' ? 'setProfile' : 'screen'
  const extra =
    context.language === 'java' && method === 'setUser' ? ', null, java.util.Collections.emptyMap()' : ''
  return converted(
    [{ start: call.start, end: call.end, text: `${client}.${method}(${argument}${extra})` }],
    null,
  )
}

export function convertCall(call: CallCandidate, catalog: Catalog, context: FileContext): CallOutcome {
  if (call.problem !== null) return { status: 'not_converted', reason: call.problem }
  if (call.kind !== 'event')
    return isApp(context.language) ? appOther(call, context) : webOther(call, context)
  if (!isCatalogCandidate(call) || call.nameText === null)
    return { status: 'not_converted', reason: 'dynamic_name' }
  const event = catalog.byLegacyName(call.nameText)
  if (event === undefined) return { status: 'not_converted', reason: 'too_many_properties' }
  return isApp(context.language) ? appEvent(call, event, context) : webEvent(call, event, context)
}
