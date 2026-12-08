import { sha256Hex, utf8Encode } from '@ayumi-cx/core'
import { shownArgument } from '../io/args.js'
import type { Lang } from '../io/lang.js'
import { ensureDirectory, joinPath, pathSegments, readInside, resolveRoot, writeInside } from '../io/paths.js'
import type { CliIo } from '../io/types.js'
import { message } from './messages.js'

const FILE_MODE = 0o644
const DIRECTORY_MODE = 0o755
const MAX_PREVIOUS_BYTES = 8 * 1024 * 1024
const MAX_GENERATED_BYTES = 64 * 1024 * 1024

export interface OutputTarget {
  readonly parent: string
  readonly name: string
  readonly absolute: string
}

export class OutputPathError extends Error {
  override readonly name = 'OutputPathError'
}

function splitParent(cwd: string, out: string): { parent: string; name: string } {
  const absolute = out.startsWith('/') ? out : `${cwd.endsWith('/') ? cwd.slice(0, -1) : cwd}/${out}`
  const trimmed = absolute.replace(/\/+$/, '')
  const slash = trimmed.lastIndexOf('/')
  return { parent: trimmed.slice(0, slash) || '/', name: trimmed.slice(slash + 1) }
}

export async function resolveOutput(io: CliIo, out: string): Promise<OutputTarget> {
  const { parent, name } = splitParent(io.cwd, out)
  if (name === '' || name === '.' || name === '..') throw new OutputPathError(out)
  pathSegments(name)
  const realParent = await resolveRoot(io.fs, io.cwd, parent)
  const absolute = joinPath(realParent, [name])
  const entry = await io.fs.lstat(absolute)
  if (entry !== null && entry.kind !== 'directory') throw new OutputPathError(out)
  return { parent: realParent, name, absolute }
}

async function previousHashes(io: CliIo, target: OutputTarget): Promise<Record<string, string>> {
  const entry = await io.fs.lstat(target.absolute)
  if (entry === null) return Object.create(null) as Record<string, string>
  const text = await readInside(io.fs, target.absolute, 'report.json', MAX_PREVIOUS_BYTES)
  const hashes = Object.create(null) as Record<string, string>
  if (text === null) return hashes
  try {
    const parsed: unknown = JSON.parse(text)
    const files =
      typeof parsed === 'object' && parsed !== null ? (parsed as { files?: unknown }).files : undefined
    if (typeof files !== 'object' || files === null) return hashes
    for (const [path, hash] of Object.entries(files)) {
      if (
        typeof hash === 'string' &&
        /^[0-9a-f]{64}$/.test(hash) &&
        !['__proto__', 'prototype', 'constructor'].includes(path)
      ) {
        hashes[path] = hash
      }
    }
  } catch {
    return hashes
  }
  return hashes
}

export async function hashFiles(files: ReadonlyMap<string, string>): Promise<Record<string, string>> {
  const hashes = Object.create(null) as Record<string, string>
  for (const [path, content] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    hashes[path] = await sha256Hex(utf8Encode(content))
  }
  return hashes
}

export async function writeOutput(
  io: CliIo,
  lang: Lang,
  target: OutputTarget,
  files: ReadonlyMap<string, string>,
  hashes: Readonly<Record<string, string>>,
): Promise<void> {
  let total = 0
  for (const [path, content] of files) {
    pathSegments(path)
    total += content.length
  }
  if (total > MAX_GENERATED_BYTES) throw new RangeError('the generated output is too large')
  const previous = await previousHashes(io, target)
  await io.fs.mkdir(target.absolute, DIRECTORY_MODE)
  const root = await resolveRoot(io.fs, io.cwd, target.absolute)
  for (const [path, content] of files) {
    const existing = await readInside(io.fs, root, path, MAX_PREVIOUS_BYTES).catch((error: unknown) => {
      if (error instanceof RangeError || error instanceof TypeError) return ''
      throw error
    })
    if (existing !== null && existing !== content && path !== 'report.json' && path !== 'import.json') {
      const known = Object.hasOwn(previous, path) ? previous[path] : undefined
      if (known === undefined || known !== (await sha256Hex(utf8Encode(existing)))) {
        io.err(message(lang, 'replacing', shownArgument(path)))
      }
    }
  }
  for (const path of Object.keys(previous)) {
    if (path.startsWith('patches/') && !Object.hasOwn(hashes, path))
      io.err(message(lang, 'stalePatch', shownArgument(path)))
  }
  for (const [path, content] of files) {
    const slash = path.lastIndexOf('/')
    if (slash > 0) await ensureDirectory(io.fs, root, path.slice(0, slash), DIRECTORY_MODE)
    await writeInside(io.fs, root, path, content, FILE_MODE)
  }
}
