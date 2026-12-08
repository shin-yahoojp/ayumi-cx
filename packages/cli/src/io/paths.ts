import type { CliFs } from './types.js'

export type PathProblem = 'invalid_path' | 'symlink' | 'not_a_directory' | 'not_a_file' | 'root_missing'

export class PathError extends Error {
  override readonly name = 'PathError'
  readonly problem: PathProblem
  readonly path: string

  constructor(problem: PathProblem, path: string) {
    super(`${problem}: ${path}`)
    this.problem = problem
    this.path = path
  }
}

const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$|^\.[A-Za-z0-9_][A-Za-z0-9._-]{0,62}$/
const MAX_SEGMENTS = 16

export function pathSegments(relative: string): string[] {
  const segments = relative.split('/')
  const valid =
    segments.length <= MAX_SEGMENTS &&
    segments.every((segment) => SEGMENT.test(segment) && !segment.includes('..'))
  if (!valid) throw new PathError('invalid_path', relative)
  return segments
}

export function joinPath(root: string, segments: readonly string[]): string {
  const base = root.endsWith('/') ? root.slice(0, -1) : root
  return segments.length === 0 ? base : `${base}/${segments.join('/')}`
}

export async function resolveRoot(fs: CliFs, cwd: string, out: string | null): Promise<string> {
  const requested = out === null ? cwd : out.startsWith('/') ? out : joinPath(cwd, [out])
  const entry = await fs.lstat(requested)
  if (entry === null) throw new PathError('root_missing', out ?? '.')
  const real = await fs.realpath(requested)
  const resolved = await fs.lstat(real)
  if (resolved?.kind !== 'directory') throw new PathError('not_a_directory', out ?? '.')
  return real
}

async function requireDirectory(fs: CliFs, path: string, relative: string): Promise<boolean> {
  const entry = await fs.lstat(path)
  if (entry === null) return false
  if (entry.kind === 'symlink') throw new PathError('symlink', relative)
  if (entry.kind !== 'directory') throw new PathError('not_a_directory', relative)
  return true
}

export async function ensureDirectory(
  fs: CliFs,
  root: string,
  relative: string,
  mode: number,
): Promise<void> {
  const segments = pathSegments(relative)
  for (let depth = 1; depth <= segments.length; depth += 1) {
    const part = segments.slice(0, depth)
    const path = joinPath(root, part)
    if (await requireDirectory(fs, path, part.join('/'))) continue
    await fs.mkdir(path, mode)
    if (!(await requireDirectory(fs, path, part.join('/')))) throw new PathError('not_a_directory', relative)
  }
}

async function checkParents(fs: CliFs, root: string, segments: readonly string[]): Promise<boolean> {
  for (let depth = 1; depth < segments.length; depth += 1) {
    const part = segments.slice(0, depth)
    if (!(await requireDirectory(fs, joinPath(root, part), part.join('/')))) return false
  }
  return true
}

export async function readInside(
  fs: CliFs,
  root: string,
  relative: string,
  maxBytes: number,
): Promise<string | null> {
  const segments = pathSegments(relative)
  if (!(await checkParents(fs, root, segments))) return null
  const path = joinPath(root, segments)
  const entry = await fs.lstat(path)
  if (entry === null) return null
  if (entry.kind === 'symlink') throw new PathError('symlink', relative)
  if (entry.kind !== 'file') throw new PathError('not_a_file', relative)
  return fs.readFile(path, maxBytes)
}

export async function writeInside(
  fs: CliFs,
  root: string,
  relative: string,
  content: string,
  mode: number,
): Promise<void> {
  const segments = pathSegments(relative)
  if (!(await checkParents(fs, root, segments))) throw new PathError('not_a_directory', relative)
  const path = joinPath(root, segments)
  const entry = await fs.lstat(path)
  if (entry?.kind === 'symlink') throw new PathError('symlink', relative)
  if (entry !== null && entry.kind !== 'file') throw new PathError('not_a_file', relative)
  await fs.writeFileAtomic(path, content, mode)
}
