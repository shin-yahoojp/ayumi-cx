import { spawn, spawnSync } from 'node:child_process'
import { constants, createWriteStream, rmSync } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { constants as osConstants, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const clients = join(root, 'packages', 'clients')
const PLATFORMS = ['ios', 'android', 'flutter', 'web']
const LOG_TAIL_LINES = 60
const FLUTTER_FIXTURE_PREFIX = '.native-fixtures-'
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const temporaryPaths = new Set()
const runningChildren = new Set()

function stopOnSignal(signal) {
  for (const child of runningChildren) child.kill(signal)
  for (const path of temporaryPaths) rmSync(path, { recursive: true, force: true })
  process.exit(128 + osConstants.signals[signal])
}

function removeTemporaryPathsOnSignal() {
  for (const signal of STOP_SIGNALS) process.once(signal, () => stopOnSignal(signal))
}

async function makeTemporaryDirectory(prefix) {
  const path = await mkdtemp(prefix)
  temporaryPaths.add(path)
  return path
}

async function removeTemporaryDirectory(path) {
  await rm(path, { recursive: true, force: true })
  temporaryPaths.delete(path)
}

function parseArguments(argv) {
  const options = { strict: false, network: false, simulator: undefined, platforms: [...PLATFORMS] }
  const selected = []
  for (const argument of argv) {
    if (argument === '--strict') options.strict = true
    else if (argument === '--network') options.network = true
    else if (argument.startsWith('--ios-simulator='))
      options.simulator = argument.slice('--ios-simulator='.length)
    else if (PLATFORMS.includes(argument)) selected.push(argument)
    else throw new Error(`unknown argument: ${argument}`)
  }
  if (selected.length > 0) options.platforms = selected
  return options
}

async function isExecutable(path) {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function findTool(name) {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (directory === '') continue
    const candidate = join(directory, name)
    if (await isExecutable(candidate)) return candidate
  }
  return undefined
}

async function missingTools(names) {
  const missing = []
  for (const name of names) {
    if ((await findTool(name)) === undefined) missing.push(name)
  }
  return missing
}

function tail(text) {
  return text.split('\n').slice(-LOG_TAIL_LINES).join('\n')
}

function run(label, command, args, { cwd, env, logDirectory }) {
  const logPath = join(logDirectory, `${label.replace(/[^a-z0-9]+/gi, '-')}.log`)
  process.stdout.write(`  $ ${[command, ...args].join(' ')}\n`)
  return new Promise((resolve) => {
    const log = createWriteStream(logPath)
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    runningChildren.add(child)
    child.stdout.pipe(log, { end: false })
    child.stderr.pipe(log, { end: false })
    child.on('error', (error) => {
      log.end(`${error.message}\n`, () => resolve({ ok: false, logPath }))
    })
    child.on('close', (code) => {
      runningChildren.delete(child)
      log.end(() => resolve({ ok: code === 0, logPath }))
    })
  })
}

async function runSteps(steps, context) {
  for (const step of steps) {
    const result = await run(step.label, step.command, step.args, {
      ...context,
      cwd: step.cwd,
      env: step.env,
    })
    if (!result.ok) {
      const output = await readFile(result.logPath, 'utf8')
      return { status: 'failed', detail: `${step.label} failed`, output: tail(output) }
    }
  }
  return { status: 'passed', detail: steps.map((step) => step.label).join(', ') }
}

function availableIphone(preferred) {
  const listing = spawnSync('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], {
    encoding: 'utf8',
  })
  if (listing.status !== 0) return undefined
  const devices = Object.values(JSON.parse(listing.stdout).devices ?? {}).flat()
  const iphones = devices.filter((device) => device.isAvailable !== false && device.name.startsWith('iPhone'))
  if (preferred !== undefined) return iphones.find((device) => device.name === preferred)?.name
  const booted = iphones.find((device) => device.state === 'Booted')
  return (booted ?? iphones[0])?.name
}

