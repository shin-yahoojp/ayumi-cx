import { describe, expect, it } from 'vitest'
import { CARD_MARKER, EMAIL_MARKER, detectPii, redactText } from '../../src/privacy/index.js'

function checkDigit(body: string): string {
  let sum = 0
  let double = true
  for (let index = body.length - 1; index >= 0; index -= 1) {
    const digit = Number(body[index])
    const value = double ? digit * 2 : digit
    sum += value > 9 ? value - 9 : value
    double = !double
  }
  return String((10 - (sum % 10)) % 10)
}

function card(body: string): string {
  return body + checkDigit(body)
}

function grouped(number: string, separator: string): string {
  return number.match(/.{1,4}/g)!.join(separator)
}

const CARD_16 = card('900000123456789')
const CARD_13 = card('900000123456')
const CARD_19 = card('900000123456789012')

describe('redactText: e-mail addresses', () => {
  it.each([
    ['mika@example.com', EMAIL_MARKER],
    ['write to mika@example.com today', `write to ${EMAIL_MARKER} today`],
    ['<mika@example.com>', `<${EMAIL_MARKER}>`],
    ['mika.sato+news%x_y-z@mail.example.co.jp', EMAIL_MARKER],
    ['a@b.cd', EMAIL_MARKER],
    ['a@b.cd, c@d.ef', `${EMAIL_MARKER}, ${EMAIL_MARKER}`],
    ['mika@example.com.', `${EMAIL_MARKER}.`],
    ['mika@example.com/path', `${EMAIL_MARKER}/path`],
    ['mika@EXAMPLE.ORG', EMAIL_MARKER],
    ['mika@sub-domain.example.org', EMAIL_MARKER],
    ['mika@example.com1', `${EMAIL_MARKER}1`],
    ['mika@example.c0m.org', EMAIL_MARKER],
    ['mika@example.com-x', `${EMAIL_MARKER}-x`],
    ['mika@example.com.x', `${EMAIL_MARKER}.x`],
    ['mailto:mika@example.com?subject=hi', `mailto:${EMAIL_MARKER}?subject=hi`],
    ['日本語mika@example.com日本語', `日本語${EMAIL_MARKER}日本語`],
    ['x@y@example.com', `x@${EMAIL_MARKER}`],
    ['mika@example.com@example.org', `${EMAIL_MARKER}@example.org`],
  ])('%j becomes %j', (text, expected) => {
    expect(redactText(text)).toBe(expected)
  })

  it.each([
    'no address here',
    '@example.com',
    'mika@',
    'mika@example',
    'mika@example.c',
    'mika@.com',
    'mika@example..com',
    'mika@example.123',
    'mika @example.com',
    'mika@ example.com',
    'user@host',
    '@',
    '@@@@',
    'a@b',
    'a@b.c1',
  ])('leaves %j alone', (text) => {
    expect(redactText(text)).toBe(text)
    expect(detectPii(text)).toBeNull()
  })

  it('replaces at most 64 characters of local part', () => {
    expect(redactText(`${'a'.repeat(64)}@example.com`)).toBe(EMAIL_MARKER)
    expect(redactText(`${'a'.repeat(70)}@example.com`)).toBe(`${'a'.repeat(6)}${EMAIL_MARKER}`)
  })

  it('accepts labels of up to 63 characters and stops at a longer one', () => {
    expect(redactText(`a@${'b'.repeat(63)}.com`)).toBe(EMAIL_MARKER)
    expect(redactText(`a@${'b'.repeat(64)}.com`)).toBe(`a@${'b'.repeat(64)}.com`)
    expect(redactText(`a@x.${'b'.repeat(64)}.com`)).toBe(`${EMAIL_MARKER}${'b'.repeat(40)}.com`)
    expect(redactText(`a@x.${'1'.repeat(64)}.com`)).toBe(`a@x.${'1'.repeat(64)}.com`)
  })

  it('needs a final label of 2 to 24 letters', () => {
    expect(redactText(`a@b.${'c'.repeat(24)}`)).toBe(EMAIL_MARKER)
    expect(redactText(`a@b.${'c'.repeat(25)}`)).toBe(`${EMAIL_MARKER}c`)
    expect(redactText('a@b.c')).toBe('a@b.c')
  })
})

