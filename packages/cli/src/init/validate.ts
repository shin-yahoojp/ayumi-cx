import {
  ENVIRONMENT_PATTERN,
  MAX_ADDRESS_RANGES,
  isAddressRange,
  LINK_SCHEME_PATTERN,
  emailSchema,
  ianaTimezoneSchema,
  propertyKeySchema,
  validatePassword,
} from '@ayumi-cx/core'
import type { Client, Cloud, EnvKind } from '@ayumi-cx/core'
import { CLIENT_ORDER, CLOUDS, ENV_KINDS } from './model.js'
import type { ApprovalSetting, IdentityVerification, MfaMode, OnOff } from './model.js'

export type Checked<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string }

const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]']
const MAX_ORIGIN_UNITS = 255
const MAX_HOST_UNITS = 253
const MAX_ORIGINS = 50
const MAX_LINK_SCHEMES = 20
const MAX_KEYS = 200
const MAX_QUERY_NAMES = 100
const MAX_PATH_PATTERNS = 100
const MAX_LIST_UNITS = 16_384
const PROJECT_PATTERN = /^[a-z][a-z0-9]{1,9}$/
const GCP_PROJECT_PATTERN = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/
const SUBSCRIPTION_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const CERTIFICATE_ARN_PATTERN =
  /^arn:aws:acm:us-east-1:[0-9]{12}:certificate\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const WAF_POLICY_PATTERNS: Readonly<Record<Exclude<Cloud, 'local'>, RegExp>> = {
  aws: /^arn:aws:wafv2:us-east-1:[0-9]{12}:global\/webacl\/[A-Za-z0-9_-]{1,128}\/[0-9a-f-]{36}$/,
  gcp: /^projects\/[a-z][-a-z0-9]{4,28}[a-z0-9]\/global\/securityPolicies\/[a-z](?:[-a-z0-9]{0,61}[a-z0-9])?$/,
  azure:
    /^\/subscriptions\/[0-9a-fA-F-]{36}\/resourceGroups\/[-A-Za-z0-9._()]{1,90}\/providers\/Microsoft\.Network\/frontDoorWebApplicationFirewallPolicies\/[A-Za-z][A-Za-z0-9]{0,127}$/,
}
const TIMEZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]{0,31}(?:\/[A-Za-z0-9_+-]{1,32}){0,2}$/
const QUERY_NAME_PATTERN = /^[\x21-\x26\x28-\x2b\x2d-\x7e]{1,64}$/
const PATH_PATTERN_PATTERN = /^[\x21-\x26\x28-\x2b\x2d-\x7e]{1,200}$/
const TOP_LEVEL_LABEL = /^[a-z]{2,63}$/
const REGION_PATTERNS: Readonly<Record<Exclude<Cloud, 'local'>, RegExp>> = {
  aws: /^[a-z]{2}-[a-z]{1,20}(?:-[a-z]{1,20}){0,3}-[0-9]$/,
  gcp: /^[a-z]{1,20}-[a-z]{1,20}[0-9]{1,2}$/,
  azure: /^[a-z][a-z0-9]{2,29}$/,
}
const EXCLUDED_LINK_SCHEMES: readonly string[] = [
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
]

function ok<T>(value: T): Checked<T> {
  return { ok: true, value }
}

function fail<T>(problem: string): Checked<T> {
  return { ok: false, problem }
}

function oneOf<T extends string>(allowed: readonly T[], text: string): Checked<T> {
  const found = allowed.find((entry) => entry === text)
  return found === undefined ? fail('not_allowed') : ok(found)
}

export const checkCloud = (text: string): Checked<Cloud> => oneOf(CLOUDS, text)
export const checkKind = (text: string): Checked<EnvKind> => oneOf(ENV_KINDS, text)
export const checkMfa = (text: string): Checked<MfaMode> => oneOf<MfaMode>(['required', 'optional'], text)
export const checkApproval = (text: string): Checked<ApprovalSetting> =>
  oneOf<ApprovalSetting>(['required', 'off'], text)
