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

const DATE_PATTERN = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/
const CLOCK_PATTERN = /^([01][0-9]|2[0-3]):([0-5][0-9])$/
const MINUTE_MS = 60_000
const OFFSET_PROBE_MS = 86_400_000
const instantFormats = new Map<string, Intl.DateTimeFormat>()

function instantFormat(timezone: string): Intl.DateTimeFormat {
  dayFormat(timezone)
  const cached = instantFormats.get(timezone)
  if (cached !== undefined) return cached
  const created = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
  if (instantFormats.size >= MAX_CACHED_FORMATS) instantFormats.clear()
  instantFormats.set(timezone, created)
  return created
}

function localMinuteOf(epochMs: number, timezone: string): number {
  const values = { year: 0, month: 0, day: 0, hour: 0, minute: 0 }
  for (const part of instantFormat(timezone).formatToParts(epochMs)) {
    if (part.type in values) values[part.type as keyof typeof values] = Number(part.value)
  }
  return Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute)
}

function offsetAt(epochMs: number, timezone: string): number {
  const floored = Math.floor(epochMs / MINUTE_MS) * MINUTE_MS
  return localMinuteOf(floored, timezone) - floored
}

function wallClock(date: string, time: string): number | null {
  const day = DATE_PATTERN.exec(date)
  const clock = CLOCK_PATTERN.exec(time)
  if (day === null || clock === null) return null
  const [year, month, dayOfMonth] = [Number(day[1]), Number(day[2]), Number(day[3])]
  const wall = Date.UTC(year, month - 1, dayOfMonth, Number(clock[1]), Number(clock[2]))
  const check = new Date(wall)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== dayOfMonth
  ) {
    return null
  }
  return wall
}

function inRange(epochMs: number): boolean {
  return Number.isFinite(epochMs) && epochMs >= MIN_EPOCH_MS && epochMs <= MAX_EPOCH_MS
}

export function localTimeToInstant(date: string, time: string, timezone: string): number | null {
  if (typeof date !== 'string' || typeof time !== 'string') return null
  const wall = wallClock(date, time)
  if (wall === null || !inRange(wall - OFFSET_PROBE_MS) || !inRange(wall + OFFSET_PROBE_MS)) return null
  const offsets = new Set([
    offsetAt(wall - OFFSET_PROBE_MS, timezone),
    offsetAt(wall, timezone),
    offsetAt(wall + OFFSET_PROBE_MS, timezone),
  ])
  const instants = [...offsets]
    .map((offset) => wall - offset)
    .filter((instant) => inRange(instant) && localMinuteOf(instant, timezone) === wall)
  return instants.length === 0 ? null : Math.min(...instants)
}