async function testIos(options, context) {
  if (process.platform !== 'darwin') return { status: 'skipped', detail: 'iOS tests need macOS with Xcode' }
  const missing = await missingTools(['xcodebuild', 'xcrun'])
  if (missing.length > 0) return { status: 'skipped', detail: `missing ${missing.join(', ')}; install Xcode` }
  const simulator = availableIphone(options.simulator)
  if (simulator === undefined) {
    const wanted =
      options.simulator === undefined ? 'an iPhone simulator' : `the simulator "${options.simulator}"`
    return { status: 'skipped', detail: `no available ${wanted}; add one in Xcode` }
  }
  const directory = join(clients, 'ios')
  const fixtures = join(context.fixtures, 'ios')
  const architecture = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  return runSteps(
    [
      {
        label: `xcodebuild test (${simulator})`,
        command: 'xcodebuild',
        args: [
          'test',
          '-scheme',
          'Ayumi',
          '-destination',
          `platform=iOS Simulator,name=${simulator}`,
          '-derivedDataPath',
          join(context.workDirectory, 'ios-derived-data'),
        ],
        cwd: directory,
      },
      {
        label: 'swiftc -typecheck generated snippet and loggers',
        command: 'xcrun',
        args: [
          '--sdk',
          'iphonesimulator',
          'swiftc',
          '-typecheck',
          '-target',
          `${architecture}-apple-ios15.0-simulator`,
          join(directory, 'Ayumi.swift'),
          join(fixtures, 'AyumiSetup.swift'),
          join(fixtures, 'AyumiPush.swift'),
          join(fixtures, 'AyumiEvents.swift'),
        ],
        cwd: directory,
      },
    ],
    context,
  )
}

async function androidEnvironmentProblem() {
  if ((await findTool('gradle')) === undefined) return 'missing gradle on PATH'
  const javaHome = process.env.JAVA_HOME
  if (javaHome === undefined || javaHome === '') return 'JAVA_HOME is not set; point it at a JDK 17 or newer'
  if (!(await isExecutable(join(javaHome, 'bin', 'java'))))
    return `JAVA_HOME does not contain bin/java: ${javaHome}`
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
  if (sdk === undefined || sdk === '') return 'ANDROID_HOME is not set; point it at an Android SDK'
  try {
    await access(join(sdk, 'platforms'))
  } catch {
    return `ANDROID_HOME has no platforms directory: ${sdk}`
  }
  return undefined
}

async function testAndroid(options, context) {
  const problem = await androidEnvironmentProblem()
  if (problem !== undefined) return { status: 'skipped', detail: problem }
  const directory = join(clients, 'android')
  const offline = options.network ? [] : ['--offline']
  try {
    return await runSteps(
      [
        { label: 'gradle test', command: 'gradle', args: [...offline, 'test'], cwd: directory },
        {
          label: 'gradle assembleDebug with generated snippet and loggers',
          command: 'gradle',
          args: [...offline, 'assembleDebug', `-PayumiExtraSources=${join(context.fixtures, 'android')}`],
          cwd: directory,
        },
      ],
      context,
    )
  } finally {
    spawnSync('gradle', ['--stop'], { cwd: directory, stdio: 'ignore' })
  }
}

async function testFlutter(_options, context) {
  const missing = await missingTools(['flutter', 'dart'])
  if (missing.length > 0)
    return { status: 'skipped', detail: `missing ${missing.join(', ')}; install Flutter` }
  const directory = join(clients, 'flutter')
  await removeStaleFlutterFixtures(directory)
  const fixtureDirectory = await makeTemporaryDirectory(join(directory, FLUTTER_FIXTURE_PREFIX))
  try {
    await copyFile(join(directory, 'lib', 'ayumi.dart'), join(fixtureDirectory, 'ayumi.dart'))
    for (const name of ['ayumi_setup.dart', 'ayumi_push.dart', 'ayumi_events.dart']) {
      await copyFile(join(context.fixtures, 'flutter', name), join(fixtureDirectory, name))
    }
    return await runSteps(
      [
        { label: 'flutter analyze', command: 'flutter', args: ['analyze', 'lib', 'test'], cwd: directory },
        { label: 'flutter test', command: 'flutter', args: ['test'], cwd: directory },
        {
          label: 'dart analyze generated snippet and loggers',
          command: 'dart',
          args: ['analyze', fixtureDirectory],
          cwd: directory,
        },
      ],
      context,
    )
  } finally {
    await removeTemporaryDirectory(fixtureDirectory)
  }
}

