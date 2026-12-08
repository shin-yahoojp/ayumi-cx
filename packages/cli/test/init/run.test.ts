import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { INIT_FLAGS } from '../../src/init/collect.js'
import { runInit } from '../../src/init/command.js'
import { helpRequested, parseArgs } from '../../src/io/args.js'
import { langFromLocale } from '../../src/io/lang.js'
import { runCli } from '../../src/io/run.js'
import { CancelledError } from '../../src/io/types.js'
import { CLI_VERSION } from '../../src/io/version.js'
import { runMigrate } from '../../src/migrate/command.js'
import { MemoryIo } from '../support/memory-io.js'

describe('runCli', () => {
  it('maps an unexpected error to exit code 1 without its message', async () => {
    const io = new MemoryIo()
    const code = await runCli(['boom'], io, {
      boom: async () => {
        throw new Error('secret-value-in-message')
      },
    })
    expect(code).toBe(1)
    expect(io.output()).not.toContain('secret-value-in-message')
    expect(io.stderr.join('')).toContain('(Error)')
  })

  it('maps a cancellation to exit code 3', async () => {
    const io = new MemoryIo()
    expect(
      await runCli(['stop'], io, {
        stop: async () => {
          throw new CancelledError()
        },
      }),
    ).toBe(3)
  })

  it('does not treat inherited names as commands', async () => {
    const io = new MemoryIo()
    expect(await runCli(['constructor'], io, {})).toBe(2)
    expect(await runCli(['__proto__'], io, {})).toBe(2)
  })

  it('reports the version of the package', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      version: string
    }
    expect(CLI_VERSION).toBe(manifest.version)
  })
})

describe('parseArgs and the locale', () => {
  it('reads switches and values', () => {
    const parsed = parseArgs(['--a', 'x', '--b', '--c=y=z'], {
      '--a': 'string',
      '--b': 'boolean',
      '--c': 'string',
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.strings.get('--a')).toBe('x')
    expect(parsed.strings.get('--c')).toBe('y=z')
    expect(parsed.switches.has('--b')).toBe(true)
  })

  it('does not echo control characters of an unknown argument', () => {
    const parsed = parseArgs(['--x\u001b[31m'], {})
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(JSON.stringify(parsed.problem)).not.toContain('\u001b')
  })

  it('chooses Japanese only for a Japanese locale', () => {
    expect(langFromLocale('ja_JP.UTF-8')).toBe('ja')
    expect(langFromLocale('ja-JP')).toBe('ja')
    expect(langFromLocale('ja')).toBe('ja')
    expect(langFromLocale('jam')).toBe('en')
    expect(langFromLocale('en_US.UTF-8')).toBe('en')
  })
})

const COMMANDS = { init: runInit, migrate: runMigrate }

const MIGRATE_FLAGS = [
  '--source',
  '--stdin',
  '--input-type',
  '--receiver',
  '--call',
  '--tag-origin',
  '--definitions',
  '--all',
  '--env',
  '--endpoint',
  '--client-key',
  '--out',
  '--platforms',
  '--dry-run',
  '--yes',
  '--apply',
  '--force',
  '--agent-plan',
  '--format',
  '--non-interactive',
  '--lang',
  '--help',
]

async function cli(argv: readonly string[]): Promise<{ io: MemoryIo; code: number }> {
  const io = new MemoryIo()
  const code = await runCli(argv, io, COMMANDS)
  return { io, code }
}

describe('help of each command', () => {
  it.each([
    ['init', '--help'],
    ['init', '-h'],
    ['migrate', '--help'],
    ['migrate', '-h'],
  ])('%s %s prints the usage of the command and exits 0 without writing', async (command, flag) => {
    const { io, code } = await cli([command, flag])
    expect(code).toBe(0)
    expect(io.stdout.join('\n')).toContain(`Usage: ayumi-cx ${command} [options]`)
    expect(io.stderr).toEqual([])
    expect(io.fs.writes).toBe(0)
    expect(io.asked).toEqual([])
  })

  it.each([
    ['init', '--bogus', '--help'],
    ['init', '--cloud', 'mars', '-h'],
    ['init', '--project', '--help'],
    ['migrate', '--source', 'src', '--help'],
    ['migrate', '--apply', '--dry-run', '--help'],
    ['migrate', '--unknown', '-h'],
  ])('help wins over the other arguments: %s %s %s', async (...argv) => {
    const { io, code } = await cli(argv)
    expect(code).toBe(0)
    expect(io.stdout.join('\n')).toContain(`Usage: ayumi-cx ${argv[0]} [options]`)
    expect(io.stderr).toEqual([])
  })

  it('treats -h given as the value of a flag as that value, not as help', async () => {
    const { io, code } = await cli(['init', '--non-interactive', '--project', '-h'])
    expect(code).toBe(2)
    expect(io.stdout.join('\n')).not.toContain('Usage:')
    expect(helpRequested(['--out', '-h'], (flag) => flag === '--out')).toBe(false)
    expect(helpRequested(['--out=-h'], (flag) => flag === '--out')).toBe(false)
    expect(helpRequested(['--stdin', '-h'], (flag) => flag === '--out')).toBe(true)
  })

  it.each(['init', 'migrate'])('%s refuses a value given to --help', async (command) => {
    const { io, code } = await cli([command, '--help=yes'])
    expect(code).toBe(2)
    expect(io.stdout).toEqual([])
  })

  it('lists every flag of init in both languages', async () => {
    for (const lang of ['en', 'ja']) {
      const { io } = await cli(['init', '--help', '--lang', lang])
      const text = io.stdout.join('\n')
      for (const flag of Object.keys(INIT_FLAGS)) {
        if (flag !== '--help') expect(text).toContain(flag)
      }
    }
  })

  it('lists every flag of migrate in both languages', async () => {
    for (const lang of ['en', 'ja']) {
      const { io } = await cli(['migrate', '--help', '--lang', lang])
      const text = io.stdout.join('\n')
      for (const flag of MIGRATE_FLAGS) expect(text).toContain(flag)
    }
  })

  it('prints the Japanese help with --lang ja', async () => {
    expect((await cli(['migrate', '-h', '--lang', 'ja'])).io.stdout.join('\n')).toContain(
      '使い方: ayumi-cx migrate',
    )
    expect((await cli(['init', '--help', '--lang=ja'])).io.stdout.join('\n')).toContain(
      '使い方: ayumi-cx init',
    )
  })

  it('accepts --lang before the command and before --help', async () => {
    const top = await cli(['--lang', 'ja', '--help'])
    expect(top.code).toBe(0)
    expect(top.io.stdout.join('\n')).toContain('使い方: ayumi-cx <コマンド>')
    const short = await cli(['-h'])
    expect(short.code).toBe(0)
    expect(short.io.stdout.join('\n')).toContain('Usage: ayumi-cx <command>')
    const command = await cli(['--lang=ja', 'migrate', '--help'])
    expect(command.code).toBe(0)
    expect(command.io.stdout.join('\n')).toContain('使い方: ayumi-cx migrate')
    const missing = await cli(['--lang', 'ja'])
    expect(missing.code).toBe(2)
  })
})
