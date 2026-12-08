import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ConventionError,
  constantTimeEqual,
  dayKey,
  fnv1a32,
  formatTimestamp,
  isWellFormed,
  parseTimestamp,
  truncateUnits,
  ulid,
} from '../../src/conventions/index.js'
import { hasControlCharacter } from '../../src/conventions/text.js'

interface TimestampCase {
  name: string
  input: { epochMs: number }
  expected: string
}

const timestampCases = JSON.parse(
  readFileSync(new URL('../../../clients/conformance/timestamps.json', import.meta.url), 'utf8'),
) as TimestampCase[]

describe('formatTimestamp and parseTimestamp', () => {
  it('loads the conformance vectors', () => {
    expect(timestampCases.length).toBeGreaterThan(5)
  })

  it.each(timestampCases)('conformance: $name', ({ input, expected }) => {
    expect(formatTimestamp(input.epochMs)).toBe(expected)
    expect(parseTimestamp(expected)).toBe(input.epochMs)
  })

  it('rejects instants that the fixed format cannot express', () => {
    for (const epochMs of [Number.NaN, Number.POSITIVE_INFINITY, 253_402_300_800_000, -62_167_219_200_001]) {
      expect(() => formatTimestamp(epochMs)).toThrow(ConventionError)
    }
    expect(formatTimestamp(253_402_300_799_999)).toBe('9999-12-31T23:59:59.999Z')
    expect(formatTimestamp(-62_167_219_200_000)).toBe('0000-01-01T00:00:00.000Z')
  })

  it.each([
    '',
    '2026-12-01T09:30:00Z',
    '2026-12-01T09:30:00.00Z',
    '2026-12-01T09:30:00.0000Z',
    '2026-12-01T09:30:00.000z',
    '2026-12-01t09:30:00.000Z',
    '2026-12-01 09:30:00.000Z',
    '2026-12-01T09:30:00.000+00:00',
    '2026-12-01T09:30:00.000',
    '2026-13-01T09:30:00.000Z',
    '2026-02-30T09:30:00.000Z',
    '2026-12-01T24:00:00.000Z',
    '2026-12-01T09:60:00.000Z',
    '2026-12-01T09:30:60.000Z',
    '+002026-12-01T09:30:00.000Z',
    ' 2026-12-01T09:30:00.000Z',
    '2026-12-01T09:30:00.000Z ',
    '２０２６-12-01T09:30:00.000Z',
    '2026-12-0१T09:30:00.000Z',
  ])('parseTimestamp rejects %j', (text) => {
    expect(parseTimestamp(text)).toBeNull()
  })

  it('accepts a leap day and rejects the same day in a common year', () => {
    expect(parseTimestamp('2028-02-29T00:00:00.000Z')).toBe(Date.UTC(2028, 1, 29))
    expect(parseTimestamp('2027-02-29T00:00:00.000Z')).toBeNull()
  })
})

describe('dayKey', () => {
  const instant = Date.UTC(2026, 11, 1, 15, 30)

  it('evaluates the calendar day in the given time zone', () => {
    expect(dayKey(instant, 'UTC')).toBe('20261201')
    expect(dayKey(instant, 'Asia/Tokyo')).toBe('20261202')
    expect(dayKey(Date.UTC(2026, 11, 1, 4, 59), 'America/New_York')).toBe('20261130')
    expect(dayKey(Date.UTC(2026, 11, 1, 5, 0), 'America/New_York')).toBe('20261201')
  })

  it('follows daylight saving time', () => {
    expect(dayKey(Date.UTC(2026, 6, 1, 3, 59), 'America/New_York')).toBe('20260630')
    expect(dayKey(Date.UTC(2026, 6, 1, 4, 0), 'America/New_York')).toBe('20260701')
  })

  it('pads early years and keeps ASCII digits', () => {
    expect(dayKey(Date.UTC(999, 0, 2), 'UTC')).toBe('09990102')
    expect(dayKey(instant, 'Asia/Riyadh')).toMatch(/^[0-9]{8}$/)
  })

  it('rejects unknown time zones and impossible instants', () => {
    for (const timezone of ['', 'Nowhere/City', 'UTC\n', 'x'.repeat(65)]) {
      expect(() => dayKey(instant, timezone)).toThrow(ConventionError)
    }
    expect(() => dayKey(Number.NaN, 'UTC')).toThrow(ConventionError)
  })

  it('keeps working after more time zones than the cache holds', () => {
    const zones = Intl.supportedValuesOf('timeZone').slice(0, 80)
    for (const zone of zones) expect(dayKey(instant, zone)).toMatch(/^2026120[12]$/)
    expect(dayKey(instant, 'Asia/Tokyo')).toBe('20261202')
  })
})

describe('fnv1a32', () => {
  it.each([
    ['', 0x811c9dc5],
    ['a', 0xe40c292c],
    ['b', 0xe70c2de5],
    ['foobar', 0xbf9cf968],
    ['hello', 0x4f9f2cab],
  ])('hashes %j to the reference value', (text, expected) => {
    expect(fnv1a32(text)).toBe(expected)
  })

  it('hashes UTF-8 bytes and always returns an unsigned 32-bit integer', () => {
    expect(fnv1a32('é')).toBe(fnv1a32('é'))
    expect(fnv1a32('é')).not.toBe(fnv1a32('e'))
    for (const text of ['歩', '😀', 'x'.repeat(1000)]) {
      const hash = fnv1a32(text)
      expect(Number.isInteger(hash)).toBe(true)
      expect(hash).toBeGreaterThanOrEqual(0)
      expect(hash).toBeLessThanOrEqual(0xffffffff)
    }
  })
})

