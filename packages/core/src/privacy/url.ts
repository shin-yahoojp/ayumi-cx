import { isDigit } from '../conventions/text.js'
import { MAX_URL_UNITS } from '../model/limits.js'
import { CARD_MARKER, EMAIL_MARKER, detectPii } from './scanners.js'

export const DEFAULT_QUERY_ALLOWLIST: readonly string[] = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
]
const REDACTED_SEGMENT = '~'
const MIN_HEX_SECRET_UNITS = 32
const MIN_TOKEN_SECRET_UNITS = 24
const UUID_UNITS = 36

export interface CleanUrlOptions {
  readonly queryAllowlist?: readonly string[]
}

function isLower(unit: number): boolean {
  return unit >= 0x61 && unit <= 0x7a
}

function isUpper(unit: number): boolean {
  return unit >= 0x41 && unit <= 0x5a
}

function isHex(unit: number): boolean {
  return isDigit(unit) || (unit >= 0x61 && unit <= 0x66) || (unit >= 0x41 && unit <= 0x46)
}

function isHexSecret(segment: string): boolean {
  if (segment.length < MIN_HEX_SECRET_UNITS) return false
  for (let index = 0; index < segment.length; index += 1) {
    if (!isHex(segment.charCodeAt(index))) return false
  }
  return true
}

function isUuid(segment: string): boolean {
  if (segment.length !== UUID_UNITS) return false
  for (let index = 0; index < UUID_UNITS; index += 1) {
    const unit = segment.charCodeAt(index)
    const hyphenExpected = index === 8 || index === 13 || index === 18 || index === 23
    if (hyphenExpected ? unit !== 0x2d : !isHex(unit)) return false
  }
  return true
}

function isMixedToken(segment: string): boolean {
  if (segment.length < MIN_TOKEN_SECRET_UNITS) return false
  let lower = false
  let upper = false
  let digit = false
  for (let index = 0; index < segment.length; index += 1) {
    const unit = segment.charCodeAt(index)
    if (isLower(unit)) lower = true
    else if (isUpper(unit)) upper = true
    else if (isDigit(unit)) digit = true
    else if (unit !== 0x5f && unit !== 0x2d) return false
  }
  return lower && upper && digit
}

function looksSecret(segment: string): boolean {
  return isHexSecret(segment) || isUuid(segment) || isMixedToken(segment)
}

export function cleanPath(pathname: string): string {
  return pathname
    .split('/')
    .map((segment) => (looksSecret(segment) ? REDACTED_SEGMENT : segment))
    .join('/')
}

function decodeComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

function parseHttpUrl(input: unknown): URL | null {
  if (typeof input !== 'string') return null
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return null
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
}

function keptPairs(search: string, allowlist: readonly string[]): string[] {
  if (search.length < 2) return []
  return search
    .slice(1)
    .split('&')
    .filter((pair) => {
      const cut = pair.indexOf('=')
      const name = decodeComponent(cut === -1 ? pair : pair.slice(0, cut))
      return name !== null && allowlist.includes(name)
    })
}

export function cleanUrl(input: string, options: CleanUrlOptions = {}): string | null {
  const url = parseHttpUrl(input)
  if (url === null) return null
  const kept = keptPairs(url.search, options.queryAllowlist ?? DEFAULT_QUERY_ALLOWLIST)
  const base = url.origin + cleanPath(url.pathname)
  const full = kept.length > 0 ? `${base}?${kept.join('&')}` : base
  if (full.length <= MAX_URL_UNITS) return full
  return base.length <= MAX_URL_UNITS ? base : null
}

export function cleanReferrer(input: string): string | null {
  const url = parseHttpUrl(input)
  if (url === null) return null
  const result = url.origin + cleanPath(url.pathname)
  return result.length <= MAX_URL_UNITS ? result : null
}

function markerFor(decoded: string): string | null {
  const kind = detectPii(decoded)
  if (kind === null) return null
  return kind === 'email' ? EMAIL_MARKER : CARD_MARKER
}

function redactSegment(segment: string): string {
  return markerFor(decodeComponent(segment) ?? segment) ?? segment
}

function redactPair(pair: string): string {
  const cut = pair.indexOf('=')
  if (cut === -1) return pair
  const raw = pair.slice(cut + 1)
  const literal = decodeComponent(raw) ?? raw
  const marker = markerFor(literal) ?? markerFor(literal.replaceAll('+', ' '))
  return marker === null ? pair : `${pair.slice(0, cut + 1)}${marker}`
}

export function redactUrl(url: string): string | null {
  const parsed = parseHttpUrl(url)
  if (parsed === null) return null
  const base = parsed.origin + parsed.pathname.split('/').map(redactSegment).join('/')
  const pairs = parsed.search.length > 1 ? parsed.search.slice(1).split('&').map(redactPair) : []
  const full = pairs.length > 0 ? `${base}?${pairs.join('&')}` : base
  if (full.length <= MAX_URL_UNITS) return full
  return base.length <= MAX_URL_UNITS ? base : null
}
