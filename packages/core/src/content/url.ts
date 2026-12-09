import { MAX_URL_UNITS } from '../model/limits.js'
import type { ResolvedPolicy } from './policy.js'

const BASE = 'https://ayumi.invalid/'
const BASE_ORIGIN = 'https://ayumi.invalid'
const MAX_DATA_IMAGE_BYTES = 32_768

const DATA_IMAGE_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/svg+xml',
]

export type LinkCheck = { ok: true; href: string; relative: boolean } | { ok: false }
export type ImageCheck = { ok: true; src: string } | { ok: false }

const REJECTED: { ok: false } = { ok: false }

function hasForbiddenCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i)
    if (c <= 0x1f || c === 0x5c || (c >= 0x7f && c <= 0x9f)) return true
  }
  return false
}

function trimSpaces(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && value.charCodeAt(start) === 0x20) start += 1
  while (end > start && value.charCodeAt(end - 1) === 0x20) end -= 1
  return value.slice(start, end)
}

function isSchemeStart(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
}

function isSchemeChar(c: number): boolean {
  return isSchemeStart(c) || (c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46
}

export function literalScheme(value: string): string | null {
  if (value.length === 0 || !isSchemeStart(value.charCodeAt(0))) return null
  for (let i = 1; i < value.length; i += 1) {
    const c = value.charCodeAt(i)
    if (c === 58) return value.slice(0, i).toLowerCase()
    if (!isSchemeChar(c)) return null
  }
  return null
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value, BASE)
  } catch {
    return null
  }
}

function isDeliverable(href: string): boolean {
  if (href.length === 0 || href.length > MAX_URL_UNITS) return false
  for (let i = 0; i < href.length; i += 1) {
    const c = href.charCodeAt(i)
    if (c <= 0x20 || c === 0x5c || (c >= 0x7f && c <= 0x9f)) return false
  }
  return true
}

function checkRelativeLink(value: string): LinkCheck {
  const first = value.charAt(0)
  const url = parseUrl(value)
  if (url === null || url.origin !== BASE_ORIGIN || url.username !== '' || url.password !== '')
    return REJECTED
  let href = url.hash
  if (first === '?') href = url.search + url.hash
  if (first === '/') href = url.pathname + url.search + url.hash
  if (href === '') href = first
  if (href.charAt(0) !== first || href.startsWith('//') || !isDeliverable(href)) return REJECTED
  return { ok: true, href, relative: true }
}

function checkWebLink(value: string, scheme: string, url: URL): LinkCheck {
  if (value.slice(scheme.length + 1, scheme.length + 3) !== '//') return REJECTED
  if (url.username !== '' || url.password !== '' || url.hostname === '') return REJECTED
  return isDeliverable(url.href) ? { ok: true, href: url.href, relative: false } : REJECTED
}

export function checkLink(raw: string, policy: ResolvedPolicy): LinkCheck {
  if (raw.length > MAX_URL_UNITS * 4 || hasForbiddenCharacter(raw)) return REJECTED
  const value = trimSpaces(raw)
  if (value.length === 0) return REJECTED
  const first = value.charAt(0)
  if (first === '/' || first === '?' || first === '#') {
    return value.startsWith('//') ? REJECTED : checkRelativeLink(value)
  }
  const scheme = literalScheme(value)
  if (scheme === null) return REJECTED
  const url = parseUrl(value)
  if (url === null || url.protocol !== `${scheme}:`) return REJECTED
  if (scheme === 'https' || (scheme === 'http' && policy.allowHttpLinks))
    return checkWebLink(value, scheme, url)
  if (scheme !== 'mailto' && scheme !== 'tel' && !policy.linkSchemes.has(scheme)) return REJECTED
  if (url.username !== '' || url.password !== '') return REJECTED
  return isDeliverable(url.href) ? { ok: true, href: url.href, relative: false } : REJECTED
}

function base64Value(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47
}

function decodedBase64Length(body: string): number | null {
  if (body.length === 0 || body.length % 4 !== 0) return null
  let padding = 0
  if (body.endsWith('==')) padding = 2
  else if (body.endsWith('=')) padding = 1
  const dataLength = body.length - padding
  for (let i = 0; i < dataLength; i += 1) {
    if (!base64Value(body.charCodeAt(i))) return null
  }
  return (body.length / 4) * 3 - padding
}

function checkDataImage(value: string): ImageCheck {
  const comma = value.indexOf(',')
  if (comma === -1) return REJECTED
  const header = value.slice(5, comma).toLowerCase()
  const marker = ';base64'
  if (!header.endsWith(marker)) return REJECTED
  const mediaType = header.slice(0, header.length - marker.length)
  if (!DATA_IMAGE_TYPES.includes(mediaType)) return REJECTED
  const body = value.slice(comma + 1)
  const size = decodedBase64Length(body)
  if (size === null || size > MAX_DATA_IMAGE_BYTES) return REJECTED
  return { ok: true, src: `data:${mediaType};base64,${body}` }
}

function isCssSafe(src: string): boolean {
  for (let i = 0; i < src.length; i += 1) {
    const c = src.charCodeAt(i)
    if (c <= 0x20 || c === 0x22 || c === 0x27 || c === 0x3c || c === 0x3e || c === 0x5c) return false
    if (c >= 0x7f && c <= 0x9f) return false
  }
  return true
}

function isNetworkImageScheme(scheme: string | null, value: string): boolean {
  if (scheme === 'https') return value.slice(6, 8) === '//'
  return scheme === 'http' && value.slice(5, 7) === '//'
}

export function checkImage(raw: string, policy: ResolvedPolicy): ImageCheck {
  if (raw.length > 65_536 || hasForbiddenCharacter(raw)) return REJECTED
  const value = trimSpaces(raw)
  const scheme = literalScheme(value)
  if (scheme === 'data') return checkDataImage(value)
  if (!isNetworkImageScheme(scheme, value)) return REJECTED
  const url = parseUrl(value)
  if (url === null || url.protocol !== `${scheme}:` || url.username !== '' || url.password !== '')
    return REJECTED
  if (!policy.assetOrigins.has(url.origin)) return REJECTED
  if (url.href.length > MAX_URL_UNITS || !isCssSafe(url.href)) return REJECTED
  return { ok: true, src: url.href }
}

export function isRelativeReference(raw: string): boolean {
  return literalScheme(trimSpaces(raw)) === null
}
