import { execFile } from 'node:child_process'
import { randomBytes as nodeRandomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, lstat, mkdir, open, opendir, readFile, realpath, rename, unlink } from 'node:fs/promises'
import * as clack from '@clack/prompts'
import { CancelledError } from './types.js'
import type { CliFs, CliIo, ClientAsset, EntryKind, GitFileState, Prompter, Validator } from './types.js'

function unwrap<T>(value: T): Exclude<T, symbol> {
  if (clack.isCancel(value) || typeof value === 'symbol') throw new CancelledError()
  return value as Exclude<T, symbol>
}

function adapt(
  validate: Validator | undefined,
): ((value: string | undefined) => string | undefined) | undefined {
  if (validate === undefined) return undefined
  return (value) => validate(value ?? '')
}

const prompter: Prompter = {
  async text(options) {
    const answer = await clack.text({
      message: options.message,
      ...(options.initialValue === undefined ? {} : { initialValue: options.initialValue }),
      ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
      validate: adapt(options.validate),
    })
    return unwrap(answer)
  },
  async password(options) {
    const answer = await clack.password({
      message: options.message,
      validate: adapt(options.validate),
      clearOnError: true,
    })
    return unwrap(answer)
  },
  async confirm(options) {
    return unwrap(await clack.confirm({ ...options }))
  },
  async select(options) {
    const chosen = await clack.select<string>({
      message: options.message,
      options: options.options.map((option) => ({ ...option })),
      ...(options.initialValue === undefined ? {} : { initialValue: options.initialValue }),
    })
    const value = unwrap(chosen)
    const found = options.options.find((option) => option.value === value)
    if (found === undefined) throw new CancelledError()
    return found.value
  },
  async multiselect(options) {
    const chosen = await clack.multiselect<string>({
      message: options.message,
      options: options.options.map((option) => ({ ...option })),
      required: options.required,
      ...(options.initialValues === undefined ? {} : { initialValues: [...options.initialValues] }),
    })
    const values = unwrap(chosen)
    return options.options.filter((option) => values.includes(option.value)).map((option) => option.value)
  },
  note(message, title) {
    clack.note(message, title)
  },
}

function entryKind(stats: {
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
}): EntryKind {
  if (stats.isSymbolicLink()) return 'symlink'
  if (stats.isFile()) return 'file'
  if (stats.isDirectory()) return 'directory'
  return 'other'
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}

const nodeFs: CliFs = {
  async lstat(path) {
    try {
      const stats = await lstat(path)
      return { kind: entryKind(stats), mode: stats.mode & 0o777 }
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
  },
  async realpath(path) {
    return realpath(path)
  },
  async readFile(path, maxBytes) {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const stats = await handle.stat()
      if (!stats.isFile() || stats.size > maxBytes)
        throw new RangeError('the file is too large or not a file')
      const bytes = await handle.readFile()
      if (bytes.byteLength > maxBytes) throw new RangeError('the file is too large')
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } finally {
      await handle.close()
    }
  },
  async mkdir(path, mode) {
    try {
      await mkdir(path, { mode })
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    }
  },
  async writeFileAtomic(path, content, mode) {
    const temporary = `${path}.${nodeRandomBytes(8).toString('hex')}.tmp`
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW
    const handle = await open(temporary, flags, mode)
    try {
      await handle.chmod(mode)
      await handle.writeFile(content, 'utf8')
      await handle.sync()
      await handle.close()
      await rename(temporary, path)
      await chmod(path, mode)
    } catch (error) {
      await handle.close().catch(() => undefined)
      await unlink(temporary).catch(() => undefined)
      throw error
    }
  },
  async readDirectory(path, maxEntries) {
    const names: string[] = []
    const directory = await opendir(path)
    for await (const entry of directory) {
      if (names.length >= maxEntries) {
        await directory.close().catch(() => undefined)
        throw new RangeError('the directory has too many entries')
      }
      names.push(entry.name)
    }
    return names.sort()
  },
}

const GIT_TIMEOUT_MS = 30_000
const GIT_MAX_OUTPUT = 1024 * 1024
const GIT_SAFE_OPTIONS = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'protocol.allow=never',
  '--no-optional-locks',
]

