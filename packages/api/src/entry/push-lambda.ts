import { compose } from '../compose.js'
import { systemClock } from '../kernel/ports/clock.js'
import { describeError } from '../kernel/ports/logger.js'
import { createPushHandler, createPushTick } from './push.js'
import type { PushTickResult } from './push.js'
import { startupFailureRecord } from './startup.js'

function reportFailure(error: unknown): null {
  process.stdout.write(`${startupFailureRecord(error, systemClock)}\n`)
  return null
}

async function initialize(): Promise<(event: unknown) => Promise<PushTickResult>> {
  const composition = await compose({ variables: process.env }).catch(reportFailure)
  if (composition === null) throw new Error('the Ayumi push worker did not start')
  const tick = createPushTick(composition, { environment: process.env })
  return createPushHandler(tick, (error) => {
    composition.logger.error('push_tick_failed', describeError(error))
  })
}

export const handler = await initialize()
