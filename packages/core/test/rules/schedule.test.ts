import { describe, expect, it } from 'vitest'
import type { Schedule, WeeklyWindow } from '../../src/model/index.js'
import { inSchedule } from '../../src/rules/index.js'
import { at } from './helpers.js'

function weekly(timezone: string, ...windows: WeeklyWindow[]): Schedule {
  return { weekly: { timezone, windows } }
}

describe('inSchedule: bounds', () => {
  it('is always in schedule without bounds', () => {
    expect(inSchedule({}, at('2026-03-10T03:00:00.000Z'))).toBe(true)
    expect(inSchedule({}, 0)).toBe(true)
  })

  it('includes the start and excludes the end', () => {
    const schedule: Schedule = { startAt: '2026-03-10T00:00:00.000Z', endAt: '2026-03-11T00:00:00.000Z' }
    expect(inSchedule(schedule, at('2026-03-09T23:59:59.999Z'))).toBe(false)
    expect(inSchedule(schedule, at('2026-03-10T00:00:00.000Z'))).toBe(true)
    expect(inSchedule(schedule, at('2026-03-10T23:59:59.999Z'))).toBe(true)
    expect(inSchedule(schedule, at('2026-03-11T00:00:00.000Z'))).toBe(false)
  })

  it('leaves an absent bound open', () => {
    const fromOnly: Schedule = { startAt: '2026-03-10T00:00:00.000Z' }
    const untilOnly: Schedule = { endAt: '2026-03-10T00:00:00.000Z' }
    expect(inSchedule(fromOnly, at('2036-01-01T00:00:00.000Z'))).toBe(true)
    expect(inSchedule(fromOnly, at('2026-03-09T23:59:59.999Z'))).toBe(false)
    expect(inSchedule(untilOnly, at('2000-01-01T00:00:00.000Z'))).toBe(true)
    expect(inSchedule(untilOnly, at('2026-03-10T00:00:00.000Z'))).toBe(false)
  })

  it('is out of schedule when a bound or the clock cannot be read', () => {
    expect(inSchedule({ startAt: 'soon' }, at('2026-03-10T00:00:00.000Z'))).toBe(false)
    expect(inSchedule({ endAt: '2026-02-30T00:00:00.000Z' }, at('2026-01-01T00:00:00.000Z'))).toBe(false)
    expect(inSchedule({}, Number.NaN)).toBe(false)
    expect(inSchedule({}, Number.POSITIVE_INFINITY)).toBe(false)
  })
})

