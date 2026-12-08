import { describe, expect, it } from 'vitest'
import { checkFrequency } from '../../src/campaigns/index.js'
import type { Frequency } from '../../src/model/index.js'
import { at, makeState } from './helpers.js'

const SESSION = '5d1f6f3e-8a52-4c35-9d0b-1f2e3a4b5c6d'
const OTHER_SESSION = '7a2b9c4d-1e3f-4a5b-8c6d-0e1f2a3b4c5d'
const NOW = at('2026-03-10T03:00:00.000Z')
const ctx = { now: NOW, timezone: 'Asia/Tokyo', sessionId: SESSION }
const open: Frequency = { stopAfterConversion: false }
const blocked = (limit: string) => ({ allowed: false, limit })
const allowed = { allowed: true }

describe('checkFrequency', () => {
  it('allows a profile without campaign state', () => {
    const strict: Frequency = { maxImpressionsTotal: 1, minIntervalSeconds: 60, stopAfterConversion: true }
    expect(checkFrequency(strict, undefined, ctx)).toEqual(allowed)
  })

  it('allows everything when no limit is set', () => {
    const busy = makeState({ impressions: 999, clicks: 99, dismissals: 99, converted: true })
    expect(checkFrequency(open, busy, ctx)).toEqual(allowed)
  })

  it('limits the impressions over the lifetime of the campaign', () => {
    const frequency: Frequency = { ...open, maxImpressionsTotal: 3 }
    expect(checkFrequency(frequency, makeState({ impressions: 2 }), ctx)).toEqual(allowed)
    expect(checkFrequency(frequency, makeState({ impressions: 3 }), ctx)).toEqual(
      blocked('maxImpressionsTotal'),
    )
    expect(checkFrequency(frequency, makeState({ impressions: 4 }), ctx)).toEqual(
      blocked('maxImpressionsTotal'),
    )
  })

  it('limits the impressions per calendar day of the reporting time zone', () => {
    const frequency: Frequency = { ...open, maxImpressionsPerDay: 2 }
    const today = makeState({ dayKey: '20260310', dayImpressions: 2 })
    expect(checkFrequency(frequency, today, ctx)).toEqual(blocked('maxImpressionsPerDay'))
    expect(checkFrequency(frequency, makeState({ dayKey: '20260310', dayImpressions: 1 }), ctx)).toEqual(
      allowed,
    )
    expect(checkFrequency(frequency, today, { ...ctx, now: at('2026-03-10T14:59:59.999Z') })).toEqual(
      blocked('maxImpressionsPerDay'),
    )
    expect(checkFrequency(frequency, today, { ...ctx, now: at('2026-03-10T15:00:00.000Z') })).toEqual(allowed)
    expect(checkFrequency(frequency, today, { ...ctx, timezone: 'America/Los_Angeles' })).toEqual(allowed)
    expect(checkFrequency(frequency, makeState({ dayImpressions: 9 }), ctx)).toEqual(allowed)
  })

  it('counts the session only when the state belongs to the session of the request', () => {
    const frequency: Frequency = { ...open, maxImpressionsPerSession: 2 }
    const state = makeState({ sessionId: SESSION, sessionImpressions: 2 })
    expect(checkFrequency(frequency, state, ctx)).toEqual(blocked('maxImpressionsPerSession'))
    expect(checkFrequency(frequency, makeState({ sessionId: SESSION, sessionImpressions: 1 }), ctx)).toEqual(
      allowed,
    )
    expect(checkFrequency(frequency, state, { ...ctx, sessionId: OTHER_SESSION })).toEqual(allowed)
    expect(checkFrequency(frequency, makeState({ sessionImpressions: 5 }), ctx)).toEqual(allowed)
  })

  it('evaluates the session limit as a new session when the request has no session', () => {
    const frequency: Frequency = { ...open, maxImpressionsPerSession: 1 }
    const state = makeState({ sessionId: SESSION, sessionImpressions: 50 })
    expect(checkFrequency(frequency, state, { now: NOW, timezone: 'Asia/Tokyo' })).toEqual(allowed)
    expect(
      checkFrequency(frequency, makeState({ sessionImpressions: 50 }), { now: NOW, timezone: 'UTC' }),
    ).toEqual(allowed)
  })

  it('keeps a minimum interval between impressions', () => {
    const frequency: Frequency = { ...open, minIntervalSeconds: 3600 }
    const state = makeState({ lastCadenceAt: '2026-03-10T02:00:00.000Z' })
    expect(checkFrequency(frequency, state, { ...ctx, now: at('2026-03-10T02:59:59.999Z') })).toEqual(
      blocked('minIntervalSeconds'),
    )
    expect(checkFrequency(frequency, state, { ...ctx, now: at('2026-03-10T03:00:00.000Z') })).toEqual(allowed)
    expect(checkFrequency(frequency, makeState(), ctx)).toEqual(allowed)
    expect(checkFrequency(frequency, state, { ...ctx, now: at('2026-03-10T01:00:00.000Z') })).toEqual(
      blocked('minIntervalSeconds'),
    )
  })

  it('stays closed when the time of the last impression cannot be read', () => {
    const frequency: Frequency = { ...open, minIntervalSeconds: 1 }
    expect(checkFrequency(frequency, makeState({ lastCadenceAt: 'earlier' }), ctx)).toEqual(
      blocked('minIntervalSeconds'),
    )
  })

  it('stops after the configured number of clicks and dismissals', () => {
    const clicks: Frequency = { ...open, stopAfterClicks: 1 }
    const dismissals: Frequency = { ...open, stopAfterDismissals: 2 }
    expect(checkFrequency(clicks, makeState({ clicks: 0 }), ctx)).toEqual(allowed)
    expect(checkFrequency(clicks, makeState({ clicks: 1 }), ctx)).toEqual(blocked('stopAfterClicks'))
    expect(checkFrequency(dismissals, makeState({ dismissals: 1 }), ctx)).toEqual(allowed)
    expect(checkFrequency(dismissals, makeState({ dismissals: 2 }), ctx)).toEqual(
      blocked('stopAfterDismissals'),
    )
  })

  it('stops after a conversion only when asked to', () => {
    const converted = makeState({ converted: true })
    expect(checkFrequency({ stopAfterConversion: true }, converted, ctx)).toEqual(
      blocked('stopAfterConversion'),
    )
    expect(checkFrequency({ stopAfterConversion: false }, converted, ctx)).toEqual(allowed)
    expect(checkFrequency({ stopAfterConversion: true }, makeState(), ctx)).toEqual(allowed)
  })

  it('applies all present limits together', () => {
    const frequency: Frequency = {
      maxImpressionsTotal: 10,
      maxImpressionsPerDay: 3,
      maxImpressionsPerSession: 2,
      minIntervalSeconds: 600,
      stopAfterClicks: 2,
      stopAfterDismissals: 2,
      stopAfterConversion: true,
    }
    const within = makeState({
      impressions: 9,
      clicks: 1,
      dismissals: 1,
      dayKey: '20260310',
      dayImpressions: 2,
      sessionId: SESSION,
      sessionImpressions: 1,
      lastCadenceAt: '2026-03-10T02:50:00.000Z',
    })
    expect(checkFrequency(frequency, within, ctx)).toEqual(allowed)
    expect(checkFrequency(frequency, { ...within, impressions: 10 }, ctx)).toEqual(
      blocked('maxImpressionsTotal'),
    )
    expect(checkFrequency(frequency, { ...within, dayImpressions: 3 }, ctx)).toEqual(
      blocked('maxImpressionsPerDay'),
    )
    expect(checkFrequency(frequency, { ...within, sessionImpressions: 2 }, ctx)).toEqual(
      blocked('maxImpressionsPerSession'),
    )
    expect(checkFrequency(frequency, { ...within, lastCadenceAt: '2026-03-10T02:50:00.001Z' }, ctx)).toEqual(
      blocked('minIntervalSeconds'),
    )
    expect(checkFrequency(frequency, { ...within, clicks: 2 }, ctx)).toEqual(blocked('stopAfterClicks'))
    expect(checkFrequency(frequency, { ...within, dismissals: 2 }, ctx)).toEqual(
      blocked('stopAfterDismissals'),
    )
    expect(checkFrequency(frequency, { ...within, converted: true }, ctx)).toEqual(
      blocked('stopAfterConversion'),
    )
  })

  it('refuses a reporting time zone it does not know instead of guessing the day', () => {
    expect(() => checkFrequency(open, makeState(), { now: NOW, timezone: 'Mars/Olympus' })).toThrow()
    expect(checkFrequency(open, undefined, { now: NOW, timezone: 'Mars/Olympus' })).toEqual(allowed)
  })

  it('names one limit in a fixed order when several are reached', () => {
    const frequency: Frequency = { maxImpressionsTotal: 1, stopAfterClicks: 1, stopAfterConversion: true }
    const state = makeState({ impressions: 5, clicks: 5, converted: true })
    expect(checkFrequency(frequency, state, ctx)).toEqual(blocked('stopAfterConversion'))
    expect(checkFrequency(frequency, { ...state, converted: false }, ctx)).toEqual(blocked('stopAfterClicks'))
    expect(checkFrequency(frequency, { ...state, converted: false, clicks: 0 }, ctx)).toEqual(
      blocked('maxImpressionsTotal'),
    )
  })
})
