import { mkdir, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const distRoot = join(packageRoot, 'dist')

const RUNTIME_RESOLVED = ['@google-cloud/firestore', 'google-auth-library']
const OTHER_CLOUD_SDKS = ['@google-cloud/*', '@azure/*', 'google-gax', '@grpc/*', 'google-auth-library']

const REQUIRE_SHIM = [
  "import { createRequire as __ayumiCreateRequire } from 'node:module';",
  'const require = __ayumiCreateRequire(import.meta.url);',
].join('\n')

const PUSH_LAMBDA_EXTERNAL = ['@google-cloud/*', '@azure/*', 'google-gax', '@grpc/*']

const bundles = [
  { name: 'server', entry: 'src/entry/node.ts', external: RUNTIME_RESOLVED },
  { name: 'email', entry: 'src/entry/email.ts', external: RUNTIME_RESOLVED },
  { name: 'lambda-email', entry: 'src/entry/email.ts', external: OTHER_CLOUD_SDKS },
  { name: 'lambda', entry: 'src/entry/lambda.ts', external: OTHER_CLOUD_SDKS },
  { name: 'push-worker', entry: 'src/entry/push-worker.ts', external: RUNTIME_RESOLVED },
  { name: 'lambda-push', entry: 'src/entry/push-lambda.ts', external: PUSH_LAMBDA_EXTERNAL },
  { name: 'export-worker', entry: 'src/entry/export-worker.ts', external: RUNTIME_RESOLVED },
  { name: 'lambda-export', entry: 'src/entry/export-lambda.ts', external: OTHER_CLOUD_SDKS },
]

async function bundle({ name, entry, external }) {
  const outfile = join(distRoot, name, 'index.mjs')
  await mkdir(dirname(outfile), { recursive: true })
  const result = await build({
    absWorkingDir: packageRoot,
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    minify: true,
    keepNames: true,
    sourcemap: false,
    legalComments: 'none',
    external,
    banner: { js: REQUIRE_SHIM },
    conditions: ['node', 'import'],
    mainFields: ['module', 'main'],
    logLevel: 'warning',
    metafile: true,
  })
  const { size } = await stat(outfile)
  const inputs = Object.keys(result.metafile.inputs)
  return { name, outfile, size, inputs }
}

function assertSeparation(results) {
  const lambda = results.find((entry) => entry.name === 'lambda')
  const leaked = lambda.inputs.filter((input) =>
    /node_modules\/(?:\.pnpm\/)?(?:@google-cloud|@azure|google-auth-library)/.test(input),
  )
  if (leaked.length > 0) throw new Error(`the Lambda bundle contains another cloud's SDK: ${leaked[0]}`)
  const push = results.find((entry) => entry.name === 'lambda-push')
  const pushLeaked = push.inputs.filter((input) =>
    /node_modules\/(?:\.pnpm\/)?(?:@google-cloud|@azure)/.test(input),
  )
  if (pushLeaked.length > 0)
    throw new Error(`the push Lambda bundle contains a database SDK: ${pushLeaked[0]}`)
  const exportLambda = results.find((entry) => entry.name === 'lambda-export')
  const exportLeaked = exportLambda.inputs.filter((input) =>
    /node_modules\/(?:\.pnpm\/)?(?:@google-cloud|@azure|google-auth-library)/.test(input),
  )
  if (exportLeaked.length > 0)
    throw new Error(`the export Lambda bundle contains another cloud's SDK: ${exportLeaked[0]}`)
  for (const name of ['export-worker', 'lambda-export']) {
    const reader = results
      .find((entry) => entry.name === name)
      .inputs.find((input) => /^src\/(?:secrets\/|compose\.ts$)/.test(input))
    if (reader !== undefined) throw new Error(`the ${name} bundle can read secrets: ${reader}`)
  }
}

await rm(distRoot, { recursive: true, force: true })
const results = []
for (const entry of bundles) results.push(await bundle(entry))
assertSeparation(results)
for (const { name, size } of results) {
  process.stdout.write(`build: dist/${name}/index.mjs ${String(size)} bytes\n`)
}
