import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { CancelledError } from '../../src/io/types.js'
import type { CliFs, CliIo, ClientAsset, EntryKind, GitFileState, Prompter } from '../../src/io/types.js'

export type Answer =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'password'; readonly value: string }
  | { readonly kind: 'confirm'; readonly value: boolean }
  | { readonly kind: 'select'; readonly value: string }
  | { readonly kind: 'multiselect'; readonly value: readonly string[] }
  | { readonly kind: 'cancel' }

interface Entry {
  kind: EntryKind
  mode: number
  content: string
  target: string
}

export class MemoryFs implements CliFs {
  readonly entries = new Map<string, Entry>()
  writes = 0

  constructor(root: string) {
    let path = ''
    for (const segment of root.split('/').slice(1)) {
      path += `/${segment}`
      this.entries.set(path, { kind: 'directory', mode: 0o755, content: '', target: '' })
    }
  }

  private parentOf(path: string): string {
    return path.slice(0, path.lastIndexOf('/')) || '/'
  }

  private requireParent(path: string): void {
    const parent = this.parentOf(path)
    if (parent === '/') return
    const entry = this.entries.get(parent)
    if (entry?.kind !== 'directory') throw Object.assign(new Error('missing parent'), { code: 'ENOENT' })
  }

  async lstat(path: string): Promise<{ kind: EntryKind; mode: number } | null> {
    const entry = this.entries.get(path)
    return entry === undefined ? null : { kind: entry.kind, mode: entry.mode }
  }

  async realpath(path: string): Promise<string> {
    const entry = this.entries.get(path)
    if (entry === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    return entry.kind === 'symlink' ? entry.target : path
  }

  async readFile(path: string, maxBytes: number): Promise<string> {
    const entry = this.entries.get(path)
    if (entry?.kind !== 'file') throw Object.assign(new Error('not a file'), { code: 'ELOOP' })
    if (new TextEncoder().encode(entry.content).byteLength > maxBytes) throw new RangeError('too large')
    return entry.content
  }

  async mkdir(path: string, mode: number): Promise<void> {
    this.requireParent(path)
    if (this.entries.has(path)) return
    this.entries.set(path, { kind: 'directory', mode, content: '', target: '' })
  }

  async writeFileAtomic(path: string, content: string, mode: number): Promise<void> {
    this.requireParent(path)
    this.writes += 1
    this.entries.set(path, { kind: 'file', mode, content, target: '' })
  }

  async readDirectory(path: string, maxEntries: number): Promise<string[]> {
    const entry = this.entries.get(path)
    if (entry?.kind !== 'directory') throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' })
    const prefix = path === '/' ? '/' : `${path}/`
    const names = [...this.entries.keys()]
      .filter((candidate) => candidate.startsWith(prefix) && !candidate.slice(prefix.length).includes('/'))
      .map((candidate) => candidate.slice(prefix.length))
      .filter((name) => name !== '')
    if (names.length > maxEntries) throw new RangeError('too many entries')
    return names.sort()
  }

  addFile(path: string, content: string, mode = 0o644): void {
    this.entries.set(path, { kind: 'file', mode, content, target: '' })
  }

  addDirectory(path: string): void {
    this.entries.set(path, { kind: 'directory', mode: 0o755, content: '', target: '' })
  }

  addSymlink(path: string, target: string): void {
    this.entries.set(path, { kind: 'symlink', mode: 0o777, content: '', target })
  }

  file(path: string): { content: string; mode: number } | undefined {
    const entry = this.entries.get(path)
    return entry?.kind === 'file' ? { content: entry.content, mode: entry.mode } : undefined
  }

  files(): string[] {
    return [...this.entries].filter(([, entry]) => entry.kind === 'file').map(([path]) => path)
  }

  snapshot(): string {
    return JSON.stringify([...this.entries].sort(([a], [b]) => a.localeCompare(b)))
  }
}

const CLIENT_SOURCES: Readonly<Record<ClientAsset, string>> = {
  'web/ayumi.mjs': '../../../clients/web/dist/ayumi.mjs',
  'web/ayumi.d.mts': '../../../clients/web/dist/ayumi.d.mts',
  'web/manifest.json': '../../../clients/web/releases/manifest.json',
  'ios/Ayumi.swift': '../../../clients/ios/Ayumi.swift',
  'android/Ayumi.kt': '../../../clients/android/Ayumi.kt',
  'flutter/ayumi.dart': '../../../clients/flutter/lib/ayumi.dart',
}

export async function readRealAsset(name: ClientAsset): Promise<string> {
  return readFile(fileURLToPath(new URL(CLIENT_SOURCES[name], import.meta.url)), 'utf8')
}

export interface MemoryIoOptions {
  readonly answers?: readonly Answer[]
  readonly interactive?: boolean
  readonly stdin?: string | null
  readonly timezone?: string
  readonly locale?: string
  readonly root?: string
  readonly git?: (file: string) => GitFileState
}

export class MemoryIo implements CliIo {
  readonly cwd: string
  readonly interactive: boolean
  readonly fs: MemoryFs
  readonly stdout: string[] = []
  readonly stderr: string[] = []
  readonly asked: string[] = []
  readonly rejectedAnswers: string[] = []
  readonly notes: string[] = []
  private readonly answers: Answer[]
  private readonly stdin: string | null
  private readonly timezone: string
  private readonly locale: string
  private counter = 0
  private readonly git: (file: string) => GitFileState
  stdinReads = 0
  gitQueries: string[] = []

