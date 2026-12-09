import { realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pathToFileURL } from 'node:url'
import { getRequestListener } from '@hono/node-server'
import { compose } from '../compose.js'
import type { ComposeOptions, Composition } from '../compose.js'
import { describeError } from '../kernel/ports/logger.js'
import { createImageResponder } from '../static/images.js'
import type { ImageResponder } from '../static/images.js'
import { loadStaticSite } from '../static/index.js'
import type { StaticSite } from '../static/index.js'
import { createPushTick } from './push.js'
import { describeStartupFailure } from './startup.js'

export const SHUTDOWN_GRACE_MS = 10_000
const REQUEST_TIMEOUT_MS = 30_000
const HEADERS_TIMEOUT_MS = 15_000
const KEEP_ALIVE_TIMEOUT_MS = 5_000
const MAX_HEADER_BYTES = 16 * 1024

export type ServerOptions = ComposeOptions

export interface RunningServer {
  readonly port: number
  readonly origin: string
  readonly composition: Composition
  close(): Promise<void>
}

export type FetchHandler = (request: Request, socketAddress: string | null) => Promise<Response> | Response

export function createFetchHandler(
  composition: Composition,
  site: StaticSite | null,
  images: ImageResponder | null = null,
): FetchHandler {
  return (request, socketAddress) => {
    const bindings = socketAddress === null ? {} : { socketAddress }
    const path = new URL(request.url).pathname
    if (path === '/v1' || path.startsWith('/v1/')) return composition.app.fetch(request, bindings)
    const image = images?.respond(request) ?? null
    if (image !== null) return image
    if (site === null) return composition.app.fetch(request, bindings)
    return site.respond(request) ?? composition.app.fetch(request, bindings)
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

export function startLocalPushTimer(
  composition: Composition,
  environment: ServerOptions['variables'],
): () => void {
  const { config, logger } = composition
  if (config.cloud !== 'local' || config.push === null) return () => undefined
  const tick = createPushTick(composition, { environment })
  const timer = setInterval(() => {
    tick().catch((error: unknown) => {
      logger.error('push_tick_failed', describeError(error))
    })
  }, config.push.tickMinutes * 60_000)
  timer.unref()
  return () => {
    clearInterval(timer)
  }
}

function stop(server: Server, graceMs: number): Promise<void> {
  return new Promise((resolve) => {
    const deadline = setTimeout(() => {
      server.closeAllConnections()
    }, graceMs)
    deadline.unref()
    server.close(() => {
      clearTimeout(deadline)
      resolve()
    })
    server.closeIdleConnections()
  })
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const composition = await compose(options)
  const { config, logger } = composition
  try {
    const site =
      config.staticDir === null
        ? null
        : await loadStaticSite({
            directory: config.staticDir,
            config,
            edgeSecrets: composition.deps.secrets.edgeSecrets,
          })
    const images = createImageResponder({
      images: composition.deps.images,
      config,
      edgeSecrets: composition.deps.secrets.edgeSecrets,
    })
    const handler = createFetchHandler(composition, site, images)
    const listener = getRequestListener(
      (request, bindings) => handler(request, bindings.incoming.socket.remoteAddress ?? null),
      { autoCleanupIncoming: true },
    )
    const server = createServer(
      {
        requestTimeout: REQUEST_TIMEOUT_MS,
        headersTimeout: HEADERS_TIMEOUT_MS,
        keepAliveTimeout: KEEP_ALIVE_TIMEOUT_MS,
        maxHeaderSize: MAX_HEADER_BYTES,
      },
      (incoming, outgoing) => {
        void listener(incoming, outgoing)
      },
    )
    const port = await listen(server, config.port, config.host)
    logger.info('listening', { port, staticFiles: site?.size ?? 0 })
    const stopPushTimer = startLocalPushTimer(composition, options.variables)
    let closing: Promise<void> | null = null
    const close = (): Promise<void> => {
      stopPushTimer()
      closing ??= stop(server, SHUTDOWN_GRACE_MS).then(() => composition.close())
      return closing
    }
    const host = config.host.includes(':') ? `[${config.host}]` : config.host
    return { port, origin: `http://${host}:${String(port)}`, composition, close }
  } catch (error) {
    await composition.close()
    throw error
  }
}

function stopServer(running: RunningServer, signal: string): void {
  running.composition.logger.info('stopping', { signal })
  running.close().then(
    () => {
      process.exitCode = 0
    },
    (error: unknown) => {
      running.composition.logger.error('stop_failed', describeError(error))
      process.exitCode = 1
    },
  )
}

interface ProcessState {
  running: RunningServer | null
  pendingSignal: string | null
}

export async function main(): Promise<void> {
  const state: ProcessState = { running: null, pendingSignal: null }
  const onSignal = (signal: string): void => {
    if (state.running === null) state.pendingSignal ??= signal
    else stopServer(state.running, signal)
  }
  process.once('SIGTERM', onSignal)
  process.once('SIGINT', onSignal)
  try {
    state.running = await startServer({ variables: process.env })
  } catch (error) {
    process.stderr.write(`${describeStartupFailure(error)}\n`, () => process.exit(1))
    return
  }
  if (state.pendingSignal !== null) stopServer(state.running, state.pendingSignal)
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

if (isMainModule()) await main()
