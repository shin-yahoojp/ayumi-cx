import { formatTimestamp } from '@ayumi-cx/core'
import { ConfigError } from '../kernel/config/config.js'
import type { Clock } from '../kernel/ports/clock.js'
import { StaticFilesError } from '../static/index.js'

const HEADLINE = 'The Ayumi API did not start.'

export function describeStartupFailure(error: unknown): string {
  if (error instanceof ConfigError) {
    const lines = error.violations.map(
      (violation) => `- ${violation.variable}: ${violation.message} (${violation.problem})`,
    )
    return [HEADLINE, 'Fix these settings:', ...lines].join('\n')
  }
  if (error instanceof StaticFilesError) return [HEADLINE, `- AYUMI_STATIC_DIR: ${error.message}`].join('\n')
  const name = error instanceof Error ? error.name : 'Error'
  return [HEADLINE, `- ${name}: the start-up failed before the server was ready`].join('\n')
}

// One JSON line for platforms that keep structured log records as they are.
export function startupFailureRecord(error: unknown, clock: Clock): string {
  return JSON.stringify({
    time: formatTimestamp(clock.now()),
    level: 'error',
    event: 'startup_failed',
    detail: describeStartupFailure(error),
  })
}
