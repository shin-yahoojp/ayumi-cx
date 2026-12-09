import { realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pathToFileURL } from 'node:url'
import { compose } from '../compose.js'
import type { Composition } from '../compose.js'
import { describeError } from '../kernel/ports/logger.js'
import { createPushTick } from './push.js'
import type { PushTick, PushTickOptions } from './push.js'
import { describeStartupFailure } from './startup.js'

const REQUEST_TIMEOUT_MS = 150_000

export interface RunningPushWorker {
  readonly port: number
  readonly composition: Composition
  close(): Promise<void>
}

function answer(outgoing: ServerResponse, status: number, body?: unknown): void {
  outgoing.statusCode = status
  outgoing.setHeader('cache-control', 'no-store')
  if (body === undefined) {
    outgoing.end()
    return
  }
  outgoing.setHeader('content-type', 'application/json; charset=utf-8')
  outgoing.end(JSON.stringify(body))
}

export function createTickListener(tick: PushTick, onError: (error: unknown) => void) {
  return (incoming: IncomingMessage, outgoing: ServerResponse): void => {
    incoming.resume()
    if (incoming.url !== '/tick') {
      answer(outgoing, 404)
      return
    }
    if (incoming.method !== 'POST') {
      outgoing.setHeader('allow', 'POST')
      answer(outgoing, 405)
      return
    }
    tick().then(
      (summary) => {
        answer(outgoing, 200, summary)
      },
      (error: unknown) => {
        onError(error)
        answer(outgoing, 500)
      },
    )
  }
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve((server.address() as AddressInfo).port)
    })
  })
}

export async function startPushWorker(
  variables: NodeJS.ProcessEnv,
  options: Omit<PushTickOptions, 'environment'> = {},
): Promise<RunningPushWorker> {
  const composition = await compose({ variables })
  const tick = createPushTick(composition, { ...options, environment: variables })
  const listener = createTickListener(tick, (error) => {
    composition.logger.error('push_tick_failed', describeError(error))
  })
  const server = createServer({ requestTimeout: REQUEST_TIMEOUT_MS }, listener)
  try {
    const port = await listen(server, composition.config.port, composition.config.host)
    composition.logger.info('push_worker_listening', { port })
    const close = (): Promise<void> =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
        server.closeAllConnections()
      }).then(() => composition.close())
    return { port, composition, close }
  } catch (error) {
    await composition.close()
    throw error
  }
}

export async function runOnce(variables: NodeJS.ProcessEnv): Promise<boolean> {
  const composition = await compose({ variables })
  try {
    const summary = await createPushTick(composition, { environment: variables })()
    composition.logger.info('push_tick_done', { tests: summary.tests, sends: summary.sends })
    return true
  } catch (error) {
    composition.logger.error('push_tick_failed', describeError(error))
    return false
  } finally {
    await composition.close()
  }
}

export async function main(argv: readonly string[]): Promise<void> {
  try {
    if (argv.includes('--http')) {
      const running = await startPushWorker(process.env)
      const stop = (): void => {
        void running.close().then(() => {
          process.exitCode = 0
        })
      }
      process.once('SIGTERM', stop)
      process.once('SIGINT', stop)
      return
    }
    process.exitCode = (await runOnce(process.env)) ? 0 : 1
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
