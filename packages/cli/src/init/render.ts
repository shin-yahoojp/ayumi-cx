import { INTEGRITY_PATTERN, installationSnippet, isPlainRecord } from '@ayumi-cx/core'
import type { Client, Platform } from '@ayumi-cx/core'
import type { ClientAsset } from '../io/types.js'
import { PLATFORM_ORDER, environmentDirectory } from './model.js'
import type { Answers, ClientKeys, LocalSecrets, SecretVersions, Tuning } from './model.js'

export type HclValue =
  | string
  | number
  | boolean
  | readonly string[]
  | Readonly<Record<string, string>>
  | Readonly<Record<string, number>>

function hclString(text: string): string {
  let result = '"'
  for (const character of text) {
    const unit = character.codePointAt(0) ?? 0
    if (unit < 0x20 || unit === 0x7f) throw new TypeError('a Terraform value contains a control character')
    if (character === '"' || character === '\\') result += `\\${character}`
    else result += character
  }
  return `${result.replaceAll('${', () => '$${').replaceAll('%{', () => '%%{')}"`
}

function hclValue(value: HclValue): string {
  if (typeof value === 'string') return hclString(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return `[${(value as readonly string[]).map(hclString).join(', ')}]`
  return ''
}

function hclMapValue(value: string | number | undefined): string {
  return typeof value === 'number' ? String(value) : hclString(value ?? '')
}

function hclMap(name: string, map: Readonly<Record<string, string | number>>, width: number): string[] {
  const keys = Object.keys(map)
  const keyWidth = Math.max(0, ...keys.map((key) => key.length))
  const lines = keys.map((key) => `  ${key.padEnd(keyWidth)} = ${hclMapValue(map[key])}`)
  return [`${name.padEnd(width)} = {`, ...lines, '}']
}

export function renderHcl(entries: readonly (readonly [string, HclValue])[]): string {
  const width = Math.max(0, ...entries.map(([name]) => name.length))
  const lines: string[] = []
  for (const [name, value] of entries) {
    if (typeof value === 'object' && !Array.isArray(value)) {
      lines.push(...hclMap(name, value as Readonly<Record<string, string | number>>, width))
      continue
    }
    lines.push(`${name.padEnd(width)} = ${hclValue(value)}`)
  }
  return `${lines.join('\n')}\n`
}

export function orderedClientKeys(keys: ClientKeys): Record<string, string> {
  const ordered: Record<string, string> = {}
  for (const platform of PLATFORM_ORDER) {
    const key = keys[platform]
    if (key !== undefined) ordered[platform] = key
  }
  return ordered
}

function pushTfvarsEntries(answers: Answers, tuning: Tuning): (readonly [string, HclValue])[] {
  if (answers.pushFcmProject === null) return []
  const federated: (readonly [string, HclValue])[] =
    answers.cloud === 'aws' || answers.cloud === 'azure'
      ? [
          ['push_wif_audience', answers.pushWifAudience ?? ''],
          ['push_wif_service_account', answers.pushWifServiceAccount ?? ''],
        ]
      : []
  const azure: (readonly [string, HclValue])[] =
    answers.cloud === 'azure' ? [['push_azure_token_audience', answers.pushAzureTokenAudience ?? '']] : []
  return [
    ['push_fcm_project_id', answers.pushFcmProject],
    ...federated,
    ...azure,
    ['push_max_devices', tuning.pushMaxDevices],
    ['push_daily_limit', tuning.pushDailyLimit],
    ['push_tick_minutes', tuning.pushTickMinutes],
    ['push_concurrency', tuning.pushConcurrency],
  ]
}

export function tfvarsEntries(
  answers: Answers,
  tuning: Tuning,
  clientKeys: ClientKeys,
  secretVersions: SecretVersions,
): (readonly [string, HclValue])[] {
  const common: (readonly [string, HclValue])[] = [
    ['env', answers.env],
    ['env_kind', answers.kind],
    ['project', answers.project],
    ['region', answers.region ?? ''],
    ['admin_email', answers.adminEmail],
    ['recovery_owner_email', answers.recoveryOwnerEmail ?? ''],
    ['timezone', answers.timezone],
    ['custom_domain', answers.domain ?? ''],
    ['waf_policy_id', answers.wafPolicyId ?? ''],
    ['mfa', answers.mfa],
    ['publish_approval', answers.approval],
    ['identity_verification', answers.identityVerification],
    ['live_feed', tuning.liveFeed],
    ['allowed_origins', answers.allowedOrigins],
    ['admin_allowed_addresses', answers.adminAllowedAddresses],
    ['asset_origins', answers.assetOrigins],
    ['link_schemes', answers.linkSchemes],
    ['pii_keys', tuning.piiKeys],
    ['pii_plain_keys', tuning.piiPlainKeys],
    ['url_query_allowlist', tuning.urlQueryAllowlist],
    ['url_path_redact', tuning.urlPathRedact],
    ['event_retention_days', tuning.eventRetentionDays],
    ['profile_retention_days', tuning.profileRetentionDays],
    ['counter_shards', tuning.counterShards],
    ['uploaded_image_total_mb', tuning.uploadedImageTotalMb],
    ['oidc_issuer', answers.oidcIssuer ?? ''],
    ['oidc_client_id', answers.oidcClientId ?? ''],
    ['oidc_allowed_domains', answers.oidcAllowedDomains],
    ['password_sign_in', answers.passwordSignIn],
  ]
  const specific: (readonly [string, HclValue])[] =
    answers.cloud === 'aws'
      ? [['acm_certificate_arn', answers.certificateArn ?? '']]
      : answers.cloud === 'gcp'
        ? [
            ['gcp_project_id', answers.gcpProject ?? ''],
            ['enable_edge', answers.edge === 'on'],
          ]
        : [
            ['subscription_id', answers.azureSubscription ?? ''],
            ['enable_edge', answers.edge === 'on'],
          ]
  return [
    ...common,
    ...specific,
    ...pushTfvarsEntries(answers, tuning),
    ['client_keys', orderedClientKeys(clientKeys)],
    ['secret_versions', secretVersions],
  ]
}

export function renderTfvars(
  answers: Answers,
  tuning: Tuning,
  clientKeys: ClientKeys,
  secretVersions: SecretVersions,
): string {
  return renderHcl(tfvarsEntries(answers, tuning, clientKeys, secretVersions))
}

export const CLIENT_KEY_VARIABLES: Readonly<Record<Platform, string>> = {
  web: 'AYUMI_CLIENT_KEY_WEB',
  ios: 'AYUMI_CLIENT_KEY_IOS',
  android: 'AYUMI_CLIENT_KEY_ANDROID',
}

function listValue(entries: readonly string[]): string {
  return entries.join(',')
}

function portOf(publicUrl: string): string {
  const url = new URL(publicUrl)
  if (url.port !== '') return url.port
  return url.protocol === 'https:' ? '443' : '80'
}

export interface EnvSecrets {
  readonly adminPasswordHash: string
  readonly recoveryPasswordHash: string | null
  readonly oidcClientSecret: string | null
  readonly local: LocalSecrets | null
}

function localPushEntries(answers: Answers, tuning: Tuning): (readonly [string, string])[] {
  if (answers.pushFcmProject === null) return []
  return [
    ['AYUMI_PUSH_FCM_PROJECT_ID', answers.pushFcmProject],
    ['AYUMI_PUSH_CREDENTIALS', 'gcp'],
    ['AYUMI_PUSH_MAX_DEVICES', String(tuning.pushMaxDevices)],
    ['AYUMI_PUSH_DAILY_LIMIT', String(tuning.pushDailyLimit)],
    ['AYUMI_PUSH_TICK_MINUTES', String(tuning.pushTickMinutes)],
    ['AYUMI_PUSH_CONCURRENCY', String(tuning.pushConcurrency)],
  ]
}

export function localEnvEntries(
  answers: Answers,
  tuning: Tuning,
  clientKeys: ClientKeys,
  secrets: EnvSecrets,
  publicUrl: string,
): (readonly [string, string])[] {
  if (secrets.local === null) throw new TypeError('a local environment needs its secrets')
  const keys = PLATFORM_ORDER.flatMap((platform) => {
    const key = clientKeys[platform]
    return key === undefined ? [] : [[CLIENT_KEY_VARIABLES[platform], key] as const]
  })
  const recovery =
    answers.recoveryOwnerEmail !== null && secrets.recoveryPasswordHash !== null
      ? ([
          ['AYUMI_RECOVERY_OWNER_EMAIL', answers.recoveryOwnerEmail],
          ['AYUMI_RECOVERY_PASSWORD_HASH', secrets.recoveryPasswordHash],
        ] as const)
      : []
  const singleSignOn =
    answers.oidcIssuer !== null && answers.oidcClientId !== null && secrets.oidcClientSecret !== null
      ? ([
          ['AYUMI_OIDC_ISSUER', answers.oidcIssuer],
          ['AYUMI_OIDC_CLIENT_ID', answers.oidcClientId],
          ['AYUMI_OIDC_CLIENT_SECRET', secrets.oidcClientSecret],
          ['AYUMI_OIDC_ALLOWED_DOMAINS', listValue(answers.oidcAllowedDomains)],
        ] as const)
      : []
  return [
    ['AYUMI_ENV', answers.env],
    ['AYUMI_ENV_KIND', answers.kind],
    ['AYUMI_CLOUD', 'local'],
    ['AYUMI_PUBLIC_URL', publicUrl],
    ['PORT', portOf(publicUrl)],
    ['AYUMI_STORAGE', 'sqlite'],
    ['AYUMI_SQLITE_PATH', `${environmentDirectory(answers.env)}/ayumi.sqlite`],
    ['AYUMI_STATIC_DIR', 'build/static'],
    ['AYUMI_OBJECT_STORAGE', 'directory'],
    ['AYUMI_OBJECT_DIR', `${environmentDirectory(answers.env)}/objects`],
    ['AYUMI_IMAGE_TOTAL_MB', String(tuning.uploadedImageTotalMb)],
    ...keys,
    ['AYUMI_ALLOWED_ORIGINS', listValue(answers.allowedOrigins)],
    ['AYUMI_MASTER_SECRET', secrets.local.master],
    ['AYUMI_TOKEN_SECRET', secrets.local.token],
    ['AYUMI_IDENTITY_VERIFICATION', answers.identityVerification],
    ['AYUMI_IDENTITY_SECRET', secrets.local.identity],
    ['AYUMI_EDGE', 'none'],
    ['AYUMI_ADMIN_ALLOWED_ADDRESSES', listValue(answers.adminAllowedAddresses)],
    ['AYUMI_BOOTSTRAP_ADMIN_EMAIL', answers.adminEmail],
    ['AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH', secrets.adminPasswordHash],
    ...recovery,
    ...singleSignOn,
    ['AYUMI_PASSWORD_SIGN_IN', answers.passwordSignIn],
    ['AYUMI_MFA', answers.mfa],
    ['AYUMI_PUBLISH_APPROVAL', answers.approval],
    ['AYUMI_TIMEZONE', answers.timezone],
    ['AYUMI_EVENT_RETENTION_DAYS', String(tuning.eventRetentionDays)],
    ['AYUMI_PROFILE_RETENTION_DAYS', String(tuning.profileRetentionDays)],
    ['AYUMI_COUNTER_SHARDS', String(tuning.counterShards)],
    ['AYUMI_LIVE_FEED', tuning.liveFeed],
    ['AYUMI_PII_KEYS', listValue(tuning.piiKeys)],
    ['AYUMI_PII_PLAIN_KEYS', listValue(tuning.piiPlainKeys)],
    ['AYUMI_URL_QUERY_ALLOWLIST', listValue(tuning.urlQueryAllowlist)],
    ['AYUMI_URL_PATH_REDACT', listValue(tuning.urlPathRedact)],
    ['AYUMI_ASSET_ORIGINS', listValue(answers.assetOrigins)],
    ['AYUMI_LINK_SCHEMES', listValue(answers.linkSchemes)],
    ...localPushEntries(answers, tuning),
  ]
}

export function cloudEnvEntries(
  secrets: EnvSecrets,
  recoveryOwnerEmail: string | null,
): (readonly [string, string])[] {
  const entries: (readonly [string, string])[] = [['TF_VAR_admin_password_hash', secrets.adminPasswordHash]]
  if (recoveryOwnerEmail !== null && secrets.recoveryPasswordHash !== null) {
    entries.push(['TF_VAR_recovery_password_hash', secrets.recoveryPasswordHash])
  }
  if (secrets.oidcClientSecret !== null) entries.push(['TF_VAR_oidc_client_secret', secrets.oidcClientSecret])
  return entries
}

export interface WebRelease {
  readonly version: string
  readonly file: string
  readonly integrity: string
}

const VERSION_PATTERN = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(?:-[0-9A-Za-z.]{1,20})?$/

export function parseWebManifest(content: string): WebRelease {
  const parsed: unknown = JSON.parse(content)
  if (!isPlainRecord(parsed) || typeof parsed.current !== 'string' || !isPlainRecord(parsed.files)) {
    throw new TypeError('the embedded web release manifest is malformed')
  }
  const version = parsed.current
  const entry = Object.hasOwn(parsed.files, version) ? parsed.files[version] : undefined
  if (!VERSION_PATTERN.test(version) || !isPlainRecord(entry)) {
    throw new TypeError('the embedded web release manifest has no current release')
  }
  const { file, integrity } = entry
  if (file !== `ayumi-${version}.js` || typeof integrity !== 'string' || !INTEGRITY_PATTERN.test(integrity)) {
    throw new TypeError('the embedded web release manifest has a malformed entry')
  }
  return { version, file, integrity }
}

export interface ClientFilePlan {
  readonly path: string
  readonly source:
    { readonly kind: 'asset'; readonly asset: ClientAsset } | { readonly kind: 'text'; readonly text: string }
}

const CLIENT_ASSETS: Readonly<Record<Client, readonly (readonly [string, ClientAsset])[]>> = {
  web: [
    ['ayumi.mjs', 'web/ayumi.mjs'],
    ['ayumi.d.mts', 'web/ayumi.d.mts'],
  ],
  ios: [['Ayumi.swift', 'ios/Ayumi.swift']],
  android: [['Ayumi.kt', 'android/Ayumi.kt']],
  flutter: [['ayumi.dart', 'flutter/ayumi.dart']],
}

export function setupFile(
  client: Client,
  publicUrl: string,
  clientKeys: ClientKeys,
  release: WebRelease,
): { fileName: string; code: string } {
  const webClient =
    client === 'web' ? { url: `${publicUrl}/${release.file}`, integrity: release.integrity } : undefined
  const snippet = installationSnippet(client, {
    endpoint: publicUrl,
    clientKeys,
    ...(webClient === undefined ? {} : { webClient }),
  })
  return { fileName: snippet.fileName, code: snippet.code }
}

export function clientFiles(
  clients: readonly Client[],
  clientKeys: ClientKeys,
  publicUrl: string | null,
  release: WebRelease,
): ClientFilePlan[] {
  const plans: ClientFilePlan[] = []
  for (const client of clients) {
    for (const [name, asset] of CLIENT_ASSETS[client]) {
      plans.push({ path: `clients/${client}/${name}`, source: { kind: 'asset', asset } })
    }
    if (publicUrl === null) continue
    const setup = setupFile(client, publicUrl, clientKeys, release)
    plans.push({ path: `clients/${client}/${setup.fileName}`, source: { kind: 'text', text: setup.code } })
  }
  return plans
}
