import { formatTimestamp } from '@ayumi-cx/core'
import type { Clock } from './clock.js'

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

export type LogValue = string | number | boolean | null
export type LogFields = Readonly<Record<string, LogValue | undefined>>

export interface Logger {
  debug(event: string, fields?: LogFields): void
  info(event: string, fields?: LogFields): void
  warn(event: string, fields?: LogFields): void
  error(event: string, fields?: LogFields): void
  child(fields: LogFields): Logger
}

export interface LogSink {
  write(line: string): void
}

export interface LoggerOptions {
  level: LogLevel
  clock: Clock
  sink: LogSink
  redact?: readonly string[]
}

export const REDACTED = '[redacted]'
export const MAX_LOG_STRING_UNITS = 512
export const MAX_LOG_FIELDS = 32
const MAX_STACK_FRAMES = 8

export const REDACTED_KEY_PARTS: readonly string[] = [
  'secret',
  'token',
  'password',
  'passphrase',
  'authorization',
  'cookie',
  'csrf',
  'credential',
  'body',
  'payload',
  'address',
  'visitor',
  'userid',
  'userkey',
  'profileid',
  'email',
  'apikey',
  'clientkey',
  'proof',
  'query',
  'search',
  'origin',
  'referrer',
  'handle',
]

export const REDACTED_KEY_NAMES: readonly string[] = ['ip', 'url', 'path', 'code', 'key', 'hash', 'message']

const RESERVED_KEYS: readonly string[] = ['time', 'level', 'event']
const FORBIDDEN_KEYS: readonly string[] = ['__proto__', 'prototype', 'constructor']

function normalizeKey(key: string): string {
  let normalized = ''
  for (const char of key.toLowerCase()) {
    if ((char >= 'a' && char <= 'z') || (char >= '0' && char <= '9')) normalized += char
  }
  return normalized
}

function createRedactor(extra: readonly string[]): (key: string) => boolean {
  const names = new Set([...REDACTED_KEY_NAMES, ...extra.map(normalizeKey)])
  return (key) => {
    const normalized = normalizeKey(key)
    return names.has(normalized) || REDACTED_KEY_PARTS.some((part) => normalized.includes(part))
  }
}

function printable(value: LogValue): LogValue {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return value
  return value.length > MAX_LOG_STRING_UNITS ? value.slice(0, MAX_LOG_STRING_UNITS) : value
}

function isLogValue(value: unknown): value is LogValue {
  return (
    value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
  )
}

export function createLogger(options: LoggerOptions): Logger {
  const threshold = LOG_LEVELS.indexOf(options.level)
  const isRedacted = createRedactor(options.redact ?? [])

  function assign(entry: Record<string, LogValue>, fields: LogFields): void {
    for (const key of Object.keys(fields)) {
      if (Object.keys(entry).length >= MAX_LOG_FIELDS) return
      const value: unknown = fields[key]
      if (value === undefined || RESERVED_KEYS.includes(key) || FORBIDDEN_KEYS.includes(key)) continue
      if (isRedacted(key)) entry[key] = REDACTED
      else if (isLogValue(value)) entry[key] = printable(value)
      else entry[key] = REDACTED
    }
  }

  function build(bound: LogFields): Logger {
    function write(level: LogLevel, event: string, fields: LogFields | undefined): void {
      if (LOG_LEVELS.indexOf(level) < threshold) return
      const entry: Record<string, LogValue> = Object.create(null) as Record<string, LogValue>
      entry.time = formatTimestamp(options.clock.now())
      entry.level = level
      entry.event = printable(event)
      assign(entry, bound)
      if (fields !== undefined) assign(entry, fields)
      options.sink.write(JSON.stringify(entry))
    }
    return {
      debug: (event, fields) => write('debug', event, fields),
      info: (event, fields) => write('info', event, fields),
      warn: (event, fields) => write('warn', event, fields),
      error: (event, fields) => write('error', event, fields),
      child: (fields) => build({ ...bound, ...fields }),
    }
  }

  return build({})
}

// The message of an error may quote input or a secret, so only its class and call sites are logged.
export function describeError(error: unknown): LogFields {
  if (!(error instanceof Error)) return { errorName: typeof error }
  const frames = (error.stack ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at '))
    .slice(0, MAX_STACK_FRAMES)
  return { errorName: error.name, errorStack: frames.join(' | ') }
}

export const standardOutputSink: LogSink = Object.freeze({
  write(line: string): void {
    process.stdout.write(`${line}\n`)
  },
})
