import { truncateUnits } from '../conventions/index.js'
import {
  MAX_STORED_EVENT_PROPERTY_UNITS,
  MAX_STORED_PROFILE_PROPERTY_UNITS,
  MAX_STORED_SCREEN_NAME_UNITS,
  MAX_STORED_TITLE_UNITS,
  MAX_STORED_URL_UNITS,
  type PageContext,
  type ProfileProperties,
  type Properties,
  type Scalar,
  type StoredPage,
  createSafeMap,
  isForbiddenKey,
} from '../model/index.js'
import {
  type PiiKeyConfig,
  cleanReferrer,
  cleanUrl,
  hashedValue,
  isPiiKey,
  redactPath,
  redactText,
  redactUrl,
} from '../privacy/index.js'
import type { DerivedKeys } from '../crypto/index.js'

export interface PrivacyConfig {
  pii: PiiKeyConfig
  queryAllowlist?: readonly string[] | undefined
  pathPatterns: readonly string[]
}

interface LocatedUrl {
  url: string
  path: string
}

function patternAsPath(pattern: string): string {
  const escaped = pattern.replaceAll('?', '%3F').replaceAll('#', '%23')
  return escaped.startsWith('/') ? escaped : `/${escaped}`
}

function parsesAsHttp(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function fitStoredUrl(base: string, search: string): string | null {
  const full = base + search
  const fitted = full.length <= MAX_STORED_URL_UNITS ? full : base
  return fitted.length <= MAX_STORED_URL_UNITS && parsesAsHttp(fitted) ? fitted : null
}

// A path that matches an operator pattern is replaced inside the URL as well; otherwise the URL would still carry what the pattern hides.
function applyPathPatterns(url: string, patterns: readonly string[]): LocatedUrl | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const path = redactPath(parsed.pathname, patterns)
  if (path.length === 0 || path.length > MAX_STORED_URL_UNITS) return null
  if (path === parsed.pathname) return { url, path }
  const rewritten = fitStoredUrl(parsed.origin + patternAsPath(path), parsed.search)
  return rewritten === null ? null : { url: rewritten, path }
}

function hygienicUrl(cleaned: string | null, patterns: readonly string[]): LocatedUrl | null {
  if (cleaned === null) return null
  const redacted = redactUrl(cleaned)
  return redacted === null ? null : applyPathPatterns(redacted, patterns)
}

export function hygienicText(text: string, maxUnits: number): string {
  return truncateUnits(redactText(text), maxUnits)
}

export function hygienicPage(page: PageContext, privacy: PrivacyConfig): StoredPage | null {
  const located = hygienicUrl(
    cleanUrl(page.url, { queryAllowlist: privacy.queryAllowlist }),
    privacy.pathPatterns,
  )
  if (located === null) return null
  const stored: StoredPage = { url: located.url, path: located.path }
  if (page.title !== undefined) stored.title = hygienicText(page.title, MAX_STORED_TITLE_UNITS)
  if (page.referrer !== undefined) {
    const referrer = hygienicUrl(cleanReferrer(page.referrer), privacy.pathPatterns)
    if (referrer !== null) stored.referrer = referrer.url
  }
  return stored
}

export function hygienicScreenName(name: string): string {
  return hygienicText(name, MAX_STORED_SCREEN_NAME_UNITS)
}

export interface CleanedProperties {
  properties: Properties
  droppedPii: boolean
}

export function cleanEventProperties(
  input: Readonly<Record<string, Scalar>>,
  pii: PiiKeyConfig,
): CleanedProperties {
  const properties = createSafeMap<Scalar>()
  let droppedPii = false
  for (const key of Object.keys(input)) {
    const value = input[key]
    if (value === undefined || isForbiddenKey(key)) continue
    if (isPiiKey(key, pii)) {
      droppedPii = true
      continue
    }
    properties[key] = typeof value === 'string' ? hygienicText(value, MAX_STORED_EVENT_PROPERTY_UNITS) : value
  }
  return { properties, droppedPii }
}

export async function pseudonymizeProfile(
  input: Readonly<Record<string, Scalar>>,
  keys: Pick<DerivedKeys, 'property'>,
  pii: PiiKeyConfig,
): Promise<ProfileProperties> {
  const properties: ProfileProperties = createSafeMap()
  for (const key of Object.keys(input)) {
    const value = input[key]
    if (value === undefined || isForbiddenKey(key)) continue
    if (isPiiKey(key, pii)) properties[key] = await hashedValue(keys, key, value)
    else
      properties[key] =
        typeof value === 'string' ? hygienicText(value, MAX_STORED_PROFILE_PROPERTY_UNITS) : value
  }
  return properties
}
