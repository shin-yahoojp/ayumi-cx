import { MAX_DATE_SPAN_DAYS, dateSpanDays } from '@ayumi-cx/core'
import { useId, useState } from 'react'
import { interpolate, useMessages } from '../i18n/index.js'
import { Button } from './button.js'
import { TextInput } from './field.js'
import { Icon } from './icon.js'
import { uiMessages } from './messages.js'

export interface DateRange {
  from: string
  to: string
}

export interface DateRangePickerProps {
  label: string
  value: DateRange
  onChange: (range: DateRange) => void
  max?: string
  maxSpanDays?: number
  presets?: readonly number[]
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000

function isCalendarDay(value: string): boolean {
  if (!DAY_PATTERN.test(value)) return false
  const time = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

export type RangeProblem = 'invalid' | 'future' | null

export function rangeProblem(range: DateRange, maxSpanDays: number, max?: string): RangeProblem {
  if (!isCalendarDay(range.from) || !isCalendarDay(range.to)) return 'invalid'
  const span = dateSpanDays(range.from, range.to)
  if (span < 0 || span > maxSpanDays) return 'invalid'
  if (max !== undefined && range.to > max) return 'future'
  return null
}

export function lastDays(end: string, days: number): DateRange {
  return { from: addDays(end, -(days - 1)), to: end }
}

export function DateRangePicker({
  label,
  value,
  onChange,
  max,
  maxSpanDays = MAX_DATE_SPAN_DAYS,
  presets = [7, 30, 90],
}: DateRangePickerProps) {
  const messages = useMessages(uiMessages)
  const id = useId()
  const [draft, setDraft] = useState<DateRange | null>(null)
  const shown = draft ?? value
  const problem = draft ? rangeProblem(draft, maxSpanDays, max) : null

  function update(next: DateRange) {
    if (rangeProblem(next, maxSpanDays, max) === null) {
      setDraft(null)
      onChange(next)
      return
    }
    setDraft(next)
  }

  const end = max ?? value.to
  const errorText =
    problem === 'future'
      ? messages.dateRangeFuture
      : problem === 'invalid'
        ? interpolate(messages.dateRangeInvalid, { max: maxSpanDays + 1 })
        : null
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-[13px] leading-5 font-semibold text-ink">{label}</legend>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-from`} className="text-xs text-muted">
            {messages.dateFrom}
          </label>
          <TextInput
            id={`${id}-from`}
            type="date"
            value={shown.from}
            max={max}
            aria-invalid={problem ? true : undefined}
            aria-describedby={errorText ? `${id}-error` : undefined}
            onChange={(event) => {
              update({ from: event.target.value, to: shown.to })
            }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-to`} className="text-xs text-muted">
            {messages.dateTo}
          </label>
          <TextInput
            id={`${id}-to`}
            type="date"
            value={shown.to}
            max={max}
            aria-invalid={problem ? true : undefined}
            aria-describedby={errorText ? `${id}-error` : undefined}
            onChange={(event) => {
              update({ from: shown.from, to: event.target.value })
            }}
          />
        </div>
        <div className="flex flex-wrap gap-1">
          {presets
            .filter((days) => days >= 1 && days - 1 <= maxSpanDays)
            .map((days) => (
              <Button
                key={days}
                size="sm"
                variant="ghost"
                onClick={() => {
                  update(lastDays(end, days))
                }}
              >
                {interpolate(messages.lastDays, { days })}
              </Button>
            ))}
        </div>
      </div>
      {errorText ? (
        <p id={`${id}-error`} className="flex items-start gap-1 text-xs font-semibold text-danger">
          <Icon name="alert" size={12} className="mt-0.5" />
          <span>{errorText}</span>
        </p>
      ) : null}
    </fieldset>
  )
}
