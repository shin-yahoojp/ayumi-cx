import { compose } from '../compose.js'
import { systemClock } from '../kernel/ports/clock.js'
import { createLambdaHandler } from './lambda-adapter.js'
import type { HttpApiEvent, HttpApiResult } from './lambda-adapter.js'
import { startupFailureRecord } from './startup.js'

export type { HttpApiEvent, HttpApiResult } from './lambda-adapter.js'

// The start-up error is reported as one record and not attached as a cause: the runtime prints an
// uncaught error with its whole chain, and a driver or secret-store message is not fit for the log
// (SEC-47, SEC-59).
function reportFailure(error: unknown): null {
  process.stdout.write(`${startupFailureRecord(error, systemClock)}\n`)
  return null
}

async function initialize(): Promise<(event: HttpApiEvent) => Promise<HttpApiResult>> {
  const composition = await compose({ variables: process.env }).catch(reportFailure)
  if (composition === null) throw new Error('the Ayumi API did not start')
  return createLambdaHandler(
    (request, socketAddress) =>
      Promise.resolve(composition.app.fetch(request, socketAddress === null ? {} : { socketAddress })),
    composition.config.publicUrl,
  )
}

export const handler = await initialize()
