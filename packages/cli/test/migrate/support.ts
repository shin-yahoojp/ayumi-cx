import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runCli } from '../../src/io/run.js'
import { runMigrate } from '../../src/migrate/command.js'
import { MemoryIo } from '../support/memory-io.js'
import type { MemoryIoOptions } from '../support/memory-io.js'

export const ROOT = '/work'
const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url))

function ensureDirectories(io: MemoryIo, path: string): void {
  let current = ''
  for (const segment of path.split('/').slice(1)) {
    current += `/${segment}`
    if (io.fs.entries.get(current) === undefined) io.fs.addDirectory(current)
  }
}

export function addFile(io: MemoryIo, path: string, content: string): void {
  ensureDirectories(io, path.slice(0, path.lastIndexOf('/')))
  io.fs.addFile(path, content)
}

function copyTree(io: MemoryIo, from: string, to: string): void {
  ensureDirectories(io, to)
  for (const name of readdirSync(from).sort()) {
    const source = join(from, name)
    if (statSync(source).isDirectory()) copyTree(io, source, `${to}/${name}`)
    else io.fs.addFile(`${to}/${name}`, readFileSync(source, 'utf8'))
  }
}

export function fixtureText(relative: string): string {
  return readFileSync(join(FIXTURES, relative), 'utf8')
}

export function withFixtures(
  options: MemoryIoOptions = {},
  names: readonly string[] = FIXTURE_NAMES,
): MemoryIo {
  const io = new MemoryIo(options)
  for (const name of names) copyTree(io, join(FIXTURES, name), `${ROOT}/${name}`)
  return io
}

export const FIXTURE_NAMES = ['web-bundler', 'html-site', 'swift-app', 'kotlin-app', 'flutter-app']

export function sourceArgs(names: readonly string[] = FIXTURE_NAMES): string[] {
  return names.flatMap((name) => ['--source', name])
}

export async function migrate(io: MemoryIo, argv: readonly string[]): Promise<number> {
  return runCli(['migrate', ...argv], io, { migrate: runMigrate })
}

export function sourceSnapshot(io: MemoryIo): string {
  return JSON.stringify(
    [...io.fs.entries]
      .filter(([path]) => !path.startsWith(`${ROOT}/ayumi-migration`))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  )
}

export function outFile(io: MemoryIo, relative: string): string {
  const file = io.fs.file(`${ROOT}/ayumi-migration/${relative}`)
  if (file === undefined) throw new Error(`missing output ${relative}`)
  return file.content
}

export function outJson(io: MemoryIo, relative: string): Record<string, unknown> {
  return JSON.parse(outFile(io, relative)) as Record<string, unknown>
}
