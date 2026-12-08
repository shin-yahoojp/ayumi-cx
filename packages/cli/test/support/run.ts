import { runInit } from '../../src/init/command.js'
import { runCli } from '../../src/io/run.js'
import { MemoryIo } from './memory-io.js'
import type { MemoryIoOptions } from './memory-io.js'

export const ROOT = '/work'
export const ADMIN_EMAIL = 'owner@example.com'
export const STRONG_PASSWORD = 'Correct-Horse-Battery-9'

export async function run(argv: readonly string[], io: MemoryIo): Promise<number> {
  return runCli(argv, io, { init: runInit })
}

export async function init(
  argv: readonly string[],
  options: MemoryIoOptions = {},
): Promise<{ io: MemoryIo; code: number }> {
  const io = new MemoryIo(options)
  const code = await run(['init', ...argv], io)
  return { io, code }
}

export function localArgs(env = 'dev'): string[] {
  return [
    '--non-interactive',
    '--cloud',
    'local',
    '--env',
    env,
    '--clients',
    'web,ios,android,flutter',
    '--allowed-origins',
    'http://localhost:3000',
    '--admin-email',
    ADMIN_EMAIL,
  ]
}

export function envPath(env: string, name: string): string {
  return `${ROOT}/environments/${env}/${name}`
}

export function parseEnv(content: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const line of content.trimEnd().split('\n')) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)='([^']*)'$/.exec(line)
    if (match === null) throw new Error(`not a NAME='value' line: ${line}`)
    values.set(match[1]!, match[2]!)
  }
  return values
}

export function readJson(io: MemoryIo, path: string): Record<string, unknown> {
  const file = io.fs.file(path)
  if (file === undefined) throw new Error(`missing ${path}`)
  return JSON.parse(file.content) as Record<string, unknown>
}

export function generatedPasswords(io: MemoryIo, env: string): Map<string, string> {
  const content = io.fs.file(envPath(env, 'initial-password.txt'))?.content ?? ''
  const passwords = new Map<string, string>()
  for (const line of content.split('\n')) {
    if (line === '') continue
    const space = line.indexOf(' ')
    passwords.set(line.slice(0, space), line.slice(space + 1))
  }
  return passwords
}

export function passwordIn(io: MemoryIo, env: string): string {
  const passwords = [...generatedPasswords(io, env).values()]
  if (passwords.length !== 1) throw new Error(`expected one generated password, found ${passwords.length}`)
  return passwords[0] ?? ''
}
