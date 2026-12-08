import { ConventionError } from './errors.js'
import { isDigit } from './text.js'

const MIN_EPOCH_MS = -62_167_219_200_000
const MAX_EPOCH_MS = 253_402_300_799_999
const TIMESTAMP_UNITS = 24
const MAX_TIMEZONE_UNITS = 64
const MAX_CACHED_FORMATS = 32

const dayFormats = new Map<string, Intl.DateTimeFormat>()

function requireEpochMs(epochMs: number): void {
  if (!Number.isFinite(epochMs) || epochMs < MIN_EPOCH_MS || epochMs > MAX_EPOCH_MS) {
    throw new ConventionError('invalid_argument', 'epochMs is outside the years 0000 to 9999')
  }
}

export function formatTimestamp(epochMs: number): string {
  requireEpochMs(epochMs)
  return new Date(epochMs).toISOString()
}

function hasTimestampShape(text: string): boolean {
  if (text.length !== TIMESTAMP_UNITS) return false
  const separators = '    -  -  T  :  :  .   Z'
  for (let index = 0; index < TIMESTAMP_UNITS; index += 1) {
    const expected = separators.charCodeAt(index)
    const actual = text.charCodeAt(index)
    if (expected === 0x20 ? !isDigit(actual) : actual !== expected) return false
  }
  return true
}

export function parseTimestamp(text: string): number | null {
  if (typeof text !== 'string' || !hasTimestampShape(text)) return null
  const epochMs = Date.parse(text)
  if (!Number.isFinite(epochMs) || epochMs < MIN_EPOCH_MS || epochMs > MAX_EPOCH_MS) return null
  return new Date(epochMs).toISOString() === text ? epochMs : null
}

function createDayFormat(timezone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
  } catch {
    throw new ConventionError('invalid_argument', 'timezone is not a known IANA time zone')
  }
}

function dayFormat(timezone: string): Intl.DateTimeFormat {
  if (typeof timezone !== 'string' || timezone.length < 1 || timezone.length > MAX_TIMEZONE_UNITS) {
    throw new ConventionError('invalid_argument', 'timezone is not a known IANA time zone')
  }
  const cached = dayFormats.get(timezone)
  if (cached !== undefined) return cached
  const created = createDayFormat(timezone)
  if (dayFormats.size >= MAX_CACHED_FORMATS) dayFormats.clear()
  dayFormats.set(timezone, created)
  return created
}

export function dayKey(epochMs: number, timezone: string): string {
  requireEpochMs(epochMs)
  let year = ''
  let month = ''
  let day = ''
  for (const part of dayFormat(timezone).formatToParts(epochMs)) {
    if (part.type === 'year') year = part.value
    else if (part.type === 'month') month = part.value
    else if (part.type === 'day') day = part.value
  }
  const key = `${year.padStart(4, '0')}${month}${day}`
  if (key.length !== 8) throw new ConventionError('invalid_argument', 'the day cannot be written as yyyymmdd')
  return key
}
