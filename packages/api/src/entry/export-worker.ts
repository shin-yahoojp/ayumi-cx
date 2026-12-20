import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { runExport } from './export.js'
import { describeStartupFailure } from './startup.js'

const USAGE = 'Usage: node dist/export-worker/index.mjs --once'

export async function main(argv: readonly string[]): Promise<void> {
  if (argv.length !== 1 || argv[0] !== '--once') {
    process.stderr.write(`${USAGE}\n`)
    process.exitCode = 2
    return
  }
  try {
    process.exitCode = (await runExport(process.env)).ok ? 0 : 1
  } catch (error) {
    process.stderr.write(`${describeStartupFailure(error)}\n`, () => process.exit(1))
  }
}

function isMainModule(): boolean {
  const script = process.argv[1]
  if (script === undefined) return false
  try {
    return pathToFileURL(realpathSync(script)).href === import.meta.url
  } catch {
    return false
  }
}

if (isMainModule()) await main(process.argv.slice(2))