export const checkIdentityVerification = (text: string): Checked<IdentityVerification> =>
  oneOf<IdentityVerification>(['required', 'unverified'], text)
export const checkOnOff = (text: string): Checked<OnOff> => oneOf<OnOff>(['on', 'off'], text)

export function checkEnv(text: string): Checked<string> {
  if (!ENVIRONMENT_PATTERN.test(text) || text.includes('--')) return fail('environment_name')
  return ok(text)
}

export function checkProject(text: string): Checked<string> {
  return PROJECT_PATTERN.test(text) ? ok(text) : fail('project_name')
}

export function checkRegion(cloud: Cloud, text: string): Checked<string> {
  if (cloud === 'local') return fail('not_applicable')
  return REGION_PATTERNS[cloud].test(text) ? ok(text) : fail('region')
}

function splitList(text: string): string[] | null {
  if (text.length > MAX_LIST_UNITS) return null
  const trimmed = text.trim()
  if (trimmed === '') return []
  return trimmed.split(',').map((entry) => entry.trim())
}

function unique<T>(entries: readonly T[]): T[] {
  return [...new Set(entries)]
}

export function checkClients(text: string): Checked<Client[]> {
  const entries = splitList(text)
  if (entries === null || entries.length === 0) return fail('clients_empty')
  const chosen = new Set<Client>()
  for (const entry of entries) {
    const client = CLIENT_ORDER.find((candidate) => candidate === entry)
    if (client === undefined) return fail('clients_unknown')
    chosen.add(client)
  }
  return ok(CLIENT_ORDER.filter((client) => chosen.has(client)))
}

function isHostLabel(label: string): boolean {
  if (label.length < 1 || label.length > 63 || label.startsWith('-') || label.endsWith('-')) return false
  for (let index = 0; index < label.length; index += 1) {
    const unit = label.charCodeAt(index)
    const allowed = (unit >= 0x61 && unit <= 0x7a) || (unit >= 0x30 && unit <= 0x39) || unit === 0x2d
    if (!allowed) return false
  }
  return true
}

export function isPlainHostName(host: string): boolean {
  return host.length <= MAX_HOST_UNITS && host.split('.').every(isHostLabel)
}

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.includes(host)
}

export function localRelaxed(cloud: Cloud, publicUrl: string | null): boolean {
  if (cloud !== 'local') return false
  return publicUrl === null || (URL.canParse(publicUrl) && isLoopbackHost(new URL(publicUrl).hostname))
}

function parseOrigin(text: string): URL | null {
  if (text.length > MAX_ORIGIN_UNITS || text.includes('*') || !URL.canParse(text)) return null
  const url = new URL(text)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.origin !== text) return null
  if (!isLoopbackHost(url.hostname) && !isPlainHostName(url.hostname)) return null
  return url
}

export function checkOrigin(text: string, allowHttp: boolean): Checked<string> {
  const url = parseOrigin(text)
  if (url === null) return fail('origin')
  if (url.protocol === 'http:' && !allowHttp) return fail('origin_https')
  return ok(url.origin)
}

export function checkOriginList(text: string, allowHttp: boolean): Checked<string[]> {
  const entries = splitList(text)
  if (entries === null) return fail('list_too_long')
  return checkOrigins(entries, allowHttp)
}

export function checkOrigins(entries: readonly string[], allowHttp: boolean): Checked<string[]> {
  if (entries.length > MAX_ORIGINS) return fail('list_too_long')
  for (const entry of entries) {
    const checked = checkOrigin(entry, allowHttp)
    if (!checked.ok) return checked
  }
  return ok(unique(entries))
}

export function checkAddressRanges(entries: readonly string[]): Checked<string[]> {
  if (entries.length > MAX_ADDRESS_RANGES) return fail('list_too_long')
  return entries.every(isAddressRange) ? ok(unique(entries)) : fail('address_range')
}

