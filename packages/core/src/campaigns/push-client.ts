import { sha256Hex } from '../crypto/index.js'
import { BASE64URL_PATTERN, MAX_TOKEN_UNITS, MAX_URL_UNITS, PUSH_TOKEN_PATTERN } from '../model/index.js'

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*$/
const REFRESH_AFTER_MS = 30 * 86_400_000
const DIGEST_UNITS = 16
const NEVER_FOLLOWED: ReadonlySet<string> = new Set([
  'javascript',
  'data',
  'vbscript',
  'blob',
  'file',
  'about',
  'intent',
  'content',
  'filesystem',
  'view-source',
  'ws',
  'wss',
  'ftp',
])

export interface PushClientLinkPolicy {
  linkSchemes: readonly string[]
  allowHttpLinks: boolean
}

export interface StoredPushRegistration {
  digest: string
  visitorId: string
  atMs: number
}

export type PushRefresh = 'register' | 'remove' | 'none'

export function pushTokenValid(token: unknown): token is string {
  return typeof token === 'string' && PUSH_TOKEN_PATTERN.test(token)
}

export async function pushTokenDigest(token: string): Promise<string> {
  return (await sha256Hex(token)).slice(0, DIGEST_UNITS)
}

function openTokenShape(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_TOKEN_UNITS) return false
  const parts = value.split('.')
  return parts.length === 2 && parts.every((part) => BASE64URL_PATTERN.test(part))
}

function hasUnsafeCharacter(url: string): boolean {
  for (let index = 0; index < url.length; index += 1) {
    const unit = url.charCodeAt(index)
    if (unit <= 0x20 || unit === 0x5c || (unit >= 0x7f && unit <= 0x9f)) return true
  }
  return false
}

function webLinkFollowed(url: string, colon: number): boolean {
  const rest = url.slice(colon + 1)
  if (!rest.startsWith('//')) return false
  const authority = rest.slice(2).split(/[/?#]/)[0] ?? ''
  return authority.length > 0 && !authority.includes('@')
}

export function mayFollowAppLink(url: unknown, policy: PushClientLinkPolicy): boolean {
  if (typeof url !== 'string' || url.length > MAX_URL_UNITS || hasUnsafeCharacter(url)) return false
  const colon = url.indexOf(':')
  if (colon < 1 || !SCHEME.test(url.slice(0, colon))) return false
  const scheme = url.slice(0, colon).toLowerCase()
  if (NEVER_FOLLOWED.has(scheme)) return false
  if (scheme === 'https') return webLinkFollowed(url, colon)
  if (scheme === 'http') return policy.allowHttpLinks && webLinkFollowed(url, colon)
  if (scheme === 'mailto' || scheme === 'tel') return true
  return policy.linkSchemes.some((listed) => listed.toLowerCase() === scheme)
}

export function pushOpenData(
  data: Readonly<Record<string, unknown>>,
  linkPolicy: PushClientLinkPolicy,
): { record: boolean; link: string | null } {
  const token = Object.hasOwn(data, 'ayumi') ? data.ayumi : undefined
  if (!openTokenShape(token)) return { record: false, link: null }
  const link = Object.hasOwn(data, 'ayumi_link') ? data.ayumi_link : undefined
  return { record: true, link: typeof link === 'string' && mayFollowAppLink(link, linkPolicy) ? link : null }
}

export function pushRefreshDue(
  stored: StoredPushRegistration | null,
  digest: string | null,
  visitorId: string,
  nowMs: number,
): PushRefresh {
  if (digest === null) return stored === null ? 'none' : 'remove'
  if (stored === null || stored.digest !== digest || stored.visitorId !== visitorId) return 'register'
  if (nowMs < stored.atMs || nowMs - stored.atMs >= REFRESH_AFTER_MS) return 'register'
  return 'none'
}
