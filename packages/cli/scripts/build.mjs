import { chmod, copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientsRoot = join(packageRoot, '..', 'clients')
const distRoot = join(packageRoot, 'dist')
const assetRoot = join(distRoot, 'assets', 'clients')

const RUNTIME_DEPENDENCIES = ['@clack/prompts', '@babel/parser', '@babel/types', 'parse5']

const CLIENT_ASSETS = [
  ['web/ayumi.mjs', 'web/dist/ayumi.mjs'],
  ['web/ayumi.d.mts', 'web/dist/ayumi.d.mts'],
  ['web/manifest.json', 'web/releases/manifest.json'],
  ['ios/Ayumi.swift', 'ios/Ayumi.swift'],
  ['android/Ayumi.kt', 'android/Ayumi.kt'],
  ['flutter/ayumi.dart', 'flutter/lib/ayumi.dart'],
]

async function bundle() {
  const outfile = join(distRoot, 'index.js')
  await build({
    absWorkingDir: packageRoot,
    entryPoints: ['src/index.ts'],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    external: RUNTIME_DEPENDENCIES,
    banner: { js: '#!/usr/bin/env node' },
    conditions: ['node', 'import'],
    logLevel: 'warning',
  })
  await chmod(outfile, 0o755)
  return outfile
}

async function copyAssets() {
  for (const [target, source] of CLIENT_ASSETS) {
    const from = join(clientsRoot, source)
    const to = join(assetRoot, target)
    await mkdir(dirname(to), { recursive: true })
    await copyFile(from, to)
  }
  const manifest = JSON.parse(await readFile(join(assetRoot, 'web/manifest.json'), 'utf8'))
  const current = manifest.files?.[manifest.current]
  if (current?.file !== `ayumi-${manifest.current}.js`) {
    throw new Error('the web release manifest has no entry for its current version')
  }
}

await rm(distRoot, { recursive: true, force: true })
const outfile = await bundle()
await copyAssets()
const { size } = await stat(outfile)
process.stdout.write(`dist/index.js ${size} bytes, ${CLIENT_ASSETS.length} client files\n`)
