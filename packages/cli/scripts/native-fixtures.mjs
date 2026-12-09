import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { installationSnippet, pushSnippet } from '@ayumi-cx/core'
import { build } from 'esbuild'

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifestPath = join(packageRoot, '..', 'clients', 'web', 'releases', 'manifest.json')

const EXAMPLE_ENDPOINT = 'https://ayumi.example.com'
const EXAMPLE_KEY_SUFFIX = '0123456789abcdef0123456789abcdef'
const CLIENTS = ['web', 'ios', 'android', 'flutter']
const EXAMPLE_CLIENT_KEYS = {
  web: `ck_web_${EXAMPLE_KEY_SUFFIX}`,
  ios: `ck_ios_${EXAMPLE_KEY_SUFFIX}`,
  android: `ck_android_${EXAMPLE_KEY_SUFFIX}`,
}

async function webClient() {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const entry = manifest.files?.[manifest.current]
  if (entry?.file !== `ayumi-${manifest.current}.js`) throw new Error('the web release manifest is malformed')
  return { url: `${EXAMPLE_ENDPOINT}/${entry.file}`, integrity: entry.integrity }
}

async function writeSetupFixtures(outDir) {
  const web = await webClient()
  const written = []
  for (const client of CLIENTS) {
    const snippet = installationSnippet(client, {
      endpoint: EXAMPLE_ENDPOINT,
      clientKeys: EXAMPLE_CLIENT_KEYS,
      ...(client === 'web' ? { webClient: web } : {}),
    })
    const directory = join(outDir, client)
    await mkdir(directory, { recursive: true })
    const path = join(directory, snippet.fileName)
    await writeFile(path, snippet.code, { mode: 0o644 })
    written.push(path)
    if (client === 'web') continue
    const push = pushSnippet(client)
    const pushPath = join(directory, push.fileName)
    await writeFile(pushPath, push.code, { mode: 0o644 })
    written.push(pushPath)
  }
  return written
}

const EXAMPLE_EVENTS = [
  {
    name: 'Signed_Up',
    legacyName: 'Signed Up',
    functionName: 'signedUp',
    typeName: 'SignedUpEvent',
    occurrences: [],
    properties: [
      {
        key: 'plan',
        legacyKey: 'plan',
        parameter: 'plan',
        type: 'string',
        integer: false,
        optional: false,
        flags: [],
      },
      {
        key: 'seats',
        legacyKey: 'seats',
        parameter: 'seats',
        type: 'number',
        integer: true,
        optional: true,
        flags: [],
      },
      {
        key: 'ratio',
        legacyKey: 'ratio',
        parameter: 'ratio',
        type: 'number',
        integer: false,
        optional: false,
        flags: [],
      },
      {
        key: 'trial',
        legacyKey: 'trial',
        parameter: 'trial',
        type: 'boolean',
        integer: false,
        optional: true,
        flags: [],
      },
      {
        key: 'source',
        legacyKey: 'source',
        parameter: 'source',
        type: 'union',
        integer: false,
        optional: false,
        flags: ['not_literal'],
      },
      {
        key: 'default_',
        legacyKey: 'default',
        parameter: 'defaultValue',
        type: 'union',
        integer: false,
        optional: true,
        flags: ['mixed_types'],
      },
    ],
  },
  {
    name: 'checkout:opened',
    legacyName: 'checkout:opened',
    functionName: 'checkoutOpened',
    typeName: 'CheckoutOpenedEvent',
    occurrences: [],
    properties: [],
  },
  {
    name: 'Cart_Viewed',
    legacyName: 'Cart Viewed',
    functionName: 'cartViewed',
    typeName: 'CartViewedEvent',
    occurrences: [],
    properties: [
      {
        key: 'items',
        legacyKey: 'items',
        parameter: 'items',
        type: 'number',
        integer: true,
        optional: true,
        flags: [],
      },
    ],
  },
]

async function loadLoggerModule() {
  const directory = await mkdtemp(join(tmpdir(), 'ayumi-loggers-'))
  try {
    const outfile = join(directory, 'loggers.mjs')
    await build({
      absWorkingDir: packageRoot,
      entryPoints: ['src/migrate/loggers.ts'],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      logLevel: 'warning',
    })
    return await import(pathToFileURL(outfile).href)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function writeLoggerFixtures(outDir) {
  const { LOGGER_FILES, loggerFor } = await loadLoggerModule()
  const written = []
  for (const client of CLIENTS) {
    const relative = LOGGER_FILES[client]
    const directory = join(outDir, client)
    await mkdir(directory, { recursive: true })
    const path = join(directory, relative.slice(relative.lastIndexOf('/') + 1))
    await writeFile(path, loggerFor(client, EXAMPLE_EVENTS), { mode: 0o644 })
    written.push(path)
  }
  return written
}

const target = process.argv[2]
if (target === undefined || target === '') {
  process.stderr.write('usage: node scripts/native-fixtures.mjs <outDir>\n')
  process.exitCode = 2
} else {
  const outDir = isAbsolute(target) ? target : resolve(process.cwd(), target)
  const written = [...(await writeSetupFixtures(outDir)), ...(await writeLoggerFixtures(outDir))]
  for (const path of written) process.stdout.write(`${path}\n`)
}
