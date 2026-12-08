import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { buildSync } from 'esbuild'
import ts from 'typescript'

export const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..')
export const sourceFile = join(packageDir, 'src', 'ayumi.ts')
export const distDir = join(packageDir, 'dist')
export const releasesDir = join(packageDir, 'releases')
export const manifestFile = join(releasesDir, 'manifest.json')

export type BundleKind = 'release' | 'debug' | 'module'

export interface BundleOptions {
  kind: BundleKind
  testHooks?: boolean
  minify?: boolean
}

export interface ReleaseEntry {
  file: string
  integrity: string
  bytes: number
  gzipBytes: number
}

export interface WebClientManifest {
  current: string
  files: Record<string, ReleaseEntry>
}

export function clientVersion(): string {
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as { version: string }
  return manifest.version
}

export function bundle(options: BundleOptions): Buffer {
  const classic = options.kind !== 'module'
  const minify = options.minify ?? options.kind === 'release'
  const result = buildSync({
    ...(classic
      ? {
          stdin: {
            contents: `import ${JSON.stringify(sourceFile)}`,
            resolveDir: packageDir,
            loader: 'js' as const,
          },
        }
      : { entryPoints: [sourceFile] }),
    bundle: true,
    write: false,
    format: classic ? 'iife' : 'esm',
    platform: 'browser',
    target: 'es2020',
    charset: 'ascii',
    legalComments: 'none',
    minify,
    minifySyntax: true,
    ...(minify ? { mangleProps: /^[a-z]+_$/ } : {}),
    define: {
      __VERSION__: JSON.stringify(clientVersion()),
      __DEBUG__: String(options.kind === 'debug'),
      __CLASSIC__: String(classic),
      __TEST__: String(options.testHooks === true),
    },
    logLevel: 'silent',
  })
  const output = result.outputFiles[0]
  if (output === undefined) throw new Error('esbuild produced no output')
  return Buffer.from(output.contents)
}

export function declarations(): string {
  let text: string | undefined
  const host = ts.createCompilerHost({})
  host.writeFile = (name, content) => {
    if (name.endsWith('ayumi.d.ts')) text = content
  }
  const program = ts.createProgram(
    [sourceFile],
    {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
      types: [],
      strict: true,
      declaration: true,
      emitDeclarationOnly: true,
      skipLibCheck: true,
    },
    host,
  )
  program.emit()
  if (text === undefined) throw new Error('the declaration file was not produced')
  return text
}

export function describeRelease(version: string, body: Buffer): ReleaseEntry {
  return {
    file: `ayumi-${version}.js`,
    integrity: `sha384-${createHash('sha384').update(body).digest('base64')}`,
    bytes: body.length,
    gzipBytes: gzipSync(body, { level: 9 }).length,
  }
}

export function recordRelease(directory: string, version: string, body: Buffer): ReleaseEntry {
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`the package version ${version} is not a release version`)
  }
  const entry = describeRelease(version, body)
  const file = join(directory, entry.file)
  const manifestPath = join(directory, 'manifest.json')
  mkdirSync(directory, { recursive: true })
  const manifest: WebClientManifest = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as WebClientManifest)
    : { current: version, files: {} }
  const recorded = Object.hasOwn(manifest.files, version) ? manifest.files[version] : undefined
  if (existsSync(file)) {
    if (!readFileSync(file).equals(body)) {
      throw new Error(
        `releases/${entry.file} is released and never changes, but the source now builds different bytes. ` +
          'Raise "version" in package.json to release the change.',
      )
    }
  } else {
    if (recorded !== undefined) throw new Error(`the manifest lists ${entry.file} but the file is missing`)
    writeFileSync(file, body)
  }
  if (recorded === undefined) {
    manifest.files[version] = entry
    manifest.current = version
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  } else if (
    recorded.file !== entry.file ||
    recorded.integrity !== entry.integrity ||
    recorded.bytes !== entry.bytes ||
    recorded.gzipBytes !== entry.gzipBytes
  ) {
    throw new Error(`the manifest entry of ${entry.file} does not match the file`)
  }
  return entry
}
