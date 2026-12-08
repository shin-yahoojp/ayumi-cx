import { describe, expect, it } from 'vitest'
import {
  EMPTY_VALUE,
  calendarDayInZone,
  createFormatters,
  defineMessages,
  detectBrowserLanguage,
  interpolate,
  isLanguage,
  localized,
  messagesFor,
  parseCalendarDay,
  resolveTimeZone,
} from '../../src/i18n/index.js'
import { campaignMessages } from '../../src/features/campaigns/messages.js'

interface CatalogueLike {
  en: Record<string, string>
  ja: Record<string, string>
}

function isCatalogue(value: unknown): value is CatalogueLike {
  return typeof value === 'object' && value !== null && 'en' in value && 'ja' in value
}

const modules = import.meta.glob<Record<string, unknown>>('../../src/**/messages.ts', { eager: true })

describe('message catalogues', () => {
  const catalogues = Object.entries(modules).flatMap(([file, exports]) =>
    Object.entries(exports)
      .filter(([, value]) => isCatalogue(value))
      .map(([name, value]) => [`${file}#${name}`, value as CatalogueLike] as const),
  )

  it('finds every catalogue of the console', () => {
    expect(catalogues.length).toBeGreaterThanOrEqual(6)
  })

  for (const [name, catalogue] of catalogues) {
    it(`${name} has identical keys in en and ja and no empty text`, () => {
      expect(Object.keys(catalogue.ja).sort()).toEqual(Object.keys(catalogue.en).sort())
      for (const language of ['en', 'ja'] as const) {
        for (const [key, text] of Object.entries(catalogue[language])) {
          expect(text.trim().length, `${language}.${key}`).toBeGreaterThan(0)
        }
      }
    })

    it(`${name} uses the same placeholders in both languages`, () => {
      const placeholders = (text: string) => (text.match(/\{[a-zA-Z]+\}/g) ?? []).sort()
      for (const key of Object.keys(catalogue.en)) {
        expect(placeholders(catalogue.ja[key] ?? ''), key).toEqual(placeholders(catalogue.en[key] ?? ''))
      }
    })
  }

  it('names each event type the same in Japanese in the goal choices and in the live events', () => {
    const typeKeys = Object.keys(campaignMessages.ja).filter((key) => key.startsWith('eventType_'))
    expect(typeKeys.length).toBeGreaterThan(0)
    for (const key of typeKeys) {
      const goalKey = `event_${key.slice('eventType_'.length)}`
      expect(campaignMessages.ja[goalKey as keyof typeof campaignMessages.ja], key).toBe(
        campaignMessages.ja[key as keyof typeof campaignMessages.ja],
      )
    }
  })

  it('freezes catalogues and resolves a language', () => {
    const catalogue = defineMessages({ en: { hello: 'Hello {name}' }, ja: { hello: 'こんにちは {name}' } })
    expect(Object.isFrozen(catalogue.en)).toBe(true)
    expect(messagesFor(catalogue, 'ja').hello).toBe('こんにちは {name}')
    expect(localized(catalogue, 'hello')).toEqual({ en: 'Hello {name}', ja: 'こんにちは {name}' })
  })
})

describe('interpolate', () => {
  it('replaces known placeholders and keeps unknown ones', () => {
    expect(interpolate('Page {page} of {total}', { page: 2, total: 5 })).toBe('Page 2 of 5')
    expect(interpolate('Hi {missing}', {})).toBe('Hi {missing}')
    expect(interpolate('{a}{a}', { a: 'x' })).toBe('xx')
    expect(interpolate('open { without close', { without: 'x' })).toBe('open { without close')
  })

  it('does not read inherited properties', () => {
    expect(interpolate('{constructor}{toString}', {})).toBe('{constructor}{toString}')
  })
})

describe('language detection', () => {
  it('chooses Japanese for any ja tag and English otherwise', () => {
    expect(detectBrowserLanguage(['ja'])).toBe('ja')
    expect(detectBrowserLanguage(['fr-FR', 'ja-JP'])).toBe('ja')
    expect(detectBrowserLanguage(['en-US', 'ja'])).toBe('en')
    expect(detectBrowserLanguage(['de'])).toBe('en')
    expect(detectBrowserLanguage(undefined)).toBe('en')
    expect(isLanguage('ja')).toBe(true)
    expect(isLanguage('de')).toBe(false)
  })
})

describe('formatters', () => {
  const instant = '2026-03-31T23:30:00.000Z'

  it('formats dates in the reporting time zone', () => {
    expect(createFormatters('en', 'Asia/Tokyo').date(instant)).toBe('Apr 1, 2026')
    expect(createFormatters('en', 'UTC').date(instant)).toBe('Mar 31, 2026')
    expect(createFormatters('ja', 'Asia/Tokyo').date(instant)).toBe('2026/04/01')
    expect(createFormatters('en', 'Asia/Tokyo').dateTime(instant)).toContain('8:30')
  })

  it('formats calendar days without shifting them', () => {
    const format = createFormatters('en', 'America/Los_Angeles')
    expect(format.day('2026-01-05')).toBe('Jan 5, 2026')
    expect(format.day('20260105')).toBe('Jan 5, 2026')
    expect(format.day('2026-02-30')).toBe(EMPTY_VALUE)
    expect(format.day('2026-0105')).toBe(EMPTY_VALUE)
    expect(parseCalendarDay('2024-02-29')?.toISOString()).toBe('2024-02-29T00:00:00.000Z')
  })

  it('formats numbers and percentages per language', () => {
    const en = createFormatters('en', 'UTC')
    const ja = createFormatters('ja', 'UTC')
    expect(en.number(1234567)).toBe('1,234,567')
    expect(en.number(1.2345, 2)).toBe('1.23')
    expect(ja.number(1234567)).toBe('1,234,567')
    expect(en.percent(0.1234)).toBe('12.3%')
    expect(en.percent(0.5, 0)).toBe('50%')
    expect(ja.percent(0.1234)).toBe('12.3%')
  })

  it('writes a dash for missing or invalid values', () => {
    const format = createFormatters('en', 'UTC')
    expect(format.dateTime(null)).toBe(EMPTY_VALUE)
    expect(format.date('not a date')).toBe(EMPTY_VALUE)
    expect(format.number(Number.NaN)).toBe(EMPTY_VALUE)
    expect(format.percent(undefined)).toBe(EMPTY_VALUE)
    expect(format.percent(Number.POSITIVE_INFINITY)).toBe(EMPTY_VALUE)
  })

  it('falls back to UTC for an unknown time zone', () => {
    expect(resolveTimeZone('Mars/Olympus')).toBe('UTC')
    expect(resolveTimeZone('')).toBe('UTC')
    expect(resolveTimeZone('Asia/Tokyo')).toBe('Asia/Tokyo')
    expect(createFormatters('en', 'Nowhere/City').timeZone).toBe('UTC')
  })

  it('knows today in the reporting time zone', () => {
    const now = Date.parse('2026-12-03T16:00:00.000Z')
    expect(createFormatters('en', 'Asia/Tokyo', () => now).today()).toBe('2026-12-04')
    expect(createFormatters('en', 'UTC', () => now).today()).toBe('2026-12-03')
    expect(calendarDayInZone(now, 'America/New_York')).toBe('2026-12-03')
  })
})
