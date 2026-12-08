import { joinPath } from '../io/paths.js'
import type { CliFs } from '../io/types.js'
import type { SourceLanguage, UnreadableSource } from './model.js'

export const MAX_SOURCE_BYTES = 1024 * 1024
const MAX_FILES = 20_000
const MAX_DEPTH = 48
const MAX_DIRECTORY_ENTRIES = 50_000

export const SKIPPED_DIRECTORIES: readonly string[] = [
  'node_modules',
  '.git',
  'dist',
  'build',
  'Pods',
  '.gradle',
  '.dart_tool',
  'vendor',
  'DerivedData',
]

const EXTENSIONS: Readonly<Record<string, SourceLanguage>> = {
  js: 'js',
  jsx: 'js',
  mjs: 'js',
  cjs: 'js',
  ts: 'ts',
  tsx: 'ts',
  html: 'html',
  htm: 'html',
  swift: 'swift',
  kt: 'kotlin',
  java: 'java',
  dart: 'dart',
  css: 'css',
  json: 'json',
}

export interface DiscoveredFile {
  readonly root: string
  readonly relative: string
  readonly display: string
  readonly absolute: string
  readonly language: SourceLanguage
  readonly extension: string
  readonly text: string
}

export interface Discovery {
  readonly files: DiscoveredFile[]
  readonly skipped: UnreadableSource[]
  readonly truncated: boolean
  readonly explicit: ReadonlySet<string>
}

export function languageOf(name: string): { language: SourceLanguage; extension: string } | null {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  const extension = name.slice(dot + 1).toLowerCase()
  const language = Object.hasOwn(EXTENSIONS, extension) ? EXTENSIONS[extension] : undefined
  return language === undefined ? null : { language, extension }
}

export function displayPath(cwd: string, absolute: string): string {
  const base = cwd.endsWith('/') ? cwd : `${cwd}/`
  return absolute.startsWith(base) ? absolute.slice(base.length) : absolute
}

function readFailure(error: unknown): UnreadableSource['reason'] {
  if (error instanceof RangeError) return 'too_large'
  if (error instanceof TypeError) return 'not_utf8'
  return 'unreadable'
}

class Walker {
  readonly files: DiscoveredFile[] = []
  readonly skipped: UnreadableSource[] = []
  truncated = false
  private readonly seen = new Set<string>()

  constructor(
    private readonly fs: CliFs,
    private readonly cwd: string,
    private readonly excluded: string | null,
  ) {}

  async addFile(root: string, relative: string): Promise<void> {
    const absolute = relative === '' ? root : joinPath(root, relative.split('/'))
    if (this.seen.has(absolute)) return
    this.seen.add(absolute)
    const name = absolute.slice(absolute.lastIndexOf('/') + 1)
    const kind = languageOf(name)
    if (kind === null) return
    if (this.files.length >= MAX_FILES) {
      this.truncated = true
      return
    }
    const display = displayPath(this.cwd, absolute)
    try {
      const text = await this.fs.readFile(absolute, MAX_SOURCE_BYTES)
      this.files.push({ root, relative, display, absolute, ...kind, text })
    } catch (error) {
      this.skipped.push({ path: display, reason: readFailure(error) })
    }
  }

  async walk(root: string, relative: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH || this.truncated) {
      this.truncated = true
      return
    }
    const directory = relative === '' ? root : joinPath(root, relative.split('/'))
    let names: string[]
    try {
      names = await this.fs.readDirectory(directory, MAX_DIRECTORY_ENTRIES)
    } catch {
      this.skipped.push({ path: displayPath(this.cwd, directory), reason: 'unreadable' })
      return
    }
    for (const name of names) {
      const childRelative = relative === '' ? name : `${relative}/${name}`
      const entry = await this.fs.lstat(joinPath(directory, [name]))
      if (entry === null) continue
      if (entry.kind === 'symlink') {
        this.skipped.push({ path: displayPath(this.cwd, joinPath(directory, [name])), reason: 'symlink' })
        continue
      }
      if (entry.kind === 'directory') {
        const skipped = SKIPPED_DIRECTORIES.includes(name) || joinPath(directory, [name]) === this.excluded
        if (!skipped) await this.walk(root, childRelative, depth + 1)
        continue
      }
      if (entry.kind === 'file') await this.addFile(root, childRelative)
    }
  }
}

export type SourceProblem = 'missing' | 'symlink' | 'not_supported' | 'inside_output'

export class SourceError extends Error {
  override readonly name = 'SourceError'

  constructor(
    readonly problem: SourceProblem,
    readonly source: string,
  ) {
    super(problem)
  }
}

function absoluteOf(cwd: string, source: string): string {
  if (source.startsWith('/')) return source
  const segments = source.split('/').filter((segment) => segment !== '' && segment !== '.')
  return joinPath(cwd, segments)
}

function isInside(path: string, directory: string | null): boolean {
  return directory !== null && (path === directory || path.startsWith(`${directory}/`))
}

export async function discover(
  fs: CliFs,
  cwd: string,
  sources: readonly string[],
  excluded: string | null,
): Promise<Discovery> {
  const walker = new Walker(fs, cwd, excluded)
  const explicit = new Set<string>()
  for (const source of sources) {
    const requested = absoluteOf(cwd, source)
    const entry = await fs.lstat(requested)
    if (entry === null) throw new SourceError('missing', source)
    if (entry.kind === 'symlink') throw new SourceError('symlink', source)
    const real = await fs.realpath(requested)
    if (isInside(real, excluded)) throw new SourceError('inside_output', source)
    if (entry.kind === 'directory') {
      await walker.walk(real, '', 0)
      continue
    }
    if (entry.kind !== 'file') throw new SourceError('not_supported', source)
    const slash = real.lastIndexOf('/')
    const name = real.slice(slash + 1)
    if (languageOf(name) === null) throw new SourceError('not_supported', source)
    explicit.add(real)
    await walker.addFile(real.slice(0, slash) || '/', name)
  }
  return { files: walker.files, skipped: walker.skipped, truncated: walker.truncated, explicit }
}
