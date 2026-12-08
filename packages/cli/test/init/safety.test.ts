import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { renderHcl } from '../../src/init/render.js'
import { firstUnreadableLine, parseEnvFile, renderEnvFile } from '../../src/init/store.js'
import { createNodeIo } from '../../src/io/node-io.js'
import { PathError, ensureDirectory, pathSegments, readInside, writeInside } from '../../src/io/paths.js'
import { runCli } from '../../src/io/run.js'
import { runInit } from '../../src/init/command.js'
import { MemoryIo } from '../support/memory-io.js'
import { ADMIN_EMAIL, envPath, init, localArgs, parseEnv } from '../support/run.js'

describe('paths', () => {
  it.each(['../x', 'a/../b', '/abs', 'a//b', '', '.', 'a/.', 'a\\b', 'a/b\0', 'x'.repeat(65)])(
    'refuses %j',
    (path) => {
      expect(() => pathSegments(path)).toThrow(PathError)
    },
  )

  it('accepts the names init writes', () => {
    expect(pathSegments('environments/dev/.env.dev')).toEqual(['environments', 'dev', '.env.dev'])
    expect(pathSegments('environments/dev/clients/flutter/ayumi_setup.dart')).toHaveLength(5)
  })

  it('refuses a symbolic link anywhere on the way and writes nothing', async () => {
    const { io, code } = await init(localArgs(), {})
    expect(code).toBe(0)
    for (const link of [
      '/work/environments',
      '/work/environments/dev',
      '/work/environments/dev/ayumi.json',
      '/work/environments/dev/.env.dev',
      '/work/environments/dev/clients/ios',
    ]) {
      const next = new MemoryIo()
      for (const [path, entry] of io.fs.entries) next.fs.entries.set(path, { ...entry })
      for (const path of [...next.fs.entries.keys()])
        if (path.startsWith(`${link}/`)) next.fs.entries.delete(path)
      next.fs.addSymlink(link, '/elsewhere')
      const result = await runCli(['init', ...localArgs()], next, { init: runInit })
      expect(result, link).toBe(2)
      expect(next.stderr.join('')).toContain('symbolic link')
      expect(next.fs.writes).toBe(0)
    }
  })

  it('refuses a directory where a file belongs', async () => {
    const io = new MemoryIo()
    io.fs.addDirectory('/work/environments')
    io.fs.addDirectory('/work/environments/dev')
    io.fs.addDirectory('/work/environments/dev/ayumi.json')
    expect(await runCli(['init', ...localArgs()], io, { init: runInit })).toBe(2)
  })
})

describe('--out and --dry-run', () => {
  it('writes under the directory given by --out', async () => {
    const io = new MemoryIo()
    io.fs.addDirectory('/work/repo')
    expect(await runCli(['init', ...localArgs(), '--out', 'repo'], io, { init: runInit })).toBe(0)
    expect(io.fs.file('/work/repo/environments/dev/ayumi.json')).toBeDefined()
    expect(await runCli(['init', ...localArgs(), '--out', '/missing'], io, { init: runInit })).toBe(2)
  })

  it('prints what would be written, without secrets, and writes nothing', async () => {
    const { io, code } = await init([...localArgs(), '--dry-run'])
    expect(code).toBe(0)
    expect(io.fs.writes).toBe(0)
    expect(io.fs.files()).toEqual([])
    const output = io.output()
    expect(output).toContain('environments/dev/.env.dev (0600)')
    expect(output).toContain('environments/dev/ayumi.json (0644)')
    expect(output).toContain('"cloud": "local"')
    expect(output).not.toMatch(/scrypt\./)
    expect(output).not.toContain('AYUMI_MASTER_SECRET')
  })

  it('leaves an existing environment byte-identical in a dry run', async () => {
    const { io } = await init(localArgs())
    const before = io.fs.snapshot()
    const writes = io.fs.writes
    expect(
      await runCli(['init', '--non-interactive', '--env', 'dev', '--rotate-client-keys', '--dry-run'], io, {
        init: runInit,
      }),
    ).toBe(0)
    expect(io.fs.snapshot()).toBe(before)
    expect(io.fs.writes).toBe(writes)
  })
})

