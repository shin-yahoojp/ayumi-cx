import { scanApp } from './app.js'
import type { DiscoveredFile } from './discover.js'
import { scanHtml } from './html.js'
import type { TagCandidate } from './html.js'
import { scanScript } from './js.js'
import type { ScriptInput } from './js.js'
import type { CallCandidate, LoggerPlatform, UnreadableSource } from './model.js'

export interface AnalyzedFile {
  readonly file: DiscoveredFile
  readonly calls: readonly CallCandidate[]
  readonly tags: readonly TagCandidate[]
  readonly syntaxErrors: boolean
  readonly module: boolean
  readonly importInsertAt: number
  readonly headEnd: number | null
  readonly takenNames: ReadonlySet<string>
}

export interface Analysis {
  readonly files: readonly AnalyzedFile[]
  readonly unparseable: readonly UnreadableSource[]
  readonly platforms: readonly LoggerPlatform[]
}

function scriptFlavor(extension: string): ScriptInput['flavor'] {
  if (
    extension === 'ts' ||
    extension === 'tsx' ||
    extension === 'jsx' ||
    extension === 'cjs' ||
    extension === 'mjs'
  ) {
    return extension
  }
  return 'js'
}

const EMPTY_NAMES: ReadonlySet<string> = new Set()

function analyzeScript(file: DiscoveredFile, extraCalls: ReadonlySet<string>): AnalyzedFile | null {
  const result = scanScript({
    path: file.display,
    language: file.language,
    text: file.text,
    offset: 0,
    lineOffset: 0,
    columnOffset: 0,
    flavor: scriptFlavor(file.extension),
    extraCalls,
  })
  if (result === null) return null
  return {
    file,
    calls: result.calls,
    tags: [],
    syntaxErrors: result.syntaxErrors,
    module: result.module,
    importInsertAt: result.importInsertAt,
    headEnd: null,
    takenNames: result.takenNames,
  }
}

function analyzeHtml(file: DiscoveredFile, extraCalls: ReadonlySet<string>): AnalyzedFile {
  const result = scanHtml(file.display, file.text, extraCalls)
  return {
    file,
    calls: result.calls,
    tags: result.tags,
    syntaxErrors: result.syntaxErrors,
    module: false,
    importInsertAt: 0,
    headEnd: result.headEnd,
    takenNames: EMPTY_NAMES,
  }
}

function analyzeApp(file: DiscoveredFile, extraCalls: ReadonlySet<string>): AnalyzedFile | null {
  if (
    file.language !== 'swift' &&
    file.language !== 'kotlin' &&
    file.language !== 'java' &&
    file.language !== 'dart'
  ) {
    return null
  }
  const calls = scanApp({ path: file.display, language: file.language, text: file.text, extraCalls })
  if (calls === null) return null
  return {
    file,
    calls,
    tags: [],
    syntaxErrors: false,
    module: false,
    importInsertAt: 0,
    headEnd: null,
    takenNames: EMPTY_NAMES,
  }
}

function analyzeOne(file: DiscoveredFile, extraCalls: ReadonlySet<string>): AnalyzedFile | null | 'ignored' {
  if (file.language === 'js' || file.language === 'ts') return analyzeScript(file, extraCalls)
  if (file.language === 'html') return analyzeHtml(file, extraCalls)
  if (file.language === 'json' || file.language === 'css') return 'ignored'
  return analyzeApp(file, extraCalls)
}

const PLATFORM_OF: Readonly<Record<string, LoggerPlatform>> = {
  js: 'web',
  ts: 'web',
  html: 'web',
  swift: 'ios',
  kotlin: 'android',
  java: 'android',
  dart: 'flutter',
}

export function analyze(files: readonly DiscoveredFile[], extraCalls: ReadonlySet<string>): Analysis {
  const analyzed: AnalyzedFile[] = []
  const unparseable: UnreadableSource[] = []
  const platforms = new Set<LoggerPlatform>()
  for (const file of files) {
    let result: AnalyzedFile | null | 'ignored'
    try {
      result = analyzeOne(file, extraCalls)
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
      result = null
    }
    if (result === 'ignored') continue
    if (result === null) {
      unparseable.push({ path: file.display, reason: 'unparseable' })
      continue
    }
    analyzed.push(result)
    const platform = Object.hasOwn(PLATFORM_OF, file.language) ? PLATFORM_OF[file.language] : undefined
    if (platform !== undefined && (result.calls.length > 0 || result.tags.length > 0)) platforms.add(platform)
  }
  const order: readonly LoggerPlatform[] = ['web', 'ios', 'android', 'flutter']
  return { files: analyzed, unparseable, platforms: order.filter((platform) => platforms.has(platform)) }
}
