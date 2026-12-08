import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  bundle,
  clientVersion,
  declarations,
  describeRelease,
  distDir,
  manifestFile,
  packageDir,
  recordRelease,
  releasesDir,
  type WebClientManifest,
} from '../scripts/bundle.ts'
import { CLIENT_KEY, ENDPOINT, type Json, result, withLab } from './harness.ts'

const LIMIT = 6_144
const GOAL = 5_120
const API = [
  'defineEvent',
  'flush',
  'init',
  'optIn',
  'optOut',
  'page',
  'preview',
  'record',
  'reset',
  'setProfile',
  'setUser',
]

const release = bundle({ kind: 'release' })
const debug = bundle({ kind: 'debug' })
const moduleBuild = bundle({ kind: 'module' })
const version = clientVersion()
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as WebClientManifest

describe('size budget', () => {
  it('keeps the gzip-compressed release build within 6,144 bytes', () => {
    const gzipBytes = gzipSync(release, { level: 9 }).length
    const distance = gzipBytes - GOAL
    process.stdout.write(
      `ayumi.js ${version}: ${String(release.length)} bytes, ${String(gzipBytes)} bytes gzip -9; ` +
        `limit ${String(LIMIT)} (${String(LIMIT - gzipBytes)} bytes to spare); ` +
        `design goal ${String(GOAL)} (${distance > 0 ? `${String(distance)} bytes above` : `${String(-distance)} bytes below`})\n`,
    )
    expect(gzipBytes).toBeLessThanOrEqual(LIMIT)
  })
})

