import type { Language } from './catalogue.js'

export interface Formatters {
  readonly timeZone: string
  readonly ownTimeZone: string
  dateTime(value: string | number | null | undefined): string
  date(value: string | number | null | undefined): string
  relative(value: string | number | null | undefined): string
  exact(value: string | number | null | undefined): string
  exactSeconds(value: string | number | null | undefined, fractionDigits?: 0 | 3): string
  day(value: string | null | undefined): string
  number(value: number | null | undefined, maximumFractionDigits?: number): string
  percent(ratio: number | null | undefined, fractionDigits?: number): string
  today(): string
}

export const EMPTY_VALUE = '—'
const DAY_PATTERNS = [/^(\d{4})-(\d{2})-(\d{2})$/, /^(\d{4})(\d{2})(\d{2})$/]

export function resolveTimeZone(timeZone: string | null | undefined): string {
  if (typeof timeZone !== 'string' || timeZone.length === 0) return 'UTC'
  try {
    return new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone
  } catch {
    return 'UTC'
  }
}

function toDate(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date : null
}

export function parseCalendarDay(value: string): Date | null {
  const match = DAY_PATTERNS.map((pattern) => pattern.exec(value)).find((entry) => entry !== null)
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  const valid =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  return valid ? date : null
}

function localeOf(language: Language): string {
  return language === 'ja' ? 'ja-JP' : 'en-US'
}

export function calendarDayInZone(epochMs: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(epochMs))
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000

function previousDay(day: string): string {
  const date = parseCalendarDay(day)
  if (!date) return day
  return new Date(date.getTime() - 24 * HOUR_MS).toISOString().slice(0, 10)
}

export function createFormatters(
  language: Language,
  timeZoneInput: string | null | undefined,
  now: () => number = Date.now,
  ownTimeZoneInput: string | null | undefined = Intl.DateTimeFormat().resolvedOptions().timeZone,
): Formatters {
  const timeZone = resolveTimeZone(timeZoneInput)
  const ownTimeZone = resolveTimeZone(ownTimeZoneInput)
  const locale = localeOf(language)
  const dateTimeFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  })
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone })
  const ownTimeFormat = new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone: ownTimeZone })
  const ownExactFormat = new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone: ownTimeZone,
  })
  const ownSecondsFormat = (fractionDigits: 0 | 3) =>
    new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      fractionalSecondDigits: fractionDigits === 3 ? 3 : undefined,
      hourCycle: 'h23',
      timeZoneName: 'short',
      timeZone: ownTimeZone,
    })
  const ownSecondsFormats = { 0: ownSecondsFormat(0), 3: ownSecondsFormat(3) } as const
  const ownDateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: ownTimeZone })
  const ownMonthDayFormat = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    timeZone: ownTimeZone,
  })
  const relativeFormat = new Intl.RelativeTimeFormat(locale, { numeric: 'always' })
  const relativeWords = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })
  return {
    timeZone,
    ownTimeZone,
    dateTime(value) {
      const date = toDate(value)
      return date ? dateTimeFormat.format(date) : EMPTY_VALUE
    },
    date(value) {
      const date = toDate(value)
      return date ? dateFormat.format(date) : EMPTY_VALUE
    },
    relative(value) {
      const date = toDate(value)
      if (!date) return EMPTY_VALUE
      const current = now()
      const elapsed = current - date.getTime()
      if (elapsed < 0) return ownExactFormat.format(date)
      if (elapsed < MINUTE_MS) return relativeWords.format(0, 'second')
      if (elapsed < HOUR_MS) return relativeFormat.format(-Math.floor(elapsed / MINUTE_MS), 'minute')
      const valueDay = calendarDayInZone(date.getTime(), ownTimeZone)
      const todayDay = calendarDayInZone(current, ownTimeZone)
      if (valueDay === todayDay) return relativeFormat.format(-Math.floor(elapsed / HOUR_MS), 'hour')
      if (valueDay === previousDay(todayDay)) {
        return `${relativeWords.format(-1, 'day')} ${ownTimeFormat.format(date)}`
      }
      if (valueDay.slice(0, 4) === todayDay.slice(0, 4)) return ownMonthDayFormat.format(date)
      return ownDateFormat.format(date)
    },
    exact(value) {
      const date = toDate(value)
      return date ? ownExactFormat.format(date) : EMPTY_VALUE
    },
    exactSeconds(value, fractionDigits = 0) {
      const date = toDate(value)
      return date ? ownSecondsFormats[fractionDigits].format(date) : EMPTY_VALUE
    },
    day(value) {
      const date = typeof value === 'string' ? parseCalendarDay(value) : null
      return date ? dayFormat.format(date) : EMPTY_VALUE
    },
    number(value, maximumFractionDigits = 0) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return EMPTY_VALUE
      return new Intl.NumberFormat(locale, { maximumFractionDigits }).format(value)
    },
    percent(ratio, fractionDigits = 1) {
      if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return EMPTY_VALUE
      return new Intl.NumberFormat(locale, {
        style: 'percent',
        minimumFractionDigits: fractionDigits,
        maximumFractionDigits: fractionDigits,
      }).format(ratio)
    },
    today() {
      return calendarDayInZone(now(), timeZone)
    },
  }
}
