import type { CallCandidate, NotConvertedReason, PropertyOccurrence, ValueType } from './model.js'
import { callKindOf, normalizeReceiver } from './shapes.js'
import { tokenize } from './tokens.js'
import type { AppLanguage, Token } from './tokens.js'

export interface AppInput {
  readonly path: string
  readonly language: AppLanguage
  readonly text: string
  readonly extraCalls: ReadonlySet<string>
}

const OPENERS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' }
const CLOSERS: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' }
const KOTLIN_MAP_FUNCTIONS = ['mapOf', 'mutableMapOf', 'hashMapOf', 'linkedMapOf', 'bundleOf']
const NESTED_FUNCTIONS = [
  'listOf',
  'mutableListOf',
  'arrayOf',
  'setOf',
  'mapOf',
  'mutableMapOf',
  'hashMapOf',
  'bundleOf',
]

const DECLARATION_WORDS = ['fun', 'func', 'void', 'class', 'extension', 'def']

interface Range {
  readonly first: number
  readonly last: number
}

class Tokens {
  readonly matching: Int32Array

  constructor(readonly list: readonly Token[]) {
    this.matching = new Int32Array(list.length).fill(-1)
    const stack: number[] = []
    list.forEach((token, index) => {
      if (token.kind !== 'punct') return
      if (Object.hasOwn(OPENERS, token.text)) {
        stack.push(index)
        return
      }
      if (!Object.hasOwn(CLOSERS, token.text)) return
      const open = stack.at(-1)
      if (open === undefined || this.list[open]?.text !== CLOSERS[token.text]) return
      stack.pop()
      this.matching[open] = index
      this.matching[index] = open
    })
  }

  at(index: number): Token | undefined {
    return this.list[index]
  }

  is(index: number, text: string): boolean {
    const token = this.list[index]
    return token?.kind === 'punct' && token.text === text
  }
}

function receiverStart(tokens: Tokens, dotIndex: number): number | null {
  let index = dotIndex - 1
  let start: number | null = null
  for (;;) {
    if (tokens.is(index, '?') || tokens.is(index, '!')) index -= 1
    if (tokens.is(index, ')') || tokens.is(index, ']')) {
      const open = tokens.matching[index] ?? -1
      if (open < 0) return start
      index = open - 1
      if (tokens.at(index)?.kind !== 'ident') return start
    }
    const token = tokens.at(index)
    if (token?.kind !== 'ident') return start
    start = index
    if (!tokens.is(index - 1, '.')) return start
    index -= 2
    if (tokens.is(index, '?')) index -= 1
  }
}

function sliceText(text: string, tokens: Tokens, range: Range): string {
  const first = tokens.at(range.first)
  const last = tokens.at(range.last)
  if (first === undefined || last === undefined) return ''
  return text.slice(first.start, last.end)
}

const TYPE_ARGUMENT_TOKENS = [',', '?', '.', '<', '>']
const MAX_TYPE_ARGUMENT_TOKENS = 48

function typeArgumentsEnd(tokens: Tokens, index: number, close: number): number {
  if (!tokens.is(index, '<')) return -1
  const before = tokens.at(index - 1)
  const opensType =
    before === undefined ||
    [',', '(', '[', '{'].includes(before.text) ||
    (before.kind === 'ident' && (before.text === 'const' || NESTED_FUNCTIONS.includes(before.text)))
  if (!opensType) return -1
  let depth = 0
  const limit = Math.min(close, index + MAX_TYPE_ARGUMENT_TOKENS)
  for (let at = index; at < limit; at += 1) {
    const token = tokens.at(at)
    if (token === undefined) return -1
    if (token.kind !== 'ident' && !TYPE_ARGUMENT_TOKENS.includes(token.text)) return -1
    if (token.text === '<') depth += 1
    if (token.text === '>') depth -= 1
    if (depth === 0) return at
  }
  return -1
}

