import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const target = join(root, 'build')
const adminDist = join(root, 'packages', 'admin', 'dist')
const webDist = join(root, 'packages', 'clients', 'web', 'dist')
const releases = join(root, 'packages', 'clients', 'web', 'releases')
const lambdaDist = join(root, 'packages', 'api', 'dist', 'lambda')
const pushLambdaDist = join(root, 'packages', 'api', 'dist', 'lambda-push')
const exportLambdaDist = join(root, 'packages', 'api', 'dist', 'lambda-export')
const manifestPath = join(releases, 'manifest.json')

function fail(message) {
  process.stderr.write(`assemble-build: ${message}\n`)
  process.exit(1)
}

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

const required = [
  [join(adminDist, 'index.html'), 'packages/admin/dist/index.html'],
  [join(webDist, 'ayumi.debug.js'), 'packages/clients/web/dist/ayumi.debug.js'],
  [manifestPath, 'packages/clients/web/releases/manifest.json'],
  [join(lambdaDist, 'index.mjs'), 'packages/api/dist/lambda/index.mjs'],
  [join(pushLambdaDist, 'index.mjs'), 'packages/api/dist/lambda-push/index.mjs'],
  [join(exportLambdaDist, 'index.mjs'), 'packages/api/dist/lambda-export/index.mjs'],
]
const missing = []
for (const [path, label] of required) {
  if (!(await exists(path))) missing.push(label)
}
if (missing.length > 0) fail(`build output not found: ${missing.join(', ')}`)

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
const entries = Object.entries(manifest.files ?? {})
const current = manifest.files?.[manifest.current]
if (current === undefined) fail('the release manifest does not list its current version')

for (const [version, entry] of entries) {
  if (!/^ayumi-[0-9A-Za-z.+-]+\.js$/.test(entry.file)) fail(`unexpected release file name for ${version}`)
  const body = await readFile(join(releases, entry.file)).catch(() =>
    fail(`release file missing: ${entry.file}`),
  )
  const integrity = `sha384-${createHash('sha384').update(body).digest('base64')}`
  if (integrity !== entry.integrity) fail(`release file ${entry.file} does not match the manifest`)
}

const staticDir = join(target, 'static')
const lambdaDir = join(target, 'lambda')
const pushLambdaDir = join(target, 'lambda-push')
const exportLambdaDir = join(target, 'lambda-export')
await rm(staticDir, { recursive: true, force: true })
await rm(lambdaDir, { recursive: true, force: true })
await rm(pushLambdaDir, { recursive: true, force: true })
await rm(exportLambdaDir, { recursive: true, force: true })
await mkdir(join(staticDir, 'admin'), { recursive: true })

await cp(adminDist, join(staticDir, 'admin'), { recursive: true })
for (const [, entry] of entries) {
  await cp(join(releases, entry.file), join(staticDir, entry.file))
}
await cp(join(releases, current.file), join(staticDir, 'ayumi.js'))
await cp(join(webDist, 'ayumi.debug.js'), join(staticDir, 'ayumi.debug.js'))
await cp(manifestPath, join(staticDir, 'ayumi-manifest.json'))

await cp(join(lambdaDist, '..', 'lambda-email', 'index.mjs'), join(target, 'lambda-email', 'index.mjs'))
await cp(lambdaDist, lambdaDir, { recursive: true })
await cp(manifestPath, join(lambdaDir, 'ayumi-manifest.json'))
await cp(pushLambdaDist, pushLambdaDir, { recursive: true })
await cp(exportLambdaDist, exportLambdaDir, { recursive: true })

process.stdout.write(
  `assemble-build: wrote ${staticDir}, ${lambdaDir}, ${pushLambdaDir} and ${exportLambdaDir}\n`,
)