export function checkAddressRangeList(text: string): Checked<string[]> {
  const entries = splitList(text)
  return entries === null ? fail('list_too_long') : checkAddressRanges(entries)
}

export function checkLinkScheme(text: string): Checked<string> {
  if (!LINK_SCHEME_PATTERN.test(text) || EXCLUDED_LINK_SCHEMES.includes(text)) return fail('link_scheme')
  return ok(text)
}

export function checkLinkSchemes(entries: readonly string[]): Checked<string[]> {
  if (entries.length > MAX_LINK_SCHEMES) return fail('list_too_long')
  for (const entry of entries) {
    const checked = checkLinkScheme(entry)
    if (!checked.ok) return checked
  }
  return ok(unique(entries))
}

export function checkLinkSchemeList(text: string): Checked<string[]> {
  const entries = splitList(text)
  return entries === null ? fail('list_too_long') : checkLinkSchemes(entries)
}

export function checkTimezone(text: string): Checked<string> {
  if (!TIMEZONE_PATTERN.test(text) || !ianaTimezoneSchema.safeParse(text).success) return fail('timezone')
  return ok(text)
}

const FORBIDDEN_EMAIL_UNITS = /[\s,'"\\`$]/

export function checkEmail(text: string): Checked<string> {
  const parsed = emailSchema.safeParse(text)
  if (!parsed.success) return fail('email')
  const email = parsed.data
  const at = email.indexOf('@')
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  const shaped =
    at > 0 &&
    local.length <= 64 &&
    domain.length <= 189 &&
    !domain.includes('@') &&
    domain.includes('.') &&
    !domain.startsWith('.') &&
    !domain.endsWith('.') &&
    !FORBIDDEN_EMAIL_UNITS.test(email)
  return shaped ? ok(email) : fail('email')
}

export function checkGcpProject(text: string): Checked<string> {
  return GCP_PROJECT_PATTERN.test(text) ? ok(text) : fail('gcp_project')
}

export function checkSubscription(text: string): Checked<string> {
  const lower = text.toLowerCase()
  return SUBSCRIPTION_PATTERN.test(lower) ? ok(lower) : fail('azure_subscription')
}

export function checkDomain(text: string): Checked<string> {
  const lower = text.toLowerCase()
  const labels = lower.split('.')
  const last = labels[labels.length - 1] ?? ''
  const valid = labels.length >= 2 && isPlainHostName(lower) && TOP_LEVEL_LABEL.test(last)
  return valid ? ok(lower) : fail('domain')
}

export function checkCertificateArn(text: string): Checked<string> {
  return CERTIFICATE_ARN_PATTERN.test(text) ? ok(text) : fail('certificate_arn')
}

export function checkWafPolicyId(text: string, cloud: Cloud): Checked<string> {
  if (cloud === 'local') return fail('waf_policy_id_aws')
  return WAF_POLICY_PATTERNS[cloud].test(text) ? ok(text) : fail(`waf_policy_id_${cloud}`)
}

export function checkPublicUrl(text: string, cloud: Cloud): Checked<string> {
  const url = parseOrigin(text)
  if (url === null) return fail('public_url')
  const relaxed = cloud === 'local' && isLoopbackHost(url.hostname)
  if (url.protocol !== 'https:' && !relaxed) return fail('public_url_https')
  return ok(url.origin)
}

const MAX_ISSUER_UNITS = 255
const MAX_ALLOWED_DOMAINS = 50
const OIDC_CLIENT_ID_PATTERN = /^[\x21-\x7e]{1,255}$/
const OIDC_CLIENT_SECRET_PATTERN = /^[\x21-\x26\x28-\x5b\x5d-\x7e]{1,512}$/

// SEC-27: the issuer is used exactly as written, so it must survive the URL parser unchanged.
export function checkOidcIssuer(text: string, cloud: Cloud): Checked<string> {
  if (text.length > MAX_ISSUER_UNITS || text.includes('?') || text.includes('#')) return fail('oidc_issuer')
  if (!URL.canParse(text)) return fail('oidc_issuer')
  const url = new URL(text)
  if (url.username !== '' || url.password !== '') return fail('oidc_issuer')
  if (url.href !== text && url.href !== `${text}/`) return fail('oidc_issuer')
  if (url.protocol === 'https:') return ok(text)
  const relaxed = cloud === 'local' && url.protocol === 'http:' && isLoopbackHost(url.hostname)
  return relaxed ? ok(text) : fail('oidc_issuer_https')
}

export function checkOidcClientId(text: string): Checked<string> {
  return OIDC_CLIENT_ID_PATTERN.test(text) ? ok(text) : fail('oidc_client_id')
}

export function checkOidcClientSecret(text: string): Checked<string> {
  return OIDC_CLIENT_SECRET_PATTERN.test(text) ? ok(text) : fail('oidc_client_secret')
}

const MAX_PUSH_UNITS = 255
const WIF_AUDIENCE_PATTERN =
  /^\/\/iam\.googleapis\.com\/projects\/[0-9]{1,20}\/locations\/global\/workloadIdentityPools\/[a-z0-9-]{4,32}\/providers\/[a-z0-9-]{4,32}$/
const WIF_SERVICE_ACCOUNT_PATTERN =
  /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/
const TOKEN_AUDIENCE_PATTERN = /^api:\/\/[A-Za-z0-9][A-Za-z0-9._~/-]*$/

export function checkFcmProject(text: string): Checked<string> {
  return GCP_PROJECT_PATTERN.test(text) ? ok(text) : fail('fcm_project')
}

export function checkWifAudience(text: string): Checked<string> {
  return text.length <= MAX_PUSH_UNITS && WIF_AUDIENCE_PATTERN.test(text) ? ok(text) : fail('wif_audience')
}

export function checkWifServiceAccount(text: string): Checked<string> {
  return WIF_SERVICE_ACCOUNT_PATTERN.test(text) ? ok(text) : fail('wif_service_account')
}

export function checkTokenAudience(text: string): Checked<string> {
  return text.length <= MAX_PUSH_UNITS && TOKEN_AUDIENCE_PATTERN.test(text)
    ? ok(text)
    : fail('azure_token_audience')
}

export function checkDomainList(text: string): Checked<string[]> {
  const entries = splitList(text)
  if (entries === null || entries.length > MAX_ALLOWED_DOMAINS) return fail('list_too_long')
  for (const entry of entries) {
    if (!isPlainHostName(entry) || !entry.includes('.')) return fail('domain')
  }
  return ok(unique(entries))
}

export function checkPassword(password: string, email: string): Checked<string> {
  const result = validatePassword(password, email)
  return result.valid ? ok(password) : fail(`password_${result.reason}`)
}

export function checkPropertyKeys(entries: readonly string[]): Checked<string[]> {
  if (entries.length > MAX_KEYS) return fail('list_too_long')
  const valid = entries.every((entry) => propertyKeySchema.safeParse(entry).success)
  return valid ? ok(unique(entries)) : fail('property_key')
}

export function checkQueryNames(entries: readonly string[]): Checked<string[]> {
  if (entries.length > MAX_QUERY_NAMES) return fail('list_too_long')
  const valid = entries.every((entry) => QUERY_NAME_PATTERN.test(entry))
  return valid ? ok(unique(entries)) : fail('query_name')
}

export function checkPathPatterns(entries: readonly string[]): Checked<string[]> {
  if (entries.length > MAX_PATH_PATTERNS) return fail('list_too_long')
  const valid = entries.every((entry) => PATH_PATTERN_PATTERN.test(entry))
  return valid ? ok(unique(entries)) : fail('path_pattern')
}

export function checkInteger(value: unknown, min: number, max: number): Checked<number> {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return fail('integer_range')
  }
  return ok(value)
}