describe('builds', () => {
  it('are deterministic', () => {
    expect(bundle({ kind: 'release' }).equals(release)).toBe(true)
    expect(bundle({ kind: 'debug' }).equals(debug)).toBe(true)
    expect(bundle({ kind: 'module' }).equals(moduleBuild)).toBe(true)
    expect(declarations()).toBe(declarations())
  })

  it('contain only ASCII and carry the package version', () => {
    for (const build of [release, debug, moduleBuild]) {
      expect(build.every((byte) => byte < 128)).toBe(true)
      expect(build.toString('utf8')).toContain(`"${version}"`)
    }
  })

  it('keep diagnostics and test hooks out of the release build', () => {
    const text = release.toString('utf8')
    expect(text).not.toContain('[ayumi]')
    expect(text).not.toContain('ayumiTest')
    expect(debug.toString('utf8')).toContain('[ayumi]')
    expect(debug.toString('utf8')).not.toContain('ayumiTest')
    expect(moduleBuild.toString('utf8')).not.toContain('ayumiTest')
  })

  it('use no dynamic code, no cookies and no transport other than fetch', () => {
    const forbidden = [
      /\beval\b/,
      /\bFunction\s*\(/,
      /document\.write/,
      /\bcookie\b/,
      /sendBeacon/,
      /XMLHttpRequest/,
      /WebSocket/,
      /EventSource/,
      /\bimport\s*\(/,
      /insertAdjacentHTML/,
      /outerHTML/,
      /createElement\(["'`](script|style|img|iframe|link)["'`]\)/,
      /setAttribute\(["'`]style["'`]/,
    ]
    for (const build of [release, debug, moduleBuild]) {
      const text = build.toString('utf8')
      for (const pattern of forbidden) expect(text).not.toMatch(pattern)
      expect(text.match(/\.innerHTML\b/g)).toHaveLength(1)
      expect(text.match(/\bfetch\(/g)).toHaveLength(1)
    }
  })

  it('are written by the build script, which leaves a released file as it is', () => {
    const before = readdirSync(releasesDir).map((name) => [name, readFileSync(join(releasesDir, name))])
    const output = execFileSync(process.execPath, [join(packageDir, 'scripts', 'build.ts')], {
      cwd: packageDir,
      encoding: 'utf8',
    })
    expect(output).toContain(`@ayumi-cx/web ${version}: ${String(release.length)} bytes`)
    const files: [name: string, body: Buffer][] = [
      ['ayumi.js', release],
      ['ayumi.debug.js', debug],
      ['ayumi.mjs', moduleBuild],
      ['ayumi.d.mts', Buffer.from(declarations())],
    ]
    for (const [name, body] of files) {
      expect(readFileSync(join(distDir, name)).equals(body), name).toBe(true)
    }
    expect(readdirSync(releasesDir).map((name) => [name, readFileSync(join(releasesDir, name))])).toEqual(
      before,
    )
  })

  it('point the package exports at files the build writes', () => {
    const manifestOfPackage = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      exports: Record<string, string | Record<string, string>>
    }
    const targets = Object.values(manifestOfPackage.exports).flatMap((target) =>
      typeof target === 'string' ? [target] : Object.values(target),
    )
    expect(manifestOfPackage.exports['.']).toEqual({
      types: './dist/ayumi.d.mts',
      import: './dist/ayumi.mjs',
    })
    for (const target of targets) expect(existsSync(join(packageDir, target)), target).toBe(true)
  })
})

describe('release rule', () => {
  const scratch = join(mkdtempSync(join(tmpdir(), 'ayumi-web-')), 'releases')
  const first = Buffer.from('window.ayumi=1')
  const changed = Buffer.from('window.ayumi=2')
  const read = (): WebClientManifest =>
    JSON.parse(readFileSync(join(scratch, 'manifest.json'), 'utf8')) as WebClientManifest

  it('writes a version once, refuses different bytes for it and keeps earlier releases', () => {
    rmSync(scratch, { recursive: true, force: true })
    try {
      const entry = recordRelease(scratch, '1.0.0', first)
      expect(entry).toEqual(describeRelease('1.0.0', first))
      expect(readFileSync(join(scratch, 'ayumi-1.0.0.js')).equals(first)).toBe(true)
      expect(read()).toEqual({ current: '1.0.0', files: { '1.0.0': entry } })

      const manifestText = readFileSync(join(scratch, 'manifest.json'), 'utf8')
      expect(recordRelease(scratch, '1.0.0', first)).toEqual(entry)
      expect(readFileSync(join(scratch, 'manifest.json'), 'utf8')).toBe(manifestText)

      expect(() => recordRelease(scratch, '1.0.0', changed)).toThrow(/never changes.*Raise "version"/)
      expect(readFileSync(join(scratch, 'ayumi-1.0.0.js')).equals(first)).toBe(true)
      expect(readFileSync(join(scratch, 'manifest.json'), 'utf8')).toBe(manifestText)

      const next = recordRelease(scratch, '1.0.1', changed)
      expect(read()).toEqual({ current: '1.0.1', files: { '1.0.0': entry, '1.0.1': next } })
      expect(readFileSync(join(scratch, 'ayumi-1.0.0.js')).equals(first)).toBe(true)
      expect(readFileSync(join(scratch, 'ayumi-1.0.1.js')).equals(changed)).toBe(true)

      rmSync(join(scratch, 'ayumi-1.0.0.js'))
      expect(() => recordRelease(scratch, '1.0.0', first)).toThrow(/file is missing/)
      expect(existsSync(join(scratch, 'ayumi-1.0.0.js'))).toBe(false)

      const tampered = read()
      const listed = tampered.files['1.0.1']
      if (listed === undefined) throw new Error('the second release is not listed')
      listed.integrity = describeRelease('1.0.1', first).integrity
      writeFileSync(join(scratch, 'manifest.json'), JSON.stringify(tampered))
      expect(() => recordRelease(scratch, '1.0.1', changed)).toThrow(/does not match/)

      for (const invalid of ['1.0', '1.0.0-beta.1', '../1.0.0', '']) {
        expect(() => recordRelease(scratch, invalid, first)).toThrow(/not a release version/)
      }
      expect(readdirSync(scratch).sort()).toEqual(['ayumi-1.0.1.js', 'manifest.json'])
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})

describe('releases', () => {
  it('lists the package version as the current release', () => {
    expect(manifest.current).toBe(version)
    expect(Object.hasOwn(manifest.files, manifest.current)).toBe(true)
  })

  it('holds a release file that equals the current build byte for byte', () => {
    const entry = manifest.files[version]
    expect(entry).toEqual(describeRelease(version, release))
    expect(readFileSync(join(releasesDir, `ayumi-${version}.js`)).equals(release)).toBe(true)
  })

  it('still matches the manifest for every released file', () => {
    const versions = Object.keys(manifest.files)
    expect(versions.length).toBeGreaterThan(0)
    for (const released of versions) {
      const entry = manifest.files[released]
      if (entry === undefined) throw new Error(`no manifest entry for ${released}`)
      expect(released).toMatch(/^\d+\.\d+\.\d+$/)
      expect(entry.file).toBe(`ayumi-${released}.js`)
      const body = readFileSync(join(releasesDir, entry.file))
      expect(entry.integrity).toBe(`sha384-${createHash('sha384').update(body).digest('base64')}`)
      expect(entry.bytes).toBe(body.length)
      expect(entry.gzipBytes).toBe(gzipSync(body, { level: 9 }).length)
      expect(entry.gzipBytes).toBeLessThanOrEqual(LIMIT)
    }
  })

  it('holds no file the manifest does not list', () => {
    const listed = Object.values(manifest.files).map((entry) => entry.file)
    expect(readdirSync(releasesDir).sort()).toEqual([...listed, 'manifest.json'].sort())
  })
})

describe('module build', () => {
  it('declares the public API with its types', () => {
    const text = declarations()
    for (const name of API) expect(text).toMatch(new RegExp(`export declare (const|function) ${name}\\b`))
    for (const name of [
      'AyumiEvent',
      'InitOptions',
      'PageOverrides',
      'Properties',
      'ProfileInput',
      'Scalar',
    ]) {
      expect(text).toMatch(new RegExp(`export (interface|type) ${name}\\b`))
    }
    expect(text).not.toMatch(/\bany\b/)
  })

  it('exports exactly the public API and can be imported where there is no window', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'ayumi-web-'))
    const file = join(scratch, `module-${String(process.pid)}.mjs`)
    mkdirSync(scratch, { recursive: true })
    writeFileSync(file, moduleBuild)
    try {
      const loaded = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as Record<
        string,
        (...args: unknown[]) => unknown
      >
      expect(Object.keys(loaded).sort()).toEqual(API)
      expect(() => {
        loaded.init?.({ endpoint: ENDPOINT, clientKey: CLIENT_KEY })
        loaded.record?.('opened', { step: 1 })
        loaded.setUser?.('user-1')
        loaded.setProfile?.({ plan: 'pro' })
        loaded.page?.()
        loaded.preview?.()
        loaded.optOut?.()
        loaded.optIn?.()
        loaded.reset?.()
        loaded.flush?.()
      }).not.toThrow()
      const purchase = loaded.defineEvent?.('purchase') as (properties: Json) => unknown
      expect(purchase({ items: 2 })).toEqual({ name: 'purchase', properties: { items: 2 } })
      expect('ayumi' in globalThis).toBe(false)
    } finally {
      rmSync(file, { force: true })
    }
    expect(existsSync(file)).toBe(false)
  })

  it('measures and delivers like the classic build without defining a global', async () => {
    const text = moduleBuild.toString('utf8')
    const exported = /export\s*\{([^}]*)\};?\s*$/.exec(text)
    if (exported === null) throw new Error('the module build has no export list')
    const members = (exported[1] ?? '')
      .split(',')
      .map((member) => member.trim())
      .filter((member) => member !== '')
      .map((member) => member.replace(/^(\S+)\s+as\s+(\S+)$/, '$2: $1'))
    const script = `(() => {${text.slice(0, exported.index)}\nglobalThis.ayumiModule = { ${members.join(', ')} }})()`
    await withLab({}, async (lab) => {
      lab.answer = () => [200, result()]
      lab.run(script)
      lab.run(
        `ayumiModule.init(${JSON.stringify({ endpoint: ENDPOINT, clientKey: CLIENT_KEY })});` +
          `ayumiModule.record(ayumiModule.defineEvent('purchase')({ items: 2 }));` +
          `ayumiModule.record('opened', { step: 1 })`,
      )
      await lab.tick(6_000)
      expect(lab.run('typeof window.ayumi')).toBe('undefined')
      expect(lab.requests[0]?.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(lab.sent().map((event) => [event.type, event.name, event.properties])).toEqual([
        ['session_start', undefined, undefined],
        ['custom', 'purchase', { items: 2 }],
        ['custom', 'opened', { step: 1 }],
        ['page_view', undefined, undefined],
      ])
    })
  })
})
