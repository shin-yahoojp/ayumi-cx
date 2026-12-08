export const EXIT_SUCCESS = 0
export const EXIT_FAILURE = 1
export const EXIT_INVALID = 2
export const EXIT_CANCELLED = 3

export type ExitCode = typeof EXIT_SUCCESS | typeof EXIT_FAILURE | typeof EXIT_INVALID | typeof EXIT_CANCELLED

export class CancelledError extends Error {
  override readonly name = 'CancelledError'

  constructor() {
    super('cancelled by the user')
  }
}

export type Validator = (value: string) => string | undefined

export interface PromptOption<V extends string> {
  readonly value: V
  readonly label: string
  readonly hint?: string
}

export interface Prompter {
  text(options: {
    readonly message: string
    readonly initialValue?: string
    readonly placeholder?: string
    readonly validate?: Validator
  }): Promise<string>
  password(options: { readonly message: string; readonly validate?: Validator }): Promise<string>
  confirm(options: { readonly message: string; readonly initialValue?: boolean }): Promise<boolean>
  select<V extends string>(options: {
    readonly message: string
    readonly options: readonly PromptOption<V>[]
    readonly initialValue?: V
  }): Promise<V>
  multiselect<V extends string>(options: {
    readonly message: string
    readonly options: readonly PromptOption<V>[]
    readonly initialValues?: readonly V[]
    readonly required: boolean
  }): Promise<V[]>
  note(message: string, title: string): void
}

export type EntryKind = 'file' | 'directory' | 'symlink' | 'other'

export interface CliFs {
  lstat(path: string): Promise<{ readonly kind: EntryKind; readonly mode: number } | null>
  realpath(path: string): Promise<string>
  readFile(path: string, maxBytes: number): Promise<string>
  mkdir(path: string, mode: number): Promise<void>
  writeFileAtomic(path: string, content: string, mode: number): Promise<void>
  readDirectory(path: string, maxEntries: number): Promise<string[]>
}

export type GitFileState = 'outside' | 'clean' | 'changed' | 'unknown'

export type ClientAsset =
  | 'web/ayumi.mjs'
  | 'web/ayumi.d.mts'
  | 'web/manifest.json'
  | 'ios/Ayumi.swift'
  | 'android/Ayumi.kt'
  | 'flutter/ayumi.dart'

export const CLIENT_ASSETS: readonly ClientAsset[] = [
  'web/ayumi.mjs',
  'web/ayumi.d.mts',
  'web/manifest.json',
  'ios/Ayumi.swift',
  'android/Ayumi.kt',
  'flutter/ayumi.dart',
]

export interface CliIo {
  readonly cwd: string
  readonly interactive: boolean
  out(line: string): void
  err(line: string): void
  readonly prompts: Prompter
  readStdin(maxBytes: number): Promise<string>
  randomBytes(length: number): Uint8Array
  now(): number
  systemTimezone(): string
  systemLocale(): string
  readonly fs: CliFs
  readAsset(name: ClientAsset): Promise<string>
  gitFileState(file: string): Promise<GitFileState>
}

export type Command = (argv: string[], io: CliIo) => Promise<number>
