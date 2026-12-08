import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { INIT_FLAGS } from '../src/init/collect.js'
import { runInit } from '../src/init/command.js'
import { runCli } from '../src/io/run.js'
import { runMigrate } from '../src/migrate/command.js'
import { MemoryIo } from './support/memory-io.js'

const SKILLS = ['ayumi-setup', 'ayumi-migrate'] as const
const OTHER_TOOLS_FLAGS = new Set(['--frozen-lockfile', '--env-file', '--version'])
const SECRET_FILES = ['environments/*/.env.*', 'initial-password.txt', 'terraform.tfstate', 'ayumi.sqlite']

function instructionsPath(skill: string): string {
  return `.agents/skills/${skill}/SKILL.md`
}

function repositoryFile(path: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), 'utf8')
}

function frontmatter(text: string): Map<string, string> {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(text)
  const fields = new Map<string, string>()
  for (const line of block?.[1]?.split('\n') ?? []) {
    const separator = line.indexOf(': ')
    if (separator > 0) fields.set(line.slice(0, separator), line.slice(separator + 2))
  }
  return fields
}

function flagsIn(text: string): Set<string> {
  return new Set(text.match(/--[a-z][a-z0-9-]*/g) ?? [])
}

function commandLines(text: string): string[] {
  return text.split('\n').filter((line) => /^node \S+ migrate /.test(line))
}

async function migrateFlags(): Promise<Set<string>> {
  const io = new MemoryIo()
  await runCli(['migrate', '--help'], io, { init: runInit, migrate: runMigrate })
  return flagsIn(io.output())
}

describe.each(SKILLS)('skill %s', (skill) => {
  const instructions = repositoryFile(instructionsPath(skill))
  const reference = repositoryFile(`.claude/skills/${skill}/SKILL.md`)

  it('starts the same instructions from both locations', () => {
    const fields = frontmatter(instructions)
    expect(fields.get('name')).toBe(skill)
    expect(fields.get('description')?.length).toBeGreaterThan(40)
    expect(frontmatter(reference)).toEqual(fields)
    expect(reference).toContain(`\`${instructionsPath(skill)}\``)
  })

  it('names only flags that the commands accept', async () => {
    const known = new Set([...Object.keys(INIT_FLAGS), ...(await migrateFlags()), ...OTHER_TOOLS_FLAGS])
    const unknown = [...flagsIn(instructions)].filter((flag) => !known.has(flag))
    expect(unknown).toEqual([])
  })

  it('keeps every secret file out of the conversation', () => {
    for (const file of SECRET_FILES) expect(instructions).toContain(file)
  })

  it('asks for a star once, at the end, and stars only after a yes', () => {
    const star = instructions.indexOf('`gh api -X PUT /user/starred/shin-yahoojp/ayumi-cx`')
    expect(star).toBeGreaterThan(instructions.indexOf('End with a short report'))
    expect(star).toBeLessThan(instructions.indexOf('## When something fails'))
    expect(instructions).toContain('never star without a yes')
    expect(instructions).toContain('Never ask again in the same conversation')
  })
})

describe('setup skill', () => {
  const instructions = repositoryFile(instructionsPath('ayumi-setup'))

  it('calls init without prompts and shows a dry run first', () => {
    expect(instructions).toContain('init --non-interactive --dry-run')
  })

  it('hands a migration to the migration skill', () => {
    expect(instructions).toContain(`\`${instructionsPath('ayumi-migrate')}\``)
  })
})

describe('migration skill', () => {
  const instructions = repositoryFile(instructionsPath('ayumi-migrate'))
  const commands = commandLines(instructions)

  it('analyses with a dry run before it writes', () => {
    const analysis = commands.findIndex((line) => line.includes('--dry-run'))
    const write = commands.findIndex((line) => line.includes('--yes'))
    expect(analysis).toBeGreaterThanOrEqual(0)
    expect(write).toBeGreaterThan(analysis)
    for (const line of commands) expect(line).toContain('--non-interactive')
  })

  it('writes the agent plan with the output', () => {
    expect(commands.find((line) => line.includes('--yes'))).toContain('--agent-plan')
  })

  it('applies patches only after an approval for that command', () => {
    expect(commands.some((line) => line.includes('--apply'))).toBe(false)
    expect(instructions).toMatch(
      /Before `migrate` with `--apply`, show the exact command[^\n]*wait for a yes/,
    )
    expect(instructions).toMatch(/never add `--force` unless the person asks/)
  })

  it('leaves the import to the person and checks it with dryRun=true first', () => {
    expect(instructions).toContain('dryRun=true')
    expect(instructions).toMatch(/You never import `import\.json`, publish, approve/)
    expect(instructions).toContain('Every campaign arrives as a draft.')
  })

  it('stops when there is no environment to move to', () => {
    expect(instructions).toMatch(/If no environment exists[^\n]*`ayumi-setup`[^\n]*and stop\./)
  })
})
