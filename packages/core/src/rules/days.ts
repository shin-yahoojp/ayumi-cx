import { dayKey } from '../conventions/index.js'
import { DAY_MS } from '../model/limits.js'

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0')
}

export function dayNumber(day: string): number | null {
  if (day.length !== 8) return null
  const year = Number(day.slice(0, 4))
  const month = Number(day.slice(4, 6))
  const date = Number(day.slice(6, 8))
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(date)) return null
  const utc = new Date(0)
  utc.setUTCFullYear(year, month - 1, date)
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== date)
    return null
  return Math.round(utc.getTime() / DAY_MS)
}

export function dayOfNumber(number: number): string {
  const utc = new Date(number * DAY_MS)
  return `${pad(utc.getUTCFullYear(), 4)}${pad(utc.getUTCMonth() + 1, 2)}${pad(utc.getUTCDate(), 2)}`
}

export function shiftDay(day: string, days: number): string | null {
  const number = dayNumber(day)
  return number === null ? null : dayOfNumber(number + days)
}

export function recentDays(now: number, timezone: string, count: number): string[] {
  const today = dayNumber(dayKey(now, timezone))
  if (today === null) return []
  const days: string[] = []
  for (let offset = 0; offset < count; offset += 1) days.push(dayOfNumber(today - offset))
  return days
}
