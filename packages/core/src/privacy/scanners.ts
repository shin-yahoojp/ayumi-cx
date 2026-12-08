import { isDigit } from '../conventions/text.js'
export const EMAIL_MARKER = '[redacted:email]'
export const CARD_MARKER = '[redacted:card]'
export type PiiKind = 'email' | 'card'

const MAX_LOCAL_UNITS = 64
const MAX_LABEL_UNITS = 63
const MIN_FINAL_LABEL_UNITS = 2
const MAX_FINAL_LABEL_UNITS = 24
const MIN_CARD_DIGITS = 13
const MAX_CARD_DIGITS = 19
const DOT = 0x2e
const SPACE = 0x20
const HYPHEN = 0x2d

interface Span {
  readonly start: number
  readonly end: number
}

function isLetter(unit: number): boolean {
  return (unit >= 0x41 && unit <= 0x5a) || (unit >= 0x61 && unit <= 0x7a)
}

function isLabelUnit(unit: number): boolean {
  return isLetter(unit) || isDigit(unit) || unit === HYPHEN
}

function isLocalUnit(unit: number): boolean {
  return isLabelUnit(unit) || unit === DOT || unit === 0x5f || unit === 0x25 || unit === 0x2b
}

function localStart(text: string, at: number, floor: number): number {
  const limit = Math.max(floor, at - MAX_LOCAL_UNITS)
  let start = at
  while (start > limit && isLocalUnit(text.charCodeAt(start - 1))) start -= 1
  return start
}

function leadingLetters(text: string, from: number, to: number): number {
  let count = 0
  while (from + count < to && count < MAX_FINAL_LABEL_UNITS && isLetter(text.charCodeAt(from + count))) {
    count += 1
  }
  return count
}

function domainEnd(text: string, from: number): number {
  let best = -1
  let position = from
  let labels = 0
  for (;;) {
    let end = position
    while (end < text.length && end - position < MAX_LABEL_UNITS && isLabelUnit(text.charCodeAt(end)))
      end += 1
    if (end === position) return best
    if (labels > 0) {
      const letters = leadingLetters(text, position, end)
      if (letters >= MIN_FINAL_LABEL_UNITS) best = position + letters
    }
    if (text.charCodeAt(end) !== DOT) return best
    position = end + 1
    labels += 1
  }
}

function emailSpans(text: string): Span[] {
  const spans: Span[] = []
  let floor = 0
  let at = text.indexOf('@')
  while (at !== -1) {
    const start = localStart(text, at, floor)
    const end = start < at ? domainEnd(text, at + 1) : -1
    if (end !== -1) {
      spans.push({ start, end })
      floor = end
    }
    at = text.indexOf('@', Math.max(at + 1, floor))
  }
  return spans
}

function groupEnd(text: string, start: number): number {
  let end = start
  while (end < text.length && isDigit(text.charCodeAt(end))) end += 1
  return end
}

function nextGroupStart(text: string, end: number): number {
  const separator = text.charCodeAt(end)
  if (separator !== SPACE && separator !== HYPHEN) return -1
  return isDigit(text.charCodeAt(end + 1)) ? end + 1 : -1
}

function luhnDouble(digit: number): number {
  return digit > 4 ? digit * 2 - 9 : digit * 2
}

// Which digits are doubled depends on the parity of the final count, so both sums are carried.
function cardEnd(text: string, start: number): number {
  let best = -1
  let digits = 0
  let oddCountSum = 0
  let evenCountSum = 0
  let position = start
  while (position !== -1) {
    let end = position
    while (end < text.length && isDigit(text.charCodeAt(end))) {
      if (digits === MAX_CARD_DIGITS) return best
      const digit = text.charCodeAt(end) - 0x30
      const leftIndexIsEven = digits % 2 === 0
      oddCountSum += leftIndexIsEven ? digit : luhnDouble(digit)
      evenCountSum += leftIndexIsEven ? luhnDouble(digit) : digit
      digits += 1
      end += 1
    }
    const sum = digits % 2 === 1 ? oddCountSum : evenCountSum
    if (digits >= MIN_CARD_DIGITS && sum % 10 === 0) best = end
    position = nextGroupStart(text, end)
  }
  return best
}

function cardSpans(text: string): Span[] {
  const spans: Span[] = []
  let index = 0
  while (index < text.length) {
    if (!isDigit(text.charCodeAt(index))) {
      index += 1
      continue
    }
    const end = cardEnd(text, index)
    if (end !== -1) spans.push({ start: index, end })
    index = end !== -1 ? end : groupEnd(text, index)
  }
  return spans
}

function replaceSpans(text: string, spans: readonly Span[], marker: string): string {
  if (spans.length === 0) return text
  const parts: string[] = []
  let cursor = 0
  for (const span of spans) {
    parts.push(text.slice(cursor, span.start), marker)
    cursor = span.end
  }
  parts.push(text.slice(cursor))
  return parts.join('')
}

export function redactText(text: string): string {
  const withoutEmails = replaceSpans(text, emailSpans(text), EMAIL_MARKER)
  return replaceSpans(withoutEmails, cardSpans(withoutEmails), CARD_MARKER)
}

export function detectPii(text: string): PiiKind | null {
  if (emailSpans(text).length > 0) return 'email'
  return cardSpans(text).length > 0 ? 'card' : null
}