async function removeStaleFlutterFixtures(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(FLUTTER_FIXTURE_PREFIX)) continue
    await rm(join(directory, entry.name), { recursive: true, force: true })
  }
}

async function testWeb(_options, context) {
  const dist = join(clients, 'web', 'dist')
  const directory = join(context.workDirectory, 'web')
  await mkdir(directory, { recursive: true })
  try {
    for (const name of ['ayumi.mjs', 'ayumi.d.mts']) await copyFile(join(dist, name), join(directory, name))
  } catch {
    return { status: 'failed', detail: 'packages/clients/web/dist is missing; run pnpm build first' }
  }
  await copyFile(join(context.fixtures, 'web', 'ayumi-events.ts'), join(directory, 'ayumi-events.ts'))
  return runSteps(
    [
      {
        label: 'tsc --noEmit generated loggers',
        command: process.execPath,
        args: [
          join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
          '--noEmit',
          '--strict',
          '--target',
          'es2023',
          '--lib',
          'es2023,dom',
          '--module',
          'esnext',
          '--moduleResolution',
          'bundler',
          join(directory, 'ayumi-events.ts'),
        ],
        cwd: directory,
      },
    ],
    context,
  )
}

const RUNNERS = { ios: testIos, android: testAndroid, flutter: testFlutter, web: testWeb }

async function writeFixtures(context) {
  const result = await run(
    'native-fixtures',
    process.execPath,
    [join(root, 'packages', 'cli', 'scripts', 'native-fixtures.mjs'), context.fixtures],
    { cwd: join(root, 'packages', 'cli'), logDirectory: context.logDirectory },
  )
  if (result.ok) return undefined
  return tail(await readFile(result.logPath, 'utf8'))
}

function printSummary(results) {
  process.stdout.write('\nNative suites\n')
  for (const [platform, result] of results) {
    process.stdout.write(`  ${platform.padEnd(8)} ${result.status.padEnd(8)} ${result.detail}\n`)
  }
}

function exitCode(results, strict) {
  const statuses = results.map(([, result]) => result.status)
  if (statuses.includes('failed')) return 1
  if (strict && statuses.includes('skipped')) return 1
  return 0
}

const USAGE = `usage: node scripts/test-native.mjs [--strict] [--network] [--ios-simulator=<name>] [${PLATFORMS.join('|')} ...]`

async function main() {
  let options
  try {
    options = parseArguments(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${USAGE}\n`)
    process.exitCode = 2
    return
  }
  removeTemporaryPathsOnSignal()
  const workDirectory = await makeTemporaryDirectory(join(tmpdir(), 'ayumi-native-'))
  const context = {
    workDirectory,
    fixtures: join(workDirectory, 'fixtures'),
    logDirectory: join(workDirectory, 'logs'),
  }
  await mkdir(context.logDirectory, { recursive: true })
  const results = []
  try {
    process.stdout.write('Generating installation snippets and loggers\n')
    const fixtureError = await writeFixtures(context)
    if (fixtureError !== undefined) {
      process.stderr.write(`${fixtureError}\n`)
      results.push([
        'fixtures',
        { status: 'failed', detail: 'packages/cli/scripts/native-fixtures.mjs failed' },
      ])
    } else {
      for (const platform of options.platforms) {
        process.stdout.write(`\n[${platform}]\n`)
        const result = await RUNNERS[platform](options, context)
        if (result.output !== undefined) process.stderr.write(`${result.output}\n`)
        process.stdout.write(`  ${result.status}: ${result.detail}\n`)
        results.push([platform, result])
      }
    }
  } finally {
    await removeTemporaryDirectory(workDirectory)
  }
  printSummary(results)
  process.exitCode = exitCode(results, options.strict)
}

await main()
