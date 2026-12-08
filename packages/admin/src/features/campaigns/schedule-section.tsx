import { MAX_WEEKLY_WINDOWS, parseTimestamp, type WeeklyWindow } from '@ayumi-cx/core'
import { useState } from 'react'
import { useSession } from '../../app/index.js'
import { interpolate, useLanguage, useMessages, type Language } from '../../i18n/index.js'
import { Button, Checkbox, TextField } from '../../ui/index.js'
import { CheckboxGroup, FactList } from './controls.js'
import type { SectionProps } from './editor-context.js'
import type { CampaignText, IssueMap } from './issues.js'
import { campaignMessages } from './messages.js'
import { isValidTimeZone, timestampToZonedInput, zonedInputToTimestamp } from './zoned-time.js'

const DAYS = [1, 2, 3, 4, 5, 6, 0] as const
type DayValue = `${(typeof DAYS)[number]}`
const INVALID_BOUND = ''

function readableTime(value: string, timeZone: string, language: Language): string | null {
  const epochMs = parseTimestamp(value)
  if (epochMs === null || !isValidTimeZone(timeZone)) return null
  return new Intl.DateTimeFormat(language, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
    timeZoneName: 'short',
  }).format(epochMs)
}

function boundReadout(
  kind: 'start' | 'end',
  value: string | undefined,
  timeZone: string,
  language: Language,
  m: CampaignText,
): string | null {
  if (value === undefined) return kind === 'start' ? m.scheduleReadoutNoStart : m.scheduleReadoutNoEnd
  const when = value === INVALID_BOUND ? null : readableTime(value, timeZone, language)
  if (when === null) return null
  return interpolate(kind === 'start' ? m.scheduleReadoutStart : m.scheduleReadoutEnd, { when })
}

function BoundField({
  kind,
  label,
  value,
  timeZone,
  error,
  readOnly,
  onChange,
}: {
  kind: 'start' | 'end'
  label: string
  value: string | undefined
  timeZone: string
  error: string | undefined
  readOnly: boolean
  onChange: (timestamp: string | undefined) => void
}) {
  const { language } = useLanguage()
  const m = useMessages(campaignMessages)
  const [text, setText] = useState(() => (value ? timestampToZonedInput(value, timeZone) : ''))
  const parsed = text === '' ? undefined : zonedInputToTimestamp(text, timeZone)
  const agrees = parsed === value || (parsed === null && value === INVALID_BOUND)
  const shown = agrees ? text : value ? timestampToZonedInput(value, timeZone) : ''
  const readout = boundReadout(kind, value, timeZone, language, m)
  return (
    <div className="flex flex-col gap-1">
      <TextField
        type="datetime-local"
        label={label}
        value={shown}
        disabled={readOnly}
        error={error}
        onChange={(event) => {
          const next = event.target.value
          setText(next)
          onChange(next === '' ? undefined : (zonedInputToTimestamp(next, timeZone) ?? INVALID_BOUND))
        }}
      />
      {readout ? <p className="text-xs text-muted">{readout}</p> : null}
    </div>
  )
}

function WindowRow({
  window,
  index,
  m,
  issues,
  readOnly,
  onChange,
  onRemove,
}: {
  window: WeeklyWindow
  index: number
  m: CampaignText
  issues: IssueMap
  readOnly: boolean
  onChange: (window: WeeklyWindow) => void
  onRemove: () => void
}) {
  const path = `definition.schedule.weekly.windows.${index}`
  const position = index + 1
  return (
    <li className="rounded-md border border-line p-3">
      <fieldset className="flex flex-col gap-3">
        <legend className="text-sm font-semibold text-ink">
          {interpolate(m.window, { index: position })}
        </legend>
        <CheckboxGroup<DayValue>
          legend={m.windowDays}
          values={window.days.map((day) => String(day) as DayValue)}
          disabled={readOnly}
          error={issues.get(`${path}.days`)}
          options={DAYS.map((day) => ({ value: `${day}`, label: m[`day_${day}`] }))}
          onChange={(days) => {
            onChange({ ...window, days: days.map(Number) })
          }}
        />
        <div className="grid gap-3 md:grid-cols-2">
          <TextField
            label={m.windowStart}
            value={window.start}
            maxLength={5}
            disabled={readOnly}
            error={issues.get(`${path}.start`)}
            onChange={(event) => {
              onChange({ ...window, start: event.target.value })
            }}
          />
          <TextField
            label={m.windowEnd}
            value={window.end}
            maxLength={5}
            disabled={readOnly}
            error={issues.get(`${path}.end`)}
            onChange={(event) => {
              onChange({ ...window, end: event.target.value })
            }}
          />
        </div>
        {readOnly ? null : (
          <div>
            <Button variant="ghost" size="sm" onClick={onRemove}>
              {interpolate(m.removeWindow, { index: position })}
            </Button>
          </div>
        )}
      </fieldset>
    </li>
  )
}