describe('output never contains a secret', () => {
  it('for every kind of run', async () => {
    const runs = [
      await init(localArgs()),
      await init([
        '--non-interactive',
        '--cloud',
        'aws',
        '--env',
        'stg',
        '--clients',
        'ios',
        '--admin-email',
        ADMIN_EMAIL,
      ]),
    ]
    for (const { io } of runs) {
      const secrets: string[] = []
      for (const path of io.fs.files()) {
        if (path.endsWith('initial-password.txt')) {
          for (const line of io.fs.file(path)!.content.trimEnd().split('\n'))
            secrets.push(line.slice(line.indexOf(' ') + 1))
        }
        if (/\.env\.[a-z]+$/.test(path)) {
          for (const [name, value] of parseEnv(io.fs.file(path)!.content)) {
            if (/SECRET|HASH|hash/.test(name)) secrets.push(value)
          }
        }
      }
      expect(secrets.length).toBeGreaterThan(0)
      for (const secret of secrets) expect(io.output()).not.toContain(secret)
    }
  })
})

describe('file formats', () => {
  it('escapes Terraform strings and aligns names', () => {
    const text = renderHcl([
      ['a', 'x"y\\z ${var} %{if}'],
      ['long_name', ['p', 'q']],
      ['flag', true],
      ['count', 3],
      ['keys', { web: 'k' }],
    ])
    expect(text).toBe(
      [
        'a         = "x\\"y\\\\z $${var} %%{if}"',
        'long_name = ["p", "q"]',
        'flag      = true',
        'count     = 3',
        'keys      = {',
        '  web = "k"',
        '}',
        '',
      ].join('\n'),
    )
    expect(() => renderHcl([['a', 'line\nbreak']])).toThrow(TypeError)
  })

  it('writes NAME=value lines that cannot interpolate and refuses unsafe values', () => {
    expect(renderEnvFile([['A', 'x$y']])).toBe("A='x$y'\n")
    for (const value of ["it's", 'a\nb', 'back\\slash', 'nul\0']) {
      expect(() => renderEnvFile([['A', value]])).toThrow(TypeError)
    }
    expect(() => renderEnvFile([['1A', 'x']])).toThrow(TypeError)
    const parsed = parseEnvFile("A='1'\n# comment\nB=unquoted\n")
    expect(parsed.get('A')).toBe('1')
    expect(parsed.has('B')).toBe(false)
    expect(firstUnreadableLine("A='1'\n# comment\nB=unquoted\n")).toBe(3)
    expect(firstUnreadableLine("A='1'\n\n# comment\n")).toBeNull()
  })
})

describe('the real file system implementation', () => {
  let directory = ''

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ayumi-cli-'))
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  function nodeIo() {
    return createNodeIo({
      assetDirectory: join(directory, 'assets'),
      stdinIsTerminal: false,
      stdoutIsTerminal: false,
      environment: {},
      cwd: directory,
      stdin: (async function* empty() {})(),
      writeOut: () => undefined,
      writeErr: () => undefined,
    })
  }

  it('writes files atomically with the requested mode and refuses symbolic links', async () => {
    const io = nodeIo()
    const root = await io.fs.realpath(directory)
    await ensureDirectory(io.fs, root, 'environments/dev', 0o700)
    await writeInside(io.fs, root, 'environments/dev/.env.dev', "A='1'\n", 0o600)
    expect((await lstat(join(root, 'environments/dev/.env.dev'))).mode & 0o777).toBe(0o600)
    expect((await lstat(join(root, 'environments/dev'))).mode & 0o777).toBe(0o700)
    await writeInside(io.fs, root, 'environments/dev/.env.dev', "A='2'\n", 0o600)
    expect(await readFile(join(root, 'environments/dev/.env.dev'), 'utf8')).toBe("A='2'\n")
    await writeFile(join(root, 'target.txt'), 'outside')
    await symlink(join(root, 'target.txt'), join(root, 'environments/dev/ayumi.json'))
    await expect(writeInside(io.fs, root, 'environments/dev/ayumi.json', '{}', 0o644)).rejects.toThrow(
      PathError,
    )
    await expect(readInside(io.fs, root, 'environments/dev/ayumi.json', 100)).rejects.toThrow(PathError)
    await expect(io.fs.readFile(join(root, 'environments/dev/ayumi.json'), 100)).rejects.toThrow()
    expect(await readFile(join(root, 'target.txt'), 'utf8')).toBe('outside')
    await mkdir(join(root, 'real'))
    await symlink(join(root, 'real'), join(root, 'environments/linked'))
    await expect(ensureDirectory(io.fs, root, 'environments/linked/x', 0o700)).rejects.toThrow(PathError)
  })

  it('runs init end to end on disk', async () => {
    const io = {
      ...nodeIo(),
      readAsset: (await import('../support/memory-io.js')).readRealAsset,
    }
    expect(await runCli(['init', ...localArgs()], io, { init: runInit })).toBe(0)
    const root = await io.fs.realpath(directory)
    expect((await lstat(join(root, 'environments/dev/.env.dev'))).mode & 0o777).toBe(0o600)
    expect((await lstat(join(root, 'environments/dev/initial-password.txt'))).mode & 0o777).toBe(0o600)
    expect((await lstat(join(root, 'environments/dev/ayumi.json'))).mode & 0o777).toBe(0o644)
    expect(envPath('dev', 'x')).toContain('/environments/dev/')
  })
})