  constructor(options: MemoryIoOptions = {}) {
    this.cwd = options.root ?? '/work'
    this.fs = new MemoryFs(this.cwd)
    this.interactive = options.interactive ?? false
    this.answers = [...(options.answers ?? [])]
    this.stdin = options.stdin ?? null
    this.timezone = options.timezone ?? 'Asia/Tokyo'
    this.locale = options.locale ?? 'en-US'
    this.git = options.git ?? (() => 'outside')
  }

  out(line: string): void {
    this.stdout.push(line)
  }

  err(line: string): void {
    this.stderr.push(line)
  }

  output(): string {
    return [...this.stdout, ...this.stderr, ...this.notes].join('\n')
  }

  remainingAnswers(): number {
    return this.answers.length
  }

  private next<K extends Answer['kind']>(kind: K, message: string): Extract<Answer, { kind: K }> {
    this.asked.push(message)
    const answer = this.answers.shift()
    if (answer === undefined) throw new Error(`no scripted answer for the prompt: ${message}`)
    if (answer.kind === 'cancel') throw new CancelledError()
    if (answer.kind !== kind)
      throw new Error(`expected a ${answer.kind} answer but the prompt is ${kind}: ${message}`)
    return answer as Extract<Answer, { kind: K }>
  }

  private validated(
    kind: 'text' | 'password',
    message: string,
    validate: ((value: string) => string | undefined) | undefined,
  ): string {
    for (;;) {
      const answer = this.next(kind, message)
      const problem = validate?.(answer.value)
      if (problem === undefined) return answer.value
      this.rejectedAnswers.push(problem)
    }
  }

  readonly prompts: Prompter = {
    text: async (options) => this.validated('text', options.message, options.validate),
    password: async (options) => this.validated('password', options.message, options.validate),
    confirm: async (options) => this.next('confirm', options.message).value,
    select: async (options) => {
      const answer = this.next('select', options.message)
      const found = options.options.find((option) => option.value === answer.value)
      if (found === undefined) throw new Error(`not an option: ${answer.value}`)
      return found.value
    },
    multiselect: async (options) => {
      const answer = this.next('multiselect', options.message)
      return options.options
        .filter((option) => answer.value.includes(option.value))
        .map((option) => option.value)
    },
    note: (message, title) => {
      this.notes.push(`${title}\n${message}`)
    },
  }

  async readStdin(maxBytes: number): Promise<string> {
    this.stdinReads += 1
    if (this.stdin === null) return ''
    if (new TextEncoder().encode(this.stdin).byteLength > maxBytes) throw new RangeError('too long')
    return this.stdin
  }

  randomBytes(length: number): Uint8Array {
    const bytes = new Uint8Array(length)
    for (let index = 0; index < length; index += 1) {
      this.counter = (this.counter * 1_103_515_245 + 12_345 + index) % 2_147_483_648
      bytes[index] = this.counter % 256
    }
    return bytes
  }

  now(): number {
    return Date.UTC(2026, 11, 4, 9, 0, 0)
  }

  systemTimezone(): string {
    return this.timezone
  }

  systemLocale(): string {
    return this.locale
  }

  async readAsset(name: ClientAsset): Promise<string> {
    return readRealAsset(name)
  }

  async gitFileState(file: string): Promise<GitFileState> {
    this.gitQueries.push(file)
    return this.git(file)
  }
}