describe('inSchedule: weekly windows', () => {
  const weekdayMornings = weekly('Asia/Tokyo', { days: [1, 2, 3, 4, 5], start: '09:00', end: '12:00' })

  it('uses the local time and weekday of the window time zone', () => {
    expect(inSchedule(weekdayMornings, at('2026-03-09T23:59:59.999Z'))).toBe(false)
    expect(inSchedule(weekdayMornings, at('2026-03-10T00:00:00.000Z'))).toBe(true)
    expect(inSchedule(weekdayMornings, at('2026-03-10T02:59:59.999Z'))).toBe(true)
    expect(inSchedule(weekdayMornings, at('2026-03-10T03:00:00.000Z'))).toBe(false)
  })

  it('takes the weekday from the local date, not from the date in UTC', () => {
    const sundayOnly = weekly('Asia/Tokyo', { days: [0], start: '00:00', end: '24:00' })
    expect(inSchedule(sundayOnly, at('2026-03-07T14:59:59.999Z'))).toBe(false)
    expect(inSchedule(sundayOnly, at('2026-03-07T15:00:00.000Z'))).toBe(true)
    expect(inSchedule(sundayOnly, at('2026-03-08T14:59:59.999Z'))).toBe(true)
    expect(inSchedule(sundayOnly, at('2026-03-08T15:00:00.000Z'))).toBe(false)
    const saturdayWest = weekly('America/Los_Angeles', { days: [6], start: '00:00', end: '24:00' })
    expect(inSchedule(saturdayWest, at('2026-03-08T07:59:59.999Z'))).toBe(true)
    expect(inSchedule(saturdayWest, at('2026-03-08T08:00:00.000Z'))).toBe(false)
  })

  it('accepts 24:00 as the end of the day', () => {
    const evening = weekly('UTC', { days: [2], start: '18:00', end: '24:00' })
    expect(inSchedule(evening, at('2026-03-10T17:59:59.999Z'))).toBe(false)
    expect(inSchedule(evening, at('2026-03-10T18:00:00.000Z'))).toBe(true)
    expect(inSchedule(evening, at('2026-03-10T23:59:59.999Z'))).toBe(true)
    expect(inSchedule(evening, at('2026-03-11T00:00:00.000Z'))).toBe(false)
  })

  it('expresses an overnight range as two windows', () => {
    const overnight = weekly(
      'UTC',
      { days: [5], start: '22:00', end: '24:00' },
      { days: [6], start: '00:00', end: '02:00' },
    )
    expect(inSchedule(overnight, at('2026-03-13T21:59:59.999Z'))).toBe(false)
    expect(inSchedule(overnight, at('2026-03-13T22:00:00.000Z'))).toBe(true)
    expect(inSchedule(overnight, at('2026-03-14T00:00:00.000Z'))).toBe(true)
    expect(inSchedule(overnight, at('2026-03-14T01:59:59.999Z'))).toBe(true)
    expect(inSchedule(overnight, at('2026-03-14T02:00:00.000Z'))).toBe(false)
    expect(inSchedule(overnight, at('2026-03-14T22:30:00.000Z'))).toBe(false)
  })

  it('needs one matching window out of several', () => {
    const schedule = weekly(
      'UTC',
      { days: [1], start: '08:00', end: '09:00' },
      { days: [1, 3], start: '13:00', end: '14:30' },
    )
    expect(inSchedule(schedule, at('2026-03-09T08:30:00.000Z'))).toBe(true)
    expect(inSchedule(schedule, at('2026-03-09T14:29:00.000Z'))).toBe(true)
    expect(inSchedule(schedule, at('2026-03-09T14:30:00.000Z'))).toBe(false)
    expect(inSchedule(schedule, at('2026-03-11T13:00:00.000Z'))).toBe(true)
    expect(inSchedule(schedule, at('2026-03-11T08:30:00.000Z'))).toBe(false)
    expect(inSchedule(schedule, at('2026-03-10T13:30:00.000Z'))).toBe(false)
  })

  it('combines the bounds with the weekly windows', () => {
    const schedule: Schedule = {
      startAt: '2026-03-10T01:00:00.000Z',
      endAt: '2026-03-10T02:00:00.000Z',
      weekly: { timezone: 'Asia/Tokyo', windows: [{ days: [2], start: '09:00', end: '12:00' }] },
    }
    expect(inSchedule(schedule, at('2026-03-10T00:30:00.000Z'))).toBe(false)
    expect(inSchedule(schedule, at('2026-03-10T01:30:00.000Z'))).toBe(true)
    expect(inSchedule(schedule, at('2026-03-10T02:30:00.000Z'))).toBe(false)
  })

  it('skips the hour that does not exist when daylight saving time starts', () => {
    const lostHour = weekly('America/New_York', { days: [0], start: '02:00', end: '03:00' })
    const nextHour = weekly('America/New_York', { days: [0], start: '03:00', end: '04:00' })
    expect(inSchedule(lostHour, at('2026-03-08T06:59:59.999Z'))).toBe(false)
    expect(inSchedule(lostHour, at('2026-03-08T07:00:00.000Z'))).toBe(false)
    expect(inSchedule(lostHour, at('2026-03-08T07:30:00.000Z'))).toBe(false)
    expect(inSchedule(nextHour, at('2026-03-08T06:59:59.999Z'))).toBe(false)
    expect(inSchedule(nextHour, at('2026-03-08T07:00:00.000Z'))).toBe(true)
    expect(inSchedule(nextHour, at('2026-03-08T07:59:59.999Z'))).toBe(true)
    expect(inSchedule(nextHour, at('2026-03-08T08:00:00.000Z'))).toBe(false)
  })

  it('keeps a window open for both passes of the repeated hour when daylight saving time ends', () => {
    const repeated = weekly('America/New_York', { days: [0], start: '01:00', end: '02:00' })
    expect(inSchedule(repeated, at('2026-11-01T04:59:59.999Z'))).toBe(false)
    expect(inSchedule(repeated, at('2026-11-01T05:00:00.000Z'))).toBe(true)
    expect(inSchedule(repeated, at('2026-11-01T05:59:59.999Z'))).toBe(true)
    expect(inSchedule(repeated, at('2026-11-01T06:00:00.000Z'))).toBe(true)
    expect(inSchedule(repeated, at('2026-11-01T06:59:59.999Z'))).toBe(true)
    expect(inSchedule(repeated, at('2026-11-01T07:00:00.000Z'))).toBe(false)
  })

  it('follows the offset of the day, so the same local hour moves in UTC', () => {
    const nineToTen = weekly('America/New_York', {
      days: [0, 1, 2, 3, 4, 5, 6],
      start: '09:00',
      end: '10:00',
    })
    expect(inSchedule(nineToTen, at('2026-03-07T14:30:00.000Z'))).toBe(true)
    expect(inSchedule(nineToTen, at('2026-03-07T13:30:00.000Z'))).toBe(false)
    expect(inSchedule(nineToTen, at('2026-03-09T13:30:00.000Z'))).toBe(true)
    expect(inSchedule(nineToTen, at('2026-03-09T14:30:00.000Z'))).toBe(false)
  })

  it('handles a time zone with a half-hour offset', () => {
    const schedule = weekly('Asia/Kolkata', { days: [2], start: '10:00', end: '10:30' })
    expect(inSchedule(schedule, at('2026-03-10T04:29:59.999Z'))).toBe(false)
    expect(inSchedule(schedule, at('2026-03-10T04:30:00.000Z'))).toBe(true)
    expect(inSchedule(schedule, at('2026-03-10T04:59:59.999Z'))).toBe(true)
    expect(inSchedule(schedule, at('2026-03-10T05:00:00.000Z'))).toBe(false)
  })

  it('is out of schedule for a time zone or a clock value it cannot read', () => {
    const anyDay = [0, 1, 2, 3, 4, 5, 6]
    const now = at('2026-03-10T03:00:00.000Z')
    expect(inSchedule(weekly('Mars/Olympus', { days: anyDay, start: '00:00', end: '24:00' }), now)).toBe(
      false,
    )
    expect(inSchedule(weekly('', { days: anyDay, start: '00:00', end: '24:00' }), now)).toBe(false)
    expect(inSchedule(weekly('x'.repeat(100), { days: anyDay, start: '00:00', end: '24:00' }), now)).toBe(
      false,
    )
    expect(inSchedule(weekly('UTC', { days: anyDay, start: 'early', end: '24:00' }), now)).toBe(false)
    expect(inSchedule(weekly('UTC', { days: anyDay, start: '00:00', end: 'late' }), now)).toBe(false)
    expect(inSchedule(weekly('UTC', { days: anyDay, start: '00:00', end: '25:00' }), now)).toBe(false)
    expect(inSchedule(weekly('UTC', { days: anyDay, start: '00:00', end: '24:00' }), now)).toBe(true)
  })

  it('is out of schedule without windows', () => {
    expect(inSchedule({ weekly: { timezone: 'UTC', windows: [] } }, at('2026-03-10T03:00:00.000Z'))).toBe(
      false,
    )
  })
})