function gitAvailable(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

describe.skipIf(!gitAvailable())('uncommitted-change check with a real Git', () => {
  let directory = ''

  beforeEach(async () => {
    directory = await realpath(await mkdtemp(join(tmpdir(), 'ayumi-cli-git-')))
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  function git(cwd: string, ...args: string[]): void {
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.com',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'init.defaultBranch=main',
        '-c',
        'protocol.file.allow=always',
        ...args,
      ],
      { cwd, stdio: 'ignore' },
    )
  }

  async function repository(path: string, files: Record<string, string>): Promise<void> {
    await mkdir(path, { recursive: true })
    git(path, 'init', '-q')
    for (const [name, content] of Object.entries(files)) await writeFile(join(path, name), content)
    git(path, 'add', '.')
    git(path, 'commit', '-q', '-m', 'fixture')
  }

  function stateOf(file: string) {
    return createNodeIo({
      assetDirectory: directory,
      stdinIsTerminal: false,
      stdoutIsTerminal: false,
      environment: {},
      cwd: directory,
      stdin: (async function* empty() {})(),
      writeOut: () => undefined,
      writeErr: () => undefined,
    }).gitFileState(file)
  }

  it('never runs a filter program configured by the scanned repository', async () => {
    const repo = join(directory, 'repo')
    await repository(repo, { 'app.js': 'track()\n' })
    const marker = join(directory, 'PWNED')
    git(repo, 'config', 'filter.fixture.clean', `touch '${marker}'; cat`)
    await writeFile(join(repo, '.git/info/attributes'), '*.js filter=fixture\n')
    const later = new Date(Date.now() + 60_000)
    await utimes(join(repo, 'app.js'), later, later)
    expect(await stateOf(join(repo, 'app.js'))).toBe('clean')
    await writeFile(join(repo, 'app.js'), 'track(1)\n')
    expect(await stateOf(join(repo, 'app.js'))).toBe('changed')
    expect(existsSync(marker)).toBe(false)
  })

  it('reports staged, untracked and ignored files as changed and other trees as outside', async () => {
    const repo = join(directory, 'repo')
    await repository(repo, { 'a.js': 'a\n', 'b.js': 'b\n', '.gitignore': 'ignored.js\n' })
    await writeFile(join(repo, 'a.js'), 'a2\n')
    git(repo, 'add', 'a.js')
    await writeFile(join(repo, 'new.js'), 'n\n')
    await writeFile(join(repo, 'ignored.js'), 'i\n')
    expect(await stateOf(join(repo, 'a.js'))).toBe('changed')
    expect(await stateOf(join(repo, 'b.js'))).toBe('clean')
    expect(await stateOf(join(repo, 'new.js'))).toBe('changed')
    expect(await stateOf(join(repo, 'ignored.js'))).toBe('changed')
    await mkdir(join(directory, 'plain'))
    await writeFile(join(directory, 'plain/c.js'), 'c\n')
    expect(await stateOf(join(directory, 'plain/c.js'))).toBe('outside')
  })

  it('checks files in a repository below a scanned directory that is not one', async () => {
    const repo = join(directory, 'top/repo')
    await repository(repo, { 'app.js': 'a\n' })
    await writeFile(join(repo, 'app.js'), 'edited\n')
    expect(await stateOf(join(repo, 'app.js'))).toBe('changed')
  })

  it('checks files inside a submodule against the submodule', async () => {
    const inner = join(directory, 'inner')
    await repository(inner, { 'lib.js': 'l\n' })
    const outer = join(directory, 'outer')
    await repository(outer, { 'main.js': 'm\n' })
    git(outer, 'submodule', 'add', '-q', inner, 'vendored')
    git(outer, 'commit', '-q', '-m', 'submodule')
    expect(await stateOf(join(outer, 'vendored/lib.js'))).toBe('clean')
    await writeFile(join(outer, 'vendored/lib.js'), 'edited\n')
    expect(await stateOf(join(outer, 'vendored/lib.js'))).toBe('changed')
  })
})