function splitArguments(tokens: Tokens, open: number, close: number): Range[] {
  const ranges: Range[] = []
  let first = open + 1
  let index = open + 1
  while (index < close) {
    const match = tokens.matching[index] ?? -1
    if (match > index) {
      index = match + 1
      continue
    }
    const typeEnd = typeArgumentsEnd(tokens, index, close)
    if (typeEnd > index) {
      index = typeEnd + 1
      continue
    }
    if (tokens.is(index, ',')) {
      if (index > first) ranges.push({ first, last: index - 1 })
      first = index + 1
    }
    index += 1
  }
  if (close > first) ranges.push({ first, last: close - 1 })
  return ranges
}

function stripLabel(tokens: Tokens, range: Range, language: AppLanguage): Range {
  const label = tokens.at(range.first)
  if (label?.kind !== 'ident' || range.last <= range.first) return range
  const separator = language === 'kotlin' ? '=' : ':'
  if (language === 'java' || !tokens.is(range.first + 1, separator)) return range
  if (language === 'kotlin' && tokens.is(range.first + 2, '=')) return range
  return { first: range.first + 2, last: range.last }
}

function valueOf(tokens: Tokens, range: Range): { type: ValueType; integer: boolean } {
  const first = tokens.at(range.first)
  if (first === undefined) return { type: 'unknown', integer: false }
  const single = range.first === range.last
  if (single && first.kind === 'string') {
    return { type: first.value === null ? 'unknown' : 'string', integer: false }
  }
  if (single && first.kind === 'number') return { type: 'number', integer: first.integer }
  if (single && first.kind === 'ident' && (first.text === 'true' || first.text === 'false')) {
    return { type: 'boolean', integer: false }
  }
  const second = tokens.at(range.first + 1)
  if (range.last === range.first + 1 && first.text === '-' && second?.kind === 'number') {
    return { type: 'number', integer: second.integer }
  }
  if (first.kind === 'punct' && (first.text === '[' || first.text === '{'))
    return { type: 'nested', integer: false }
  if (first.kind === 'ident' && NESTED_FUNCTIONS.includes(first.text) && tokens.is(range.first + 1, '(')) {
    return { type: 'nested', integer: false }
  }
  if (
    first.kind === 'ident' &&
    (first.text === 'List' || first.text === 'Map') &&
    tokens.is(range.first + 1, '.')
  ) {
    return { type: 'nested', integer: false }
  }
  return { type: 'unknown', integer: false }
}

interface Entry {
  readonly key: Range
  readonly value: Range
}

function pairEntries(ranges: readonly Range[], separator: (range: Range) => number | null): Entry[] | null {
  const entries: Entry[] = []
  for (const range of ranges) {
    const at = separator(range)
    if (at === null || at <= range.first || at >= range.last) return null
    entries.push({ key: { first: range.first, last: at - 1 }, value: { first: at + 1, last: range.last } })
  }
  return entries
}

function topLevelIndex(tokens: Tokens, range: Range, test: (token: Token) => boolean): number | null {
  for (let index = range.first; index <= range.last; index += 1) {
    const match = tokens.matching[index] ?? -1
    if (match > index) {
      index = match
      continue
    }
    const token = tokens.at(index)
    if (token !== undefined && test(token)) return index
  }
  return null
}

function swiftOrDartEntries(tokens: Tokens, range: Range, closer: string): Entry[] | null {
  const open = range.first
  if (tokens.matching[open] !== range.last || !tokens.is(range.last, closer)) return null
  if (closer === ']' && tokens.is(open + 1, ':') && open + 2 === range.last) return []
  const items = splitArguments(tokens, open, range.last)
  return pairEntries(items, (item) =>
    topLevelIndex(tokens, item, (token) => token.kind === 'punct' && token.text === ':'),
  )
}