describe('redactText: payment-card numbers', () => {
  it('builds test numbers that pass the Luhn check', () => {
    expect(checkDigit('7992739871')).toBe('3')
    expect(CARD_16).toHaveLength(16)
    expect(CARD_13).toHaveLength(13)
    expect(CARD_19).toHaveLength(19)
  })

  it.each([
    [CARD_16, CARD_MARKER],
    [CARD_13, CARD_MARKER],
    [CARD_19, CARD_MARKER],
    [grouped(CARD_16, ' '), CARD_MARKER],
    [grouped(CARD_16, '-'), CARD_MARKER],
    [`${CARD_16.slice(0, 4)} ${CARD_16.slice(4, 8)}-${CARD_16.slice(8)}`, CARD_MARKER],
    [`card ${grouped(CARD_16, ' ')} expires soon`, `card ${CARD_MARKER} expires soon`],
    [`(${CARD_16})`, `(${CARD_MARKER})`],
    [`${CARD_16}, ${CARD_13}`, `${CARD_MARKER}, ${CARD_MARKER}`],
    [`n=${CARD_16};`, `n=${CARD_MARKER};`],
    [`x${CARD_16}y`, `x${CARD_MARKER}y`],
    [`order 12 ${grouped(CARD_16, ' ')}`, `order 12 ${CARD_MARKER}`],
    [`${CARD_16}-`, `${CARD_MARKER}-`],
    [CARD_16.split('').join(' '), CARD_MARKER],
  ])('%j becomes %j', (text, expected) => {
    expect(redactText(text)).toBe(expected)
  })

  it('prefers the longest run that passes the check', () => {
    for (let digit = 0; digit <= 9; digit += 1) {
      const longer = `${CARD_16}${digit}`
      const passes = checkDigit(longer.slice(0, -1)) === longer.slice(-1)
      const expected = passes ? CARD_MARKER : `${CARD_MARKER} ${digit}`
      expect(redactText(`${grouped(CARD_16, ' ')} ${digit}`)).toBe(expected)
    }
  })

  it('ignores digit runs that fail the Luhn check', () => {
    const wrong = CARD_16.slice(0, 15) + String((Number(CARD_16[15]) + 1) % 10)
    for (const text of [wrong, grouped(wrong, ' '), grouped(wrong, '-')]) {
      expect(redactText(text)).toBe(text)
      expect(detectPii(text)).toBeNull()
    }
  })

  it('ignores runs of fewer than 13 or more than 19 digits', () => {
    const twelve = card('90000012345')
    const twenty = card('9000001234567890123')
    expect(twelve).toHaveLength(12)
    expect(twenty).toHaveLength(20)
    expect(redactText(twelve)).toBe(twelve)
    expect(redactText(twenty)).toBe(twenty)
    expect(redactText('0'.repeat(12))).toBe('0'.repeat(12))
    expect(redactText('0'.repeat(20))).toBe('0'.repeat(20))
  })

  it('treats a run of zeros of card length as a match, because it passes the check', () => {
    expect(redactText('0'.repeat(16))).toBe(CARD_MARKER)
  })

  it('does not match a number that touches another digit', () => {
    expect(redactText(`1${CARD_19}`)).toBe(`1${CARD_19}`)
    expect(redactText(`${CARD_19}1`)).toBe(`${CARD_19}1`)
  })

  it('accepts single separators only', () => {
    const double = grouped(CARD_16, '  ')
    const mixed = grouped(CARD_16, ' -')
    const dotted = grouped(CARD_16, '.')
    for (const text of [double, mixed, dotted]) expect(redactText(text)).toBe(text)
  })

  it('reports the first kind found', () => {
    expect(detectPii(`mika@example.com ${CARD_16}`)).toBe('email')
    expect(detectPii(CARD_16)).toBe('card')
    expect(detectPii('')).toBeNull()
    expect(redactText(`${CARD_16}@example.com`)).toBe(EMAIL_MARKER)
    expect(redactText(`mika@example.com ${CARD_16}`)).toBe(`${EMAIL_MARKER} ${CARD_MARKER}`)
  })

  it('is idempotent', () => {
    const once = redactText(`mika@example.com paid with ${grouped(CARD_16, '-')}`)
    expect(redactText(once)).toBe(once)
  })
})

describe('scanners stay linear on hostile input', () => {
  const size = 400_000
  const hostile: [string, string][] = [
    ['at signs only', '@'.repeat(size)],
    ['alternating letter and at sign', 'a@'.repeat(size / 2)],
    ['long local parts', `${'a'.repeat(64)}@`.repeat(size / 65)],
    ['a local run without an at sign', 'a'.repeat(size)],
    ['an at sign followed by dotted labels without a final label', `a@${'1.'.repeat(size / 2)}`],
    ['many unfinished domains', 'a@b.c1 '.repeat(size / 7)],
    ['an at sign followed by one huge label', `a@${'b'.repeat(size)}`],
    ['digits only', '9'.repeat(size)],
    ['single digits with spaces', '9 '.repeat(size / 2)],
    ['single digits with hyphens', '1-'.repeat(size / 2)],
    ['groups of eighteen digits', `${'9'.repeat(18)} `.repeat(size / 19)],
    ['digits with double separators', '12  '.repeat(size / 4)],
    ['mixed', 'a@b.c 1 2 3 4 5 6 7 8 9 0 1 2 @'.repeat(size / 32)],
  ]

  it.each(hostile)('%s', (_name, text) => {
    const started = performance.now()
    const result = redactText(text)
    detectPii(text)
    const elapsed = performance.now() - started
    expect(result.length).toBeLessThanOrEqual(text.length + 32)
    expect(elapsed).toBeLessThan(1500)
  })

  it('scales linearly rather than quadratically', () => {
    const measure = (units: number): number => {
      const text = '9 '.repeat(units / 2) + 'a@b.c1 '.repeat(units / 7)
      let best = Number.POSITIVE_INFINITY
      for (let round = 0; round < 3; round += 1) {
        const started = performance.now()
        redactText(text)
        best = Math.min(best, performance.now() - started)
      }
      return best
    }
    measure(50_000)
    const small = measure(100_000)
    const large = measure(1_600_000)
    expect(large).toBeLessThan(Math.max(small, 1) * 16 * 8)
  })
})
