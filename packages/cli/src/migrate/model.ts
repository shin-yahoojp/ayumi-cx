export type SourceLanguage = 'js' | 'ts' | 'html' | 'swift' | 'kotlin' | 'java' | 'dart' | 'json' | 'css'

export type LoggerPlatform = 'web' | 'ios' | 'android' | 'flutter'

export const LOGGER_PLATFORMS: readonly LoggerPlatform[] = ['web', 'ios', 'android', 'flutter']

export type CallKind = 'event' | 'identity' | 'profile' | 'view'

export type ValueType = 'string' | 'number' | 'boolean' | 'unknown' | 'nested'

export interface SourceText {
  readonly path: string
  readonly language: SourceLanguage
  readonly text: string
}

export interface TextEdit {
  readonly start: number
  readonly end: number
  readonly text: string
}

export interface PropertyOccurrence {
  readonly key: string
  readonly type: ValueType
  readonly integer: boolean
  readonly keyStart: number
  readonly keyEnd: number
  readonly keyQuoted: boolean
  readonly valueStart: number
  readonly valueEnd: number
}

export type NotConvertedReason =
  | 'dynamic_name'
  | 'spread_argument'
  | 'properties_not_literal'
  | 'missing_argument'
  | 'syntax_errors'
  | 'duplicate_key'
  | 'view_arguments_with_code'

export interface CallCandidate {
  readonly kind: CallKind
  readonly group: string
  readonly receiver: string
  readonly method: string
  readonly shape: 'method' | 'command' | 'push'
  readonly file: string
  readonly language: SourceLanguage
  readonly line: number
  readonly column: number
  readonly start: number
  readonly end: number
  readonly nameText: string | null
  readonly properties: readonly PropertyOccurrence[] | null
  readonly propertiesStart: number | null
  readonly propertiesEnd: number | null
  readonly argumentSources: readonly string[]
  readonly statement: { readonly start: number; readonly end: number } | null
  readonly problem: NotConvertedReason | null
  readonly moduleContext: boolean
}

export interface UnreadableSource {
  readonly path: string
  readonly reason: 'too_large' | 'not_utf8' | 'symlink' | 'unparseable' | 'unsupported_path' | 'unreadable'
}

export interface ParsedFile {
  readonly path: string
  readonly language: SourceLanguage
  readonly calls: readonly CallCandidate[]
  readonly syntaxErrors: boolean
}