function kotlinEntries(tokens: Tokens, range: Range): Entry[] | null {
  const name = tokens.at(range.first)
  if (name?.kind !== 'ident' || !KOTLIN_MAP_FUNCTIONS.includes(name.text)) return null
  let open = range.first + 1
  if (tokens.is(open, '<')) {
    while (open <= range.last && !tokens.is(open, '>')) open += 1
    open += 1
  }
  if (!tokens.is(open, '(') || tokens.matching[open] !== range.last) return null
  const items = splitArguments(tokens, open, range.last)
  return pairEntries(items, (item) =>
    topLevelIndex(tokens, item, (token) => token.kind === 'ident' && token.text === 'to'),
  )
}

function javaEntries(tokens: Tokens, range: Range): Entry[] | null {
  const head = tokens.at(range.first)
  const method = tokens.at(range.first + 2)
  if (head?.text !== 'Map' || !tokens.is(range.first + 1, '.') || method?.text !== 'of') return null
  const open = range.first + 3
  if (!tokens.is(open, '(') || tokens.matching[open] !== range.last) return null
  const items = splitArguments(tokens, open, range.last)
  if (items.length % 2 !== 0) return null
  const entries: Entry[] = []
  for (let index = 0; index < items.length; index += 2) {
    const key = items[index]
    const value = items[index + 1]
    if (key === undefined || value === undefined) return null
    entries.push({ key, value })
  }
  return entries
}

function dartEntries(tokens: Tokens, range: Range): Entry[] | null {
  let first = range.first
  if (tokens.at(first)?.text === 'const') first += 1
  if (tokens.is(first, '<')) {
    while (first <= range.last && !tokens.is(first, '>')) first += 1
    first += 1
  }
  if (!tokens.is(first, '{')) return null
  return swiftOrDartEntries(tokens, { first, last: range.last }, '}')
}

function entriesOf(tokens: Tokens, range: Range, language: AppLanguage): Entry[] | null {
  if (language === 'swift') return tokens.is(range.first, '[') ? swiftOrDartEntries(tokens, range, ']') : null
  if (language === 'kotlin') return kotlinEntries(tokens, range)
  if (language === 'java') return javaEntries(tokens, range)
  return dartEntries(tokens, range)
}

function readProperties(
  tokens: Tokens,
  range: Range | undefined,
  language: AppLanguage,
): { properties: PropertyOccurrence[] | null; problem: NotConvertedReason | null } {
  if (range === undefined) return { properties: [], problem: null }
  const entries = entriesOf(tokens, range, language)
  if (entries === null) return { properties: null, problem: 'properties_not_literal' }
  const properties: PropertyOccurrence[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const keyToken = tokens.at(entry.key.first)
    if (entry.key.first !== entry.key.last || keyToken?.kind !== 'string' || keyToken.value === null) {
      return { properties: null, problem: 'properties_not_literal' }
    }
    if (seen.has(keyToken.value)) return { properties: null, problem: 'duplicate_key' }
    seen.add(keyToken.value)
    const valueStart = tokens.at(entry.value.first)
    const valueEnd = tokens.at(entry.value.last)
    if (valueStart === undefined || valueEnd === undefined) {
      return { properties: null, problem: 'properties_not_literal' }
    }
    properties.push({
      key: keyToken.value,
      ...valueOf(tokens, entry.value),
      keyStart: keyToken.start,
      keyEnd: keyToken.end,
      keyQuoted: true,
      valueStart: valueStart.start,
      valueEnd: valueEnd.end,
    })
  }
  return { properties, problem: null }
}

function lineColumn(text: string, offset: number): { line: number; column: number } {
  let line = 1
  let lineStart = 0
  for (let index = text.indexOf('\n'); index >= 0 && index < offset; index = text.indexOf('\n', index + 1)) {
    line += 1
    lineStart = index + 1
  }
  return { line, column: offset - lineStart + 1 }
}

