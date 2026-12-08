import { parseTimestamp } from '../conventions/index.js'
import type { Schedule, WeeklyWindow } from '../model/index.js'

const MAX_CACHED_FORMATS = 32
const WEEKDAYS: readonly string[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MINUTES_PER_DAY = 1440

const localFormats = new Map<string, Intl.DateTimeFormat>()

interface LocalTime {
  weekday: number
  minutes: number
}

function localFormat(timezone: string): Intl.DateTimeFormat | null {
  const cached = localFormats.get(timezone)
  if (cached !== undefined) return cached
  try {
    const created = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })
    if (localFormats.size >= MAX_CACHED_FORMATS) localFormats.clear()
    localFormats.set(timezone, created)
    return created
  } catch {
    return null
  }
}

function localTime(now: number, timezone: string): LocalTime | null {
  const format = typeof timezone === 'string' && timezone.length <= 64 ? localFormat(timezone) : null
  if (format === null) return null
  let weekday = -1
  let hour = Number.NaN
  let minute = Number.NaN
  for (const part of format.formatToParts(now)) {
    if (part.type === 'weekday') weekday = WEEKDAYS.indexOf(part.value)
    else if (part.type === 'hour') hour = Number(part.value)
    else if (part.type === 'minute') minute = Number(part.value)
  }
  if (weekday < 0 || !Number.isInteger(hour) || !Number.isInteger(minute)) return null
  return { weekday, minutes: (hour % 24) * 60 + minute }
}

function clockMinutes(clock: string): number {
  if (clock.length !== 5 || clock.charCodeAt(2) !== 0x3a) return Number.NaN
  const hours = Number(clock.slice(0, 2))
  const minutes = Number(clock.slice(3, 5))
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return Number.NaN
  const total = hours * 60 + minutes
  return hours >= 0 && minutes >= 0 && minutes < 60 && total <= MINUTES_PER_DAY ? total : Number.NaN
}

function inWindow(window: WeeklyWindow, local: LocalTime): boolean {
  if (!window.days.includes(local.weekday)) return false
  return clockMinutes(window.start) <= local.minutes && local.minutes < clockMinutes(window.end)
}

function boundHolds(bound: string | undefined, holds: (at: number) => boolean): boolean {
  if (bound === undefined) return true
  const at = parseTimestamp(bound)
  return at !== null && holds(at)
}

export function inSchedule(schedule: Schedule, now: number): boolean {
  if (!Number.isFinite(now)) return false
  if (!boundHolds(schedule.startAt, (startAt) => startAt <= now)) return false
  if (!boundHolds(schedule.endAt, (endAt) => now < endAt)) return false
  if (schedule.weekly === undefined) return true
  const local = localTime(now, schedule.weekly.timezone)
  if (local === null) return false
  return schedule.weekly.windows.some((window) => inWindow(window, local))
}
