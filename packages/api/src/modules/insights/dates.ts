import { DAY_MS, MAX_REPORT_DAYS, dayKey } from '@ayumi-cx/core'
import { validationFailed } from '../../kernel/http/errors.js'

export const DEFAULT_RANGE_DAYS = 7

export interface DayRange {
  readonly from: string
  readonly to: string
  readonly fromDay: string
  readonly toDay: string
  readonly days: readonly string[]
}

function dateToMs(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`)
}

function msToDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function dateOfDay(day: string): string {
  return `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`
}

export function dayOfDate(date: string): string {
  return date.replaceAll('-', '')
}

export function shiftDate(date: string, days: number): string {
  return msToDate(dateToMs(date) + days * DAY_MS)
}

export function resolveDayRange(
  query: { from?: string | undefined; to?: string | undefined },
  now: number,
  timezone: string,
): DayRange {
  const to = query.to ?? dateOfDay(dayKey(now, timezone))
  const from = query.from ?? shiftDate(to, 1 - DEFAULT_RANGE_DAYS)
  const span = Math.round((dateToMs(to) - dateToMs(from)) / DAY_MS) + 1
  if (!Number.isFinite(span) || span < 1 || span > MAX_REPORT_DAYS) {
    throw validationFailed('to', 'the range runs forward and spans at most 92 days')
  }
  const days: string[] = []
  for (let index = 0; index < span; index += 1) days.push(dayOfDate(shiftDate(from, index)))
  return { from, to, fromDay: dayOfDate(from), toDay: dayOfDate(to), days }
}