interface GitResult {
  readonly status: number | 'missing'
  readonly stdout: string
  readonly stderr: string
}

function runGit(args: readonly string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...GIT_SAFE_OPTIONS, ...args],
      {
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_OUTPUT,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? '',
          LC_ALL: 'C',
          GIT_TERMINAL_PROMPT: '0',
          GIT_NO_LAZY_FETCH: '1',
        },
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ status: 0, stdout, stderr })
          return
        }
        const missing = 'code' in error && error.code === 'ENOENT'
        const status = missing ? 'missing' : typeof error.code === 'number' ? error.code : 1
        resolve({ status, stdout: '', stderr })
      },
    )
  })
}

async function objectId(directory: string, args: readonly string[]): Promise<string | null> {
  const result = await runGit(['-C', directory, ...args])
  if (result.status !== 0) return null
  const id = result.stdout.trim()
  return /^[0-9a-f]{40,64}$/.test(id) ? id : null
}

// Only plumbing that never runs filters, hooks or other configured programs may be used here:
// the scanned repository and its configuration are untrusted.
async function gitFileState(file: string): Promise<GitFileState> {
  const slash = file.lastIndexOf('/')
  if (slash < 0) return 'unknown'
  const directory = slash === 0 ? '/' : file.slice(0, slash)
  const name = `./${file.slice(slash + 1)}`
  const inside = await runGit(['-C', directory, 'rev-parse', '--is-inside-work-tree'])
  if (inside.status === 'missing') return 'unknown'
  if (inside.status !== 0) return inside.stderr.includes('not a git repository') ? 'outside' : 'unknown'
  if (inside.stdout.trim() !== 'true') return 'unknown'
  const worktree = await objectId(directory, ['hash-object', '--no-filters', '--', name])
  if (worktree === null) return 'unknown'
  const staged = await objectId(directory, ['rev-parse', '--verify', '--quiet', `:0:${name}`])
  const committed = await objectId(directory, ['rev-parse', '--verify', '--quiet', `HEAD:${name}`])
  return staged === worktree && committed === worktree ? 'clean' : 'changed'
}

const ASSET_PATTERN = /^(?:web|ios|android|flutter)\/[A-Za-z.]{1,32}$/

export interface NodeIoOptions {
  readonly assetDirectory: string
  readonly stdinIsTerminal: boolean
  readonly stdoutIsTerminal: boolean
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly cwd: string
  readonly stdin: AsyncIterable<unknown>
  readonly writeOut: (text: string) => void
  readonly writeErr: (text: string) => void
}

async function readLimited(stream: AsyncIterable<unknown>, maxBytes: number): Promise<string> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of stream) {
    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : (chunk as Uint8Array)
    total += bytes.byteLength
    if (total > maxBytes) throw new RangeError('standard input is too long')
    chunks.push(bytes)
  }
  const joined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(joined)
}

function systemLocale(environment: NodeIoOptions['environment']): string {
  for (const name of ['LC_ALL', 'LC_MESSAGES', 'LANG']) {
    const value = environment[name]
    if (value !== undefined && value !== '' && value !== 'C' && value !== 'POSIX') return value
  }
  return Intl.DateTimeFormat().resolvedOptions().locale
}

export function createNodeIo(options: NodeIoOptions): CliIo {
  return {
    cwd: options.cwd,
    interactive: options.stdinIsTerminal && options.stdoutIsTerminal,
    out(line) {
      options.writeOut(`${line}\n`)
    },
    err(line) {
      options.writeErr(`${line}\n`)
    },
    prompts: prompter,
    readStdin(maxBytes) {
      return readLimited(options.stdin, maxBytes)
    },
    randomBytes(length) {
      return new Uint8Array(nodeRandomBytes(length))
    },
    now() {
      return Date.now()
    },
    systemTimezone() {
      return Intl.DateTimeFormat().resolvedOptions().timeZone
    },
    systemLocale() {
      return systemLocale(options.environment)
    },
    fs: nodeFs,
    async readAsset(name: ClientAsset) {
      if (!ASSET_PATTERN.test(name)) throw new RangeError('unknown client file')
      return readFile(`${options.assetDirectory}/${name}`, 'utf8')
    },
    gitFileState,
  }
}
