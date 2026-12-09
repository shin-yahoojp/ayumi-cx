import type { Config } from '../config/config.js'

export const SESSION_COOKIE = 'ayumi_session'
export const DEVICE_COOKIE = 'ayumi_device'
export const SSO_COOKIE = 'ayumi_sso'
export const DEVICE_COOKIE_MAX_AGE_SECONDS = 7_776_000
const HOST_PREFIX = '__Host-'
const MAX_COOKIE_HEADER_UNITS = 8192
const COOKIE_VALUE_PATTERN = /^[A-Za-z0-9_-]{1,256}$/

export type CookieKind = 'session' | 'device' | 'sso'

const COOKIE_NAMES: Readonly<Record<CookieKind, string>> = Object.freeze({
  session: SESSION_COOKIE,
  device: DEVICE_COOKIE,
  sso: SSO_COOKIE,
})

export function cookieName(config: Config, kind: CookieKind): string {
  const base = COOKIE_NAMES[kind]
  return config.loopback ? base : `${HOST_PREFIX}${base}`
}

// A name that occurs twice is ambiguous (a planted cookie next to the real one), so it reads as absent.
export function readCookie(header: string | null | undefined, name: string): string | null {
  if (header === null || header === undefined || header.length > MAX_COOKIE_HEADER_UNITS) return null
  let found: string | null = null
  let count = 0
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue
    count += 1
    found = part.slice(separator + 1).trim()
  }
  if (count !== 1 || found === null || !COOKIE_VALUE_PATTERN.test(found)) return null
  return found
}

export interface CookieOptions {
  maxAgeSeconds?: number
}

function attributes(config: Config): string {
  return `Path=/; HttpOnly; SameSite=Strict${config.loopback ? '' : '; Secure'}`
}

export function serializeCookie(
  config: Config,
  kind: CookieKind,
  value: string,
  options: CookieOptions = {},
): string {
  if (!COOKIE_VALUE_PATTERN.test(value)) throw new RangeError('the cookie value is not a token')
  const maxAge = options.maxAgeSeconds
  if (maxAge !== undefined && (!Number.isInteger(maxAge) || maxAge < 1)) {
    throw new RangeError('the lifetime of a cookie is a positive number of seconds')
  }
  const lifetime = maxAge === undefined ? '' : `; Max-Age=${maxAge}`
  return `${cookieName(config, kind)}=${value}; ${attributes(config)}${lifetime}`
}

export function expireCookie(config: Config, kind: CookieKind): string {
  return `${cookieName(config, kind)}=; ${attributes(config)}; Max-Age=0`
}
