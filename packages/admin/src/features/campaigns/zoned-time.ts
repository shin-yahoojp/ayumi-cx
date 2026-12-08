import { formatTimestamp, parseTimestamp } from '@ayumi-cx/core'

const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/

function partsInZone(epochMs: number, timeZone: string): Record<string, number> {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  const parts: Record<string, number> = Object.create(null) as Record<string, number>
  for (const part of formatter.formatToParts(new Date(epochMs))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value)
  }
  return parts
}

function offsetAt(epochMs: number, timeZone: string): number {
  const parts = partsInZone(epochMs, timeZone)
  const asUtc = Date.UTC(
    parts.year ?? 0,
    (parts.month ?? 1) - 1,
    parts.day ?? 1,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0,
  )
  return asUtc - Math.floor(epochMs / 1000) * 1000
}

export function isValidTimeZone(timeZone: string): boolean {
  if (timeZone.trim() === '' || timeZone.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

export function timestampToZonedInput(timestamp: string, timeZone: string): string {
  const epochMs = parseTimestamp(timestamp)
  if (epochMs === null || !isValidTimeZone(timeZone)) return ''
  const parts = partsInZone(epochMs, timeZone)
  const two = (value: number | undefined) => String(value ?? 0).padStart(2, '0')
  return `${String(parts.year ?? 0).padStart(4, '0')}-${two(parts.month)}-${two(parts.day)}T${two(parts.hour)}:${two(parts.minute)}`
}

export function zonedInputToTimestamp(local: string, timeZone: string): string | null {
  const match = LOCAL_PATTERN.exec(local)
  if (!match || !isValidTimeZone(timeZone)) return null
  const [, year, month, day, hour, minute] = match.map(Number)
  const wallClock = Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1, hour ?? 0, minute ?? 0)
  if (!Number.isFinite(wallClock)) return null
  const firstGuess = wallClock - offsetAt(wallClock, timeZone)
  const corrected = wallClock - offsetAt(firstGuess, timeZone)
  try {
    return formatTimestamp(corrected)
  } catch {
    return null
  }
}