describe('ulid', () => {
  const zeros = new Uint8Array(10)
  const ones = new Uint8Array(10).fill(0xff)

  it('writes 26 lower-case Crockford characters', () => {
    const id = ulid(1_796_117_400_000, Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))
    expect(id).toMatch(/^[0-9a-hjkmnp-tv-z]{26}$/)
    expect(id).not.toMatch(/[ilou]/)
  })

  it('encodes known values', () => {
    expect(ulid(0, zeros)).toBe('00000000000000000000000000')
    expect(ulid(281_474_976_710_655, ones)).toBe('7zzzzzzzzzzzzzzzzzzzzzzzzz')
    expect(ulid(1, zeros)).toBe('00000000010000000000000000')
    expect(ulid(32, Uint8Array.from([0x08, 0, 0, 0, 0, 0, 0, 0, 0, 1]))).toBe('00000000101000000000000001')
  })

  it('orders by time first, then by the random part', () => {
    const times = [0, 1, 31, 32, 1023, 1024, 1_796_117_400_000, 1_796_117_400_001, 281_474_976_710_655]
    const ids = times.map((time) => ulid(time, ones))
    expect([...ids].sort()).toEqual(ids)
    expect(ulid(5, zeros) < ulid(5, Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 1]))).toBe(true)
    expect(ulid(5, ones) < ulid(6, zeros)).toBe(true)
  })

  it('rejects bad arguments', () => {
    for (const time of [-1, 1.5, Number.NaN, 281_474_976_710_656]) {
      expect(() => ulid(time, zeros)).toThrow(ConventionError)
    }
    for (const length of [0, 9, 11, 16]) {
      expect(() => ulid(0, new Uint8Array(length))).toThrow(ConventionError)
    }
  })
})

describe('truncateUnits', () => {
  it('counts UTF-16 code units', () => {
    expect(truncateUnits('abc', 3)).toBe('abc')
    expect(truncateUnits('abcd', 3)).toBe('abc')
    expect(truncateUnits('', 0)).toBe('')
    expect(truncateUnits('abc', 0)).toBe('')
  })

  it('never ends on a high surrogate', () => {
    expect(truncateUnits('ab😀', 3)).toBe('ab')
    expect(truncateUnits('ab😀', 4)).toBe('ab😀')
    expect(truncateUnits('😀', 1)).toBe('')
  })

  it('rejects a limit that is not a non-negative integer', () => {
    for (const max of [-1, 1.5, Number.NaN]) {
      expect(() => truncateUnits('abc', max)).toThrow(ConventionError)
    }
  })
})

describe('text helpers', () => {
  it('finds control characters in both ranges', () => {
    for (const text of ['\u0000', 'a\u001fb', '\u007f', '\u0080', '\u009f', 'line\nbreak']) {
      expect(hasControlCharacter(text)).toBe(true)
    }
    for (const text of ['', ' ', '~', ' ', 'é', '😀']) {
      expect(hasControlCharacter(text)).toBe(false)
    }
  })

  it('recognises lone surrogates', () => {
    expect(isWellFormed('a😀b')).toBe(true)
    expect(isWellFormed('\ud83d')).toBe(false)
    expect(isWellFormed('\ude00\ud83d')).toBe(false)
    expect(isWellFormed('\ud83d😀')).toBe(false)
  })
})

describe('constantTimeEqual', () => {
  it('compares strings', () => {
    expect(constantTimeEqual('', '')).toBe(true)
    expect(constantTimeEqual('token', 'token')).toBe(true)
    expect(constantTimeEqual('token', 'tokeN')).toBe(false)
    expect(constantTimeEqual('token', 'toke')).toBe(false)
    expect(constantTimeEqual('toke', 'token')).toBe(false)
    expect(constantTimeEqual('a', 'a\u0000')).toBe(false)
    expect(constantTimeEqual('Ā', '\u0000')).toBe(false)
  })

  it('compares byte arrays', () => {
    expect(constantTimeEqual(new Uint8Array(0), new Uint8Array(0))).toBe(true)
    expect(constantTimeEqual(Uint8Array.from([1, 2, 3]), Uint8Array.from([1, 2, 3]))).toBe(true)
    expect(constantTimeEqual(Uint8Array.from([1, 2, 3]), Uint8Array.from([1, 2, 4]))).toBe(false)
    expect(constantTimeEqual(Uint8Array.from([1, 2, 3]), Uint8Array.from([1, 2]))).toBe(false)
    expect(constantTimeEqual(Uint8Array.from([1, 2]), Uint8Array.from([1, 2, 0]))).toBe(false)
  })

  it('never treats a string and a byte array as equal', () => {
    const compare = constantTimeEqual as (a: unknown, b: unknown) => boolean
    expect(compare('', new Uint8Array(0))).toBe(false)
    expect(compare(new Uint8Array(0), '')).toBe(false)
  })
})
