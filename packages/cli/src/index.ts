import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInit } from './init/command.js'
import { createNodeIo } from './io/node-io.js'
import { runCli } from './io/run.js'
import { runMigrate } from './migrate/command.js'

const io = createNodeIo({
  assetDirectory: join(dirname(fileURLToPath(import.meta.url)), 'assets', 'clients'),
  stdinIsTerminal: process.stdin.isTTY,
  stdoutIsTerminal: process.stdout.isTTY,
  environment: process.env,
  cwd: process.cwd(),
  stdin: process.stdin,
  writeOut: (text) => process.stdout.write(text),
  writeErr: (text) => process.stderr.write(text),
})

process.exitCode = await runCli(process.argv.slice(2), io, { init: runInit, migrate: runMigrate })