export function ScheduleSection({ draft, update, issues, readOnly }: SectionProps) {
  const m = useMessages(campaignMessages)
  const { meta } = useSession()
  const reportingZone = meta?.timezone ?? 'UTC'
  const schedule = draft.definition.schedule
  const weekly = schedule.weekly
  const { language } = useLanguage()
  function setBound(field: 'startAt' | 'endAt', timestamp: string | undefined) {
    update((next) => {
      if (timestamp !== undefined) next.definition.schedule[field] = timestamp
      else if (field === 'startAt') delete next.definition.schedule.startAt
      else delete next.definition.schedule.endAt
    })
  }

  function setWindows(windows: WeeklyWindow[]) {
    update((next) => {
      const current = next.definition.schedule.weekly
      if (current) current.windows = windows
    })
  }

  if (readOnly) {
    const bound = (value: string | undefined) =>
      value === undefined ? m.valueNone : (readableTime(value, reportingZone, language) ?? value)
    return (
      <FactList
        facts={[
          [m.startAt, bound(schedule.startAt)],
          [m.endAt, bound(schedule.endAt)],
          [m.weeklyToggle, weekly ? weekly.timezone : m.valueNo],
          ...(weekly?.windows ?? []).map(
            (window, index) =>
              [
                interpolate(m.window, { index: index + 1 }),
                `${window.days.map((day) => m[`day_${String(day) as DayValue}`]).join(', ')} ${window.start}-${window.end}`,
              ] as const,
          ),
        ]}
      />
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="grid gap-4 md:grid-cols-2">
          <BoundField
            kind="start"
            label={m.startAt}
            value={schedule.startAt}
            timeZone={reportingZone}
            readOnly={readOnly}
            error={issues.get('definition.schedule.startAt')}
            onChange={(timestamp) => {
              setBound('startAt', timestamp)
            }}
          />
          <BoundField
            kind="end"
            label={m.endAt}
            value={schedule.endAt}
            timeZone={reportingZone}
            readOnly={readOnly}
            error={issues.get('definition.schedule.endAt')}
            onChange={(timestamp) => {
              setBound('endAt', timestamp)
            }}
          />
        </div>
        <p className="text-xs text-muted">{interpolate(m.scheduleZoneHint, { zone: reportingZone })}</p>
      </div>
      <Checkbox
        label={m.weeklyToggle}
        checked={weekly !== undefined}
        disabled={readOnly}
        onChange={(checked) => {
          update((next) => {
            if (checked) {
              next.definition.schedule.weekly = {
                timezone: reportingZone,
                windows: [{ days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' }],
              }
            } else {
              delete next.definition.schedule.weekly
            }
          })
        }}
      />
      {weekly ? (
        <div className="flex flex-col gap-4">
          <TextField
            label={m.weeklyTimezone}
            hint={m.weeklyTimezoneHint}
            value={weekly.timezone}
            maxLength={64}
            disabled={readOnly}
            error={
              isValidTimeZone(weekly.timezone)
                ? issues.get('definition.schedule.weekly.timezone')
                : m.timezoneInvalid
            }
            onChange={(event) => {
              const timezone = event.target.value
              update((next) => {
                if (next.definition.schedule.weekly) next.definition.schedule.weekly.timezone = timezone
              })
            }}
          />
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-semibold text-ink">{m.windows}</legend>
            <p className="text-xs text-muted">{interpolate(m.windowsHint, { max: MAX_WEEKLY_WINDOWS })}</p>
            {issues.get('definition.schedule.weekly.windows') ? (
              <p className="text-xs font-semibold text-danger">
                {issues.get('definition.schedule.weekly.windows')}
              </p>
            ) : null}
            <ol className="flex flex-col gap-3">
              {weekly.windows.map((window, index) => (
                <WindowRow
                  key={index}
                  window={window}
                  index={index}
                  m={m}
                  issues={issues}
                  readOnly={readOnly}
                  onChange={(changed) => {
                    setWindows(weekly.windows.map((item, position) => (position === index ? changed : item)))
                  }}
                  onRemove={() => {
                    setWindows(weekly.windows.filter((_, position) => position !== index))
                  }}
                />
              ))}
            </ol>
            <div>
              <Button
                size="sm"
                disabled={weekly.windows.length >= MAX_WEEKLY_WINDOWS}
                onClick={() => {
                  setWindows([...weekly.windows, { days: [1], start: '09:00', end: '17:00' }])
                }}
              >
                {m.addWindow}
              </Button>
            </div>
          </fieldset>
        </div>
      ) : null}
    </div>
  )
}
