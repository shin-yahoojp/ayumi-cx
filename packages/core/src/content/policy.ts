import { canonicalJson } from '../conventions/canonical-json.js'
import { sha256Hex } from '../crypto/primitives.js'
import { LINK_SCHEME_PATTERN } from '../model/limits.js'
import type { ContentPolicy } from '../model/primitives.js'

export const SANITIZER_POLICY_VERSION = 1

const EXCLUDED_LINK_SCHEMES: ReadonlySet<string> = new Set([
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
  'http',
  'https',
  'ws',
  'wss',
  'ftp',
  'mailto',
  'tel',
])

const ORIGIN_PATTERN = /^https:\/\/[a-z0-9.-]{1,253}(:[0-9]{1,5})?$/
const LOOPBACK_ORIGIN_PATTERN = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?$/

export interface ResolvedPolicy {
  readonly assetOrigins: ReadonlySet<string>
  readonly assetOriginList: readonly string[]
  readonly linkSchemes: ReadonlySet<string>
  readonly allowHttpLinks: boolean
}

function normalizeOrigin(entry: unknown): string | null {
  if (typeof entry !== 'string' || entry.length > 255) return null
  let url: URL
  try {
    url = new URL(entry)
  } catch {
    return null
  }
  if (url.origin !== entry) return null
  if (url.protocol === 'http:') return LOOPBACK_ORIGIN_PATTERN.test(entry) ? entry : null
  if (url.protocol !== 'https:') return null
  return ORIGIN_PATTERN.test(entry) ? entry : null
}

function normalizeScheme(entry: unknown): string | null {
  if (typeof entry !== 'string') return null
  const scheme = entry.toLowerCase()
  if (!LINK_SCHEME_PATTERN.test(scheme) || EXCLUDED_LINK_SCHEMES.has(scheme)) return null
  return scheme
}

function sortedUnique(values: readonly (string | null)[]): string[] {
  const unique = new Set<string>()
  for (const value of values) {
    if (value !== null) unique.add(value)
  }
  return [...unique].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? (value as readonly unknown[]) : []
}

export function resolvePolicy(policy: ContentPolicy): ResolvedPolicy {
  const origins = sortedUnique(listOf(policy.assetOrigins).slice(0, 50).map(normalizeOrigin))
  const schemes = sortedUnique(listOf(policy.linkSchemes).slice(0, 20).map(normalizeScheme))
  const allowHttpLinks: unknown = policy.allowHttpLinks
  return {
    assetOrigins: new Set(origins),
    assetOriginList: origins,
    linkSchemes: new Set(schemes),
    allowHttpLinks: allowHttpLinks === true,
  }
}

export async function contentPolicyHash(policy: ContentPolicy): Promise<string> {
  const resolved = resolvePolicy(policy)
  return sha256Hex(
    canonicalJson({
      allowHttpLinks: resolved.allowHttpLinks,
      assetOrigins: resolved.assetOriginList,
      linkSchemes: [...resolved.linkSchemes],
    }),
  )
}