function statementOf(tokens: Tokens, first: number, close: number): CallCandidate['statement'] {
  const before = tokens.at(first - 1)
  const firstToken = tokens.at(first)
  const closeToken = tokens.at(close)
  if (firstToken === undefined || closeToken === undefined) return null
  const startsStatement =
    before === undefined || firstToken.newlineBefore || ['{', '}', ';'].includes(before.text)
  if (!startsStatement || before?.kind === 'string') return null
  const after = tokens.at(close + 1)
  if (after !== undefined && tokens.is(close + 1, ';')) return { start: firstToken.start, end: after.end }
  if (after === undefined || after.newlineBefore || tokens.is(close + 1, '}')) {
    return { start: firstToken.start, end: closeToken.end }
  }
  return null
}

function candidateAt(input: AppInput, tokens: Tokens, dotIndex: number): CallCandidate | null {
  const methodToken = tokens.at(dotIndex + 1)
  if (methodToken?.kind !== 'ident' || !tokens.is(dotIndex + 2, '(')) return null
  const open = dotIndex + 2
  const close = tokens.matching[open] ?? -1
  if (close < 0) return null
  const first = receiverStart(tokens, tokens.is(dotIndex - 1, '?') ? dotIndex - 1 : dotIndex)
  if (first === null) return null
  const declaration = tokens.at(first - 1)
  if (declaration?.kind === 'ident' && DECLARATION_WORDS.includes(declaration.text)) return null
  const receiverEnd = tokens.is(dotIndex - 1, '?') ? dotIndex - 2 : dotIndex - 1
  const receiver = normalizeReceiver(sliceText(input.text, tokens, { first, last: receiverEnd }))
  if (receiver === null) return null
  const kind = callKindOf(receiver, methodToken.text, input.extraCalls)
  if (kind === null) return null
  const args = splitArguments(tokens, open, close).map((range) => stripLabel(tokens, range, input.language))
  const firstToken = tokens.at(first)
  const closeToken = tokens.at(close)
  if (firstToken === undefined || closeToken === undefined) return null
  const where = lineColumn(input.text, firstToken.start)
  let nameText: string | null = null
  let properties: PropertyOccurrence[] | null = null
  let problem: NotConvertedReason | null = null
  let propertiesRange: Range | undefined
  if (kind === 'event') {
    const nameRange = args[0]
    const nameToken = nameRange === undefined ? undefined : tokens.at(nameRange.first)
    propertiesRange = args[1]
    const read = readProperties(tokens, propertiesRange, input.language)
    properties = read.properties
    problem = read.problem
    if (nameRange === undefined) problem = 'missing_argument'
    else if (nameRange.first !== nameRange.last || nameToken?.kind !== 'string' || nameToken.value === null) {
      problem = 'dynamic_name'
    } else nameText = nameToken.value
  }
  const propertiesStart =
    propertiesRange === undefined ? null : (tokens.at(propertiesRange.first)?.start ?? null)
  const propertiesEnd = propertiesRange === undefined ? null : (tokens.at(propertiesRange.last)?.end ?? null)
  return {
    kind,
    group: receiver,
    receiver,
    method: methodToken.text,
    shape: 'method',
    file: input.path,
    language: input.language,
    line: where.line,
    column: where.column,
    start: firstToken.start,
    end: closeToken.end,
    nameText,
    properties,
    propertiesStart,
    propertiesEnd,
    argumentSources: args.map((range) => sliceText(input.text, tokens, range)),
    statement: statementOf(tokens, first, close),
    problem,
    moduleContext: false,
  }
}

export function scanApp(input: AppInput): CallCandidate[] | null {
  const list = tokenize(input.text, input.language)
  if (list === null) return null
  const tokens = new Tokens(list)
  const calls: CallCandidate[] = []
  list.forEach((token, index) => {
    if (token.kind !== 'punct' || token.text !== '.') return
    const candidate = candidateAt(input, tokens, index)
    if (candidate !== null) calls.push(candidate)
  })
  return calls
}
