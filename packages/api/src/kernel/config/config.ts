import { join } from 'node:path'
import {
  DEFAULT_IMAGE_TOTAL_MB,
  MAX_ADDRESS_RANGES,
  MAX_IMAGE_TOTAL_MB,
  addressRangeSchema,
  approvalSettingSchema,
  clientKeySchema,
  cloudSchema,
  emailSchema,
  mailboxSchema,
  envKindSchema,
  environmentNameSchema,
  ianaTimezoneSchema,
  identityVerificationSchema,
  mfaModeSchema,
  platformSchema,
  propertyKeySchema,
  PUSH_PROJECT_ID_PATTERN,
} from '@ayumi-cx/core'
import type { Cloud, EnvKind, Platform } from '@ayumi-cx/core'
import { z } from 'zod'
import { LOG_LEVELS } from '../ports/logger.js'
import type { LogLevel } from '../ports/logger.js'
import type { SecretName, SecretValues } from '../ports/secrets.js'

export const API_VERSION = '0.1.6'
export const DEFAULT_PORT = 8787
export const DEFAULT_QUERY_ALLOWLIST: readonly string[] = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
]
export const WEB_MANIFEST_FILE = 'ayumi-manifest.json'
export const MAX_VARIABLE_UNITS = 8192

export type EnvironmentVariables = Readonly<Record<string, string | undefined>>

export type StorageConfig =
  | { readonly kind: 'memory' }
  | { readonly kind: 'sqlite'; readonly path: string }
  | { readonly kind: 'dynamodb'; readonly table: string }
  | { readonly kind: 'firestore'; readonly database: string; readonly collection: string }
  | {
      readonly kind: 'cosmosdb'
      readonly endpoint: string
      readonly database: string
      readonly container: string
    }

export type StorageKind = StorageConfig['kind']

export type ObjectStorageConfig =
  | { readonly kind: 'none' }
  | { readonly kind: 'memory' }
  | { readonly kind: 'directory'; readonly path: string }
  | { readonly kind: 's3'; readonly bucket: string }
  | { readonly kind: 'gcs'; readonly bucket: string }
  | { readonly kind: 'azure-blob'; readonly endpoint: string; readonly container: string }

export type ObjectStorageKind = ObjectStorageConfig['kind']
export type SecretsProvider = 'env' | 'aws-ssm'

export interface OidcConfig {
  readonly issuer: string
  readonly clientId: string
  readonly allowedDomains: readonly string[]
}

export type PushCredentials = 'gcp' | 'aws' | 'azure'

export interface PushConfig {
  readonly projectId: string
  readonly credentials: PushCredentials
  readonly wifAudience: string | null
  readonly wifServiceAccount: string | null
  readonly azureTokenAudience: string | null
  readonly maxDevices: number
  readonly dailyLimit: number
  readonly tickMinutes: number
  readonly concurrency: number
  readonly fcmOrigin: string
  readonly stsOrigin: string
  readonly iamOrigin: string
}

export const PUSH_DEFAULTS = Object.freeze({
  maxDevices: 200_000,
  dailyLimit: 50_000,
  tickMinutes: 1,
  concurrency: 20,
})

export const PUSH_DEFAULT_ORIGINS = Object.freeze({
  fcm: 'https://fcm.googleapis.com',
  sts: 'https://sts.googleapis.com',
  iam: 'https://iamcredentials.googleapis.com',
})

export interface ExportConfig {
  readonly retentionDays: number
}

export const EXPORT_DEFAULTS = Object.freeze({
  retentionDays: 30,
  readBytesPerSecond: 409_600,
})

export interface EmailConfig {
  readonly from: string
  readonly monthlyLimit: number
  readonly transport:
    | { kind: 'aws'; region: string }
    | { kind: 'azure'; endpoint: string }
    | { kind: 'smtp'; host: string; port: number; local: boolean }
}

export interface Config {
  readonly email: EmailConfig | null
  readonly env: string
  readonly envKind: EnvKind
  readonly cloud: Cloud
  readonly region: string | null
  readonly publicUrl: string
  readonly secureTransport: boolean
  readonly loopback: boolean
  readonly localRelaxations: boolean
  readonly host: string
  readonly port: number
  readonly storage: StorageConfig
  readonly objectStorage: ObjectStorageConfig
  readonly imageTotalBytes: number
  readonly clientKeys: Readonly<Partial<Record<Platform, string>>>
  readonly allowedOrigins: readonly string[]
  readonly identityVerification: 'required' | 'unverified'
  readonly edge: 'required' | 'none'
  readonly clientAddressHeader: string | null
  readonly trustedProxyHops: number
  readonly adminAllowedAddresses: readonly string[]
  readonly secretsProvider: SecretsProvider
  readonly secretsPrefix: string | null
  readonly bootstrapAdminEmail: string | null
  readonly recoveryOwnerEmail: string | null
  readonly oidc: OidcConfig | null
  readonly passwordSignIn: boolean
  readonly mfa: 'required' | 'optional'
  readonly publishApproval: 'required' | 'off'
  readonly timezone: string
  readonly eventRetentionDays: number
  readonly profileRetentionDays: number
  readonly counterShards: number
  readonly liveFeed: boolean
  readonly piiKeys: readonly string[]
  readonly piiPlainKeys: readonly string[]
  readonly urlQueryAllowlist: readonly string[]
  readonly urlPathRedact: readonly string[]
  readonly assetOrigins: readonly string[]
  readonly linkSchemes: readonly string[]
  readonly allowHttpLinks: boolean
  readonly staticDir: string | null
  readonly webManifestPath: string | null
  readonly logLevel: LogLevel
  readonly push: PushConfig | null
  readonly export: ExportConfig | null
}

export type ViolationProblem = 'missing' | 'malformed' | 'unknown' | 'weak_secret' | 'insecure' | 'conflict'

export interface ConfigViolation {
  readonly variable: string
  readonly problem: ViolationProblem
  readonly message: string
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError'
  readonly violations: readonly ConfigViolation[]

  constructor(violations: readonly ConfigViolation[]) {
    super(
      `the configuration is invalid: ${violations.map((violation) => `${violation.variable} ${violation.message}`).join('; ')}`,
    )
    this.violations = Object.freeze([...violations])
  }
}

export const SECRET_VARIABLES: Readonly<Record<SecretName, string>> = Object.freeze({
  master: 'AYUMI_MASTER_SECRET',
  token: 'AYUMI_TOKEN_SECRET',
  identity: 'AYUMI_IDENTITY_SECRET',
  edge: 'AYUMI_EDGE_SECRET',
  bootstrapPasswordHash: 'AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH',
  recoveryPasswordHash: 'AYUMI_RECOVERY_PASSWORD_HASH',
  oidcClientSecret: 'AYUMI_OIDC_CLIENT_SECRET',
})

export const CLIENT_KEY_VARIABLES: Readonly<Record<Platform, string>> = Object.freeze({
  web: 'AYUMI_CLIENT_KEY_WEB',
  ios: 'AYUMI_CLIENT_KEY_IOS',
  android: 'AYUMI_CLIENT_KEY_ANDROID',
})

const EMAIL_SETTINGS = [
  'AYUMI_EMAIL_FROM',
  'AYUMI_EMAIL_MONTHLY_LIMIT',
  'AYUMI_EMAIL_AZURE_ENDPOINT',
  'AYUMI_EMAIL_SMTP_HOST',
  'AYUMI_EMAIL_SMTP_PORT',
] as const

export const SETTING_VARIABLES = [
  ...EMAIL_SETTINGS,
  'AYUMI_ENV',
  'AYUMI_ENV_KIND',
  'AYUMI_CLOUD',
  'AYUMI_REGION',
  'AYUMI_PUBLIC_URL',
  'AYUMI_HOST',
  'AYUMI_STORAGE',
  'AYUMI_SQLITE_PATH',
  'AYUMI_DYNAMODB_TABLE',
  'AYUMI_FIRESTORE_DATABASE',
  'AYUMI_FIRESTORE_COLLECTION',
  'AYUMI_COSMOS_ENDPOINT',
  'AYUMI_COSMOS_DATABASE',
  'AYUMI_COSMOS_CONTAINER',
  'AYUMI_OBJECT_STORAGE',
  'AYUMI_OBJECT_DIR',
  'AYUMI_S3_BUCKET',
  'AYUMI_GCS_BUCKET',
  'AYUMI_BLOB_ENDPOINT',
  'AYUMI_BLOB_CONTAINER',
  'AYUMI_IMAGE_TOTAL_MB',
  'AYUMI_ALLOWED_ORIGINS',
  'AYUMI_IDENTITY_VERIFICATION',
  'AYUMI_EDGE',
  'AYUMI_CLIENT_ADDRESS_HEADER',
  'AYUMI_TRUSTED_PROXY_HOPS',
  'AYUMI_ADMIN_ALLOWED_ADDRESSES',
  'AYUMI_SECRETS_PROVIDER',
  'AYUMI_SECRETS_PREFIX',
  'AYUMI_BOOTSTRAP_ADMIN_EMAIL',
  'AYUMI_RECOVERY_OWNER_EMAIL',
  'AYUMI_OIDC_ISSUER',
  'AYUMI_OIDC_CLIENT_ID',
  'AYUMI_OIDC_ALLOWED_DOMAINS',
  'AYUMI_PASSWORD_SIGN_IN',
  'AYUMI_MFA',
  'AYUMI_PUBLISH_APPROVAL',
  'AYUMI_TIMEZONE',
  'AYUMI_EVENT_RETENTION_DAYS',
  'AYUMI_PROFILE_RETENTION_DAYS',
  'AYUMI_COUNTER_SHARDS',
  'AYUMI_LIVE_FEED',
  'AYUMI_PII_KEYS',
  'AYUMI_PII_PLAIN_KEYS',
  'AYUMI_URL_QUERY_ALLOWLIST',
  'AYUMI_URL_PATH_REDACT',
  'AYUMI_ASSET_ORIGINS',
  'AYUMI_LINK_SCHEMES',
  'AYUMI_ALLOW_HTTP_LINKS',
  'AYUMI_STATIC_DIR',
  'AYUMI_WEB_MANIFEST',
  'AYUMI_LOG_LEVEL',
  'AYUMI_PUSH_FCM_PROJECT_ID',
  'AYUMI_PUSH_CREDENTIALS',
  'AYUMI_PUSH_WIF_AUDIENCE',
  'AYUMI_PUSH_WIF_SERVICE_ACCOUNT',
  'AYUMI_PUSH_AZURE_TOKEN_AUDIENCE',
  'AYUMI_PUSH_MAX_DEVICES',
  'AYUMI_PUSH_DAILY_LIMIT',
  'AYUMI_PUSH_TICK_MINUTES',
  'AYUMI_PUSH_CONCURRENCY',
  'AYUMI_PUSH_FCM_ORIGIN',
  'AYUMI_PUSH_STS_ORIGIN',
  'AYUMI_PUSH_IAM_ORIGIN',
  'AYUMI_EXPORT',
  'AYUMI_EXPORT_RETENTION_DAYS',
  'AYUMI_EXPORT_READ_BYTES_PER_SECOND',
  'AYUMI_EXPORT_STORAGE',
  'AYUMI_EXPORT_DIR',
  'AYUMI_EXPORT_S3_BUCKET',
  'AYUMI_EXPORT_GCS_BUCKET',
  'AYUMI_EXPORT_BLOB_CONTAINER',
] as const

export const KNOWN_VARIABLES: ReadonlySet<string> = new Set<string>([
  ...SETTING_VARIABLES,
  ...Object.values(CLIENT_KEY_VARIABLES),
  ...Object.values(SECRET_VARIABLES),
])

const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]']
const INTEGER_PATTERN = /^(?:0|[1-9][0-9]{0,5})$/
const HOST_PATTERN = /^[A-Za-z0-9.:-]{1,253}$/
const HEADER_NAME_PATTERN = /^[A-Za-z0-9-]{1,64}$/
const REGION_PATTERN = /^[A-Za-z0-9-]{1,64}$/
const RESOURCE_NAME_PATTERN = /^[A-Za-z0-9_.()-]{1,255}$/
const BUCKET_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/
const CONTAINER_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
const MEBIBYTE = 1_048_576
const PARAMETER_PREFIX_PATTERN = /^(?:\/[A-Za-z0-9_.-]{1,64}){1,8}$/
const QUERY_NAME_PATTERN = /^[\x21-\x2b\x2d-\x7e]{1,64}$/
const PATH_PATTERN_PATTERN = /^[\x21-\x2b\x2d-\x7e]{1,512}$/
const LINK_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]{1,31}$/
const CLIENT_ID_PATTERN = /^[\x21-\x7e]{1,255}$/
const DOMAIN_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/
const MAX_ALLOWED_DOMAINS = 50
const LARGE_INTEGER_PATTERN = /^(?:0|[1-9][0-9]{0,6})$/
const BYTE_RATE_PATTERN = /^[1-9][0-9]{3,8}$/
const WIF_AUDIENCE_PATTERN =
  /^\/\/iam\.googleapis\.com\/projects\/[0-9]{1,20}\/locations\/global\/workloadIdentityPools\/[a-z0-9-]{4,32}\/providers\/[a-z0-9-]{4,32}$/
const WIF_SERVICE_ACCOUNT_PATTERN =
  /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/
const TOKEN_AUDIENCE_PATTERN = /^api:\/\/[A-Za-z0-9][A-Za-z0-9._~/-]*$/
const MAX_PUSH_UNITS = 255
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

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index)
    if (unit <= 0x1f || (unit >= 0x7f && unit <= 0x9f)) return true
  }
  return false
}

function integerSchema(min: number, max: number): z.ZodType<number> {
  return z.string().regex(INTEGER_PATTERN).transform(Number).pipe(z.int().min(min).max(max))
}

function parsedOrigin(text: string): URL | null {
  if (text.length > 255 || text.includes('*')) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  return url.origin === text ? url : null
}

export function isExactOrigin(text: string): boolean {
  return parsedOrigin(text) !== null
}

function isHttpsEndpoint(text: string): boolean {
  if (text.length > 255 || !URL.canParse(text)) return false
  const url = new URL(text)
  const bare =
    url.pathname === '/' && url.search === '' && url.hash === '' && !text.includes('?') && !text.includes('#')
  return url.protocol === 'https:' && url.username === '' && url.password === '' && bare
}

// SEC-27: the issuer is used as written, so a value that a URL parser would rewrite is refused.
function isIssuer(text: string): boolean {
  if (text.length > 255 || text.includes('?') || text.includes('#') || !URL.canParse(text)) return false
  const url = new URL(text)
  const scheme = url.protocol === 'https:' || url.protocol === 'http:'
  const rewritten = url.href !== text && url.href !== `${text}/`
  return scheme && url.username === '' && url.password === '' && !rewritten
}

function isCustomLinkScheme(scheme: string): boolean {
  return LINK_SCHEME_PATTERN.test(scheme) && !EXCLUDED_LINK_SCHEMES.includes(scheme)
}

function largeIntegerSchema(min: number, max: number): z.ZodType<number> {
  return z.string().regex(LARGE_INTEGER_PATTERN).transform(Number).pipe(z.int().min(min).max(max))
}

function listSchema(item: z.ZodType<string>, max: number): z.ZodType<string[]> {
  return z.string().transform((text, context) => {
    const entries = text === '' ? [] : text.split(',').map((entry) => entry.trim())
    const valid = entries.length <= max && entries.every((entry) => item.safeParse(entry).success)
    if (!valid) context.addIssue({ code: 'custom', message: 'the list is not accepted' })
    return [...new Set(entries)]
  })
}

const originSchema = z.string().refine(isExactOrigin)
const pathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine((text) => !hasControlCharacter(text))
const switchSchema = z.enum(['on', 'off']).transform((value) => value === 'on')
const booleanSchema = z.enum(['true', 'false']).transform((value) => value === 'true')

const settingSchemas = {
  AYUMI_EMAIL_FROM: mailboxSchema,
  AYUMI_EMAIL_MONTHLY_LIMIT: integerSchema(0, 999999),
  AYUMI_EMAIL_AZURE_ENDPOINT: z
    .string()
    .max(255)
    .regex(/^https:\/\/[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.communication\.azure\.com$/),
  AYUMI_EMAIL_SMTP_HOST: z.string().regex(DOMAIN_PATTERN),
  AYUMI_EMAIL_SMTP_PORT: integerSchema(1, 65535),
  AYUMI_ENV: environmentNameSchema,
  AYUMI_ENV_KIND: envKindSchema,
  AYUMI_CLOUD: cloudSchema,
  AYUMI_REGION: z.string().regex(REGION_PATTERN),
  AYUMI_PUBLIC_URL: originSchema,
  AYUMI_HOST: z.string().regex(HOST_PATTERN),
  PORT: integerSchema(0, 65_535),
  AYUMI_STORAGE: z.enum(['memory', 'sqlite', 'dynamodb', 'firestore', 'cosmosdb']),
  AYUMI_SQLITE_PATH: pathSchema,
  AYUMI_DYNAMODB_TABLE: z.string().regex(RESOURCE_NAME_PATTERN),
  AYUMI_FIRESTORE_DATABASE: z.string().regex(RESOURCE_NAME_PATTERN),
  AYUMI_FIRESTORE_COLLECTION: z.string().regex(RESOURCE_NAME_PATTERN),
  AYUMI_COSMOS_ENDPOINT: z.string().refine(isHttpsEndpoint),
  AYUMI_COSMOS_DATABASE: z.string().regex(RESOURCE_NAME_PATTERN),
  AYUMI_COSMOS_CONTAINER: z.string().regex(RESOURCE_NAME_PATTERN),
  AYUMI_OBJECT_STORAGE: z.enum(['memory', 'directory', 's3', 'gcs', 'azure-blob']),
  AYUMI_OBJECT_DIR: pathSchema,
  AYUMI_S3_BUCKET: z.string().regex(BUCKET_NAME_PATTERN),
  AYUMI_GCS_BUCKET: z.string().regex(BUCKET_NAME_PATTERN),
  AYUMI_BLOB_ENDPOINT: z.string().refine(isHttpsEndpoint),
  AYUMI_BLOB_CONTAINER: z.string().regex(CONTAINER_NAME_PATTERN),
  AYUMI_IMAGE_TOTAL_MB: integerSchema(0, MAX_IMAGE_TOTAL_MB),
  AYUMI_ALLOWED_ORIGINS: listSchema(originSchema, 100),
  AYUMI_IDENTITY_VERIFICATION: identityVerificationSchema,
  AYUMI_EDGE: z.enum(['required', 'none']),
  AYUMI_CLIENT_ADDRESS_HEADER: z
    .string()
    .regex(HEADER_NAME_PATTERN)
    .transform((name) => name.toLowerCase()),
  AYUMI_TRUSTED_PROXY_HOPS: integerSchema(0, 5),
  AYUMI_ADMIN_ALLOWED_ADDRESSES: listSchema(addressRangeSchema, MAX_ADDRESS_RANGES),
  AYUMI_SECRETS_PROVIDER: z.enum(['env', 'aws-ssm']),
  AYUMI_SECRETS_PREFIX: z.string().regex(PARAMETER_PREFIX_PATTERN),
  AYUMI_BOOTSTRAP_ADMIN_EMAIL: emailSchema,
  AYUMI_RECOVERY_OWNER_EMAIL: emailSchema,
  AYUMI_OIDC_ISSUER: z.string().refine(isIssuer),
  AYUMI_OIDC_CLIENT_ID: z.string().regex(CLIENT_ID_PATTERN),
  AYUMI_OIDC_ALLOWED_DOMAINS: listSchema(z.string().regex(DOMAIN_PATTERN), MAX_ALLOWED_DOMAINS),
  AYUMI_PASSWORD_SIGN_IN: switchSchema,
  AYUMI_MFA: mfaModeSchema,
  AYUMI_PUBLISH_APPROVAL: approvalSettingSchema,
  AYUMI_TIMEZONE: ianaTimezoneSchema,
  AYUMI_EVENT_RETENTION_DAYS: integerSchema(1, 3650),
  AYUMI_PROFILE_RETENTION_DAYS: integerSchema(30, 3650),
  AYUMI_COUNTER_SHARDS: integerSchema(1, 16),
  AYUMI_LIVE_FEED: switchSchema,
  AYUMI_PII_KEYS: listSchema(propertyKeySchema, 200),
  AYUMI_PII_PLAIN_KEYS: listSchema(propertyKeySchema, 200),
  AYUMI_URL_QUERY_ALLOWLIST: listSchema(z.string().regex(QUERY_NAME_PATTERN), 100),
  AYUMI_URL_PATH_REDACT: listSchema(z.string().regex(PATH_PATTERN_PATTERN), 100),
  AYUMI_ASSET_ORIGINS: listSchema(originSchema, 50),
  AYUMI_LINK_SCHEMES: listSchema(z.string().refine(isCustomLinkScheme), 20),
  AYUMI_ALLOW_HTTP_LINKS: booleanSchema,
  AYUMI_STATIC_DIR: pathSchema,
  AYUMI_WEB_MANIFEST: pathSchema,
  AYUMI_LOG_LEVEL: z.enum(LOG_LEVELS),
  AYUMI_PUSH_FCM_PROJECT_ID: z.string().regex(PUSH_PROJECT_ID_PATTERN),
  AYUMI_PUSH_CREDENTIALS: z.enum(['gcp', 'aws', 'azure']),
  AYUMI_PUSH_WIF_AUDIENCE: z.string().max(MAX_PUSH_UNITS).regex(WIF_AUDIENCE_PATTERN),
  AYUMI_PUSH_WIF_SERVICE_ACCOUNT: z.string().regex(WIF_SERVICE_ACCOUNT_PATTERN),
  AYUMI_PUSH_AZURE_TOKEN_AUDIENCE: z.string().max(MAX_PUSH_UNITS).regex(TOKEN_AUDIENCE_PATTERN),
  AYUMI_PUSH_MAX_DEVICES: largeIntegerSchema(1, 1_000_000),
  AYUMI_PUSH_DAILY_LIMIT: largeIntegerSchema(0, 1_000_000),
  AYUMI_PUSH_TICK_MINUTES: integerSchema(1, 15),
  AYUMI_PUSH_CONCURRENCY: integerSchema(1, 50),
  AYUMI_PUSH_FCM_ORIGIN: originSchema,
  AYUMI_PUSH_STS_ORIGIN: originSchema,
  AYUMI_PUSH_IAM_ORIGIN: originSchema,
  AYUMI_EXPORT: switchSchema,
  AYUMI_EXPORT_RETENTION_DAYS: integerSchema(1, 3650),
  AYUMI_EXPORT_READ_BYTES_PER_SECOND: z
    .string()
    .regex(BYTE_RATE_PATTERN)
    .transform(Number)
    .pipe(z.int().min(4096).max(100_000_000)),
  AYUMI_EXPORT_STORAGE: z.enum(['memory', 'directory', 's3', 'gcs', 'azure-blob']),
  AYUMI_EXPORT_DIR: pathSchema,
  AYUMI_EXPORT_S3_BUCKET: z.string().regex(BUCKET_NAME_PATTERN),
  AYUMI_EXPORT_GCS_BUCKET: z.string().regex(BUCKET_NAME_PATTERN),
  AYUMI_EXPORT_BLOB_CONTAINER: z.string().regex(CONTAINER_NAME_PATTERN),
} as const

type SettingName = keyof typeof settingSchemas
type SettingValue<N extends SettingName> = z.output<(typeof settingSchemas)[N]>

const LIST_SETTINGS: ReadonlySet<string> = new Set([
  'AYUMI_ALLOWED_ORIGINS',
  'AYUMI_ADMIN_ALLOWED_ADDRESSES',
  'AYUMI_PII_KEYS',
  'AYUMI_PII_PLAIN_KEYS',
  'AYUMI_URL_QUERY_ALLOWLIST',
  'AYUMI_URL_PATH_REDACT',
  'AYUMI_ASSET_ORIGINS',
  'AYUMI_LINK_SCHEMES',
  'AYUMI_OIDC_ALLOWED_DOMAINS',
])

const environmentSecrets = new WeakMap<Config, SecretValues>()

export function environmentSecretValues(config: Config): SecretValues {
  return environmentSecrets.get(config) ?? Object.freeze({})
}

class Reader {
  readonly violations: ConfigViolation[] = []
  readonly #variables: EnvironmentVariables

  constructor(variables: EnvironmentVariables) {
    this.#variables = variables
  }

  report(variable: string, problem: ViolationProblem, message: string): void {
    this.violations.push({ variable, problem, message })
  }

  text(variable: string): string | undefined {
    const value = Object.hasOwn(this.#variables, variable) ? this.#variables[variable] : undefined
    if (value === undefined) return undefined
    if (value === '' && !LIST_SETTINGS.has(variable)) return undefined
    return value
  }

  optional<N extends SettingName>(variable: N): SettingValue<N> | undefined {
    const value = this.text(variable)
    if (value === undefined) return undefined
    const schema: z.ZodType = settingSchemas[variable]
    const result = value.length > MAX_VARIABLE_UNITS ? null : schema.safeParse(value)
    if (result?.success === true) return result.data as SettingValue<N>
    this.report(variable, 'malformed', 'has a value that is not accepted')
    return undefined
  }

  required<N extends SettingName>(variable: N): SettingValue<N> | undefined {
    if (this.text(variable) === undefined) {
      this.report(variable, 'missing', 'is required')
      return undefined
    }
    return this.optional(variable)
  }

  unknownVariables(): void {
    for (const variable of Object.keys(this.#variables)) {
      if (!variable.startsWith('AYUMI_') || KNOWN_VARIABLES.has(variable)) continue
      if (this.#variables[variable] === undefined) continue
      this.report(variable.slice(0, 80), 'unknown', 'is not a setting of Ayumi')
    }
  }
}

function readClientKeys(reader: Reader): Partial<Record<Platform, string>> {
  const keys: Partial<Record<Platform, string>> = {}
  for (const platform of platformSchema.options) {
    const variable = CLIENT_KEY_VARIABLES[platform]
    const value = reader.text(variable)
    if (value === undefined) continue
    if (clientKeySchema.safeParse(value).success && value.startsWith(`ck_${platform}_`))
      keys[platform] = value
    else reader.report(variable, 'malformed', 'is not a client key of that platform')
  }
  return keys
}

function readStorage(reader: Reader): StorageConfig | undefined {
  const kind = reader.required('AYUMI_STORAGE')
  if (kind === undefined) return undefined
  if (kind === 'memory') return { kind }
  if (kind === 'sqlite') {
    const path = reader.required('AYUMI_SQLITE_PATH')
    return path === undefined ? undefined : { kind, path }
  }
  if (kind === 'dynamodb') {
    const table = reader.required('AYUMI_DYNAMODB_TABLE')
    return table === undefined ? undefined : { kind, table }
  }
  if (kind === 'firestore') {
    const database = reader.required('AYUMI_FIRESTORE_DATABASE')
    const collection = reader.optional('AYUMI_FIRESTORE_COLLECTION') ?? 'ayumi'
    return database === undefined ? undefined : { kind, database, collection }
  }
  const endpoint = reader.required('AYUMI_COSMOS_ENDPOINT')
  const database = reader.required('AYUMI_COSMOS_DATABASE')
  const container = reader.required('AYUMI_COSMOS_CONTAINER')
  if (endpoint === undefined || database === undefined || container === undefined) return undefined
  return { kind, endpoint, database, container }
}

function readObjectStorage(reader: Reader): ObjectStorageConfig | undefined {
  const kind = reader.optional('AYUMI_OBJECT_STORAGE')
  if (kind === undefined)
    return reader.text('AYUMI_OBJECT_STORAGE') === undefined ? { kind: 'none' } : undefined
  if (kind === 'memory') return { kind }
  if (kind === 'directory') {
    const path = reader.required('AYUMI_OBJECT_DIR')
    return path === undefined ? undefined : { kind, path }
  }
  if (kind === 's3' || kind === 'gcs') {
    const bucket = reader.required(kind === 's3' ? 'AYUMI_S3_BUCKET' : 'AYUMI_GCS_BUCKET')
    return bucket === undefined ? undefined : { kind, bucket }
  }
  const endpoint = reader.required('AYUMI_BLOB_ENDPOINT')
  const container = reader.required('AYUMI_BLOB_CONTAINER')
  if (endpoint === undefined || container === undefined) return undefined
  return { kind, endpoint, container }
}

function readEmail(reader: Reader, cloud: Cloud | undefined, url: string | undefined): EmailConfig | null {
  if (!EMAIL_SETTINGS.some((key) => reader.text(key) !== undefined)) return null
  const from = reader.required('AYUMI_EMAIL_FROM')
  const monthlyLimit = reader.required('AYUMI_EMAIL_MONTHLY_LIMIT')
  if (from === undefined || monthlyLimit === undefined) return null
  const smtp = cloud === 'local' || cloud === 'gcp'
  for (const key of [
    'AYUMI_EMAIL_SMTP_HOST',
    'AYUMI_EMAIL_SMTP_PORT',
    'AYUMI_EMAIL_AZURE_ENDPOINT',
  ] as const) {
    if (reader.text(key) !== undefined && !(key === 'AYUMI_EMAIL_AZURE_ENDPOINT' ? cloud === 'azure' : smtp))
      reader.report(key, 'conflict', 'is not supported in this cloud')
  }
  if (cloud === 'aws') {
    const region = reader.required('AYUMI_REGION')
    if (region && !/^[a-z]{2}(?:-[a-z]+)+-[1-9][0-9]*$/.test(region))
      reader.report('AYUMI_REGION', 'malformed', 'must be an AWS region')
    return region ? { from, monthlyLimit, transport: { kind: 'aws', region } } : null
  }
  if (cloud === 'azure') {
    const endpoint = reader.required('AYUMI_EMAIL_AZURE_ENDPOINT')
    return endpoint ? { from, monthlyLimit, transport: { kind: 'azure', endpoint } } : null
  }
  const host = reader.required('AYUMI_EMAIL_SMTP_HOST')
  if (!host) return null
  const local =
    cloud === 'local' &&
    (host === 'localhost' || host === '127.0.0.1') &&
    url !== undefined &&
    LOOPBACK_HOSTS.includes(new URL(url).hostname)
  if (cloud === 'local' && !local)
    reader.report('AYUMI_EMAIL_SMTP_HOST', 'insecure', 'must use loopback in a local environment')
  const port = reader.optional('AYUMI_EMAIL_SMTP_PORT') ?? 465
  if (!local && port !== 465 && port !== 587)
    reader.report('AYUMI_EMAIL_SMTP_PORT', 'insecure', 'must be 465 or 587')
  return { from, monthlyLimit, transport: { kind: 'smtp', host, port, local } }
}

function readOidc(reader: Reader): OidcConfig | null {
  const issuer = reader.optional('AYUMI_OIDC_ISSUER')
  const clientId = reader.optional('AYUMI_OIDC_CLIENT_ID')
  const allowedDomains = reader.optional('AYUMI_OIDC_ALLOWED_DOMAINS') ?? []
  const named = ['AYUMI_OIDC_ISSUER', 'AYUMI_OIDC_CLIENT_ID'].filter(
    (variable) => reader.text(variable) !== undefined,
  ).length
  if (named === 1 || (named === 0 && allowedDomains.length > 0)) {
    reader.report(
      'AYUMI_OIDC_ISSUER',
      'conflict',
      'is set together with AYUMI_OIDC_CLIENT_ID, and both are needed for AYUMI_OIDC_ALLOWED_DOMAINS',
    )
  }
  if (issuer === undefined || clientId === undefined) return null
  return { issuer, clientId, allowedDomains }
}

const PUSH_DETAIL_VARIABLES = [
  'AYUMI_PUSH_CREDENTIALS',
  'AYUMI_PUSH_WIF_AUDIENCE',
  'AYUMI_PUSH_WIF_SERVICE_ACCOUNT',
  'AYUMI_PUSH_AZURE_TOKEN_AUDIENCE',
  'AYUMI_PUSH_MAX_DEVICES',
  'AYUMI_PUSH_DAILY_LIMIT',
  'AYUMI_PUSH_TICK_MINUTES',
  'AYUMI_PUSH_CONCURRENCY',
  'AYUMI_PUSH_FCM_ORIGIN',
  'AYUMI_PUSH_STS_ORIGIN',
  'AYUMI_PUSH_IAM_ORIGIN',
] as const

type PushOriginVariable = 'AYUMI_PUSH_FCM_ORIGIN' | 'AYUMI_PUSH_STS_ORIGIN' | 'AYUMI_PUSH_IAM_ORIGIN'

// SEC-80: an origin other than Google's is only for tests, on a loopback host of a local environment.
function readPushOrigin(
  reader: Reader,
  variable: PushOriginVariable,
  fallback: string,
  relaxed: boolean,
): string {
  const value = reader.optional(variable)
  if (value === undefined || value === fallback) return fallback
  if (!relaxed || !LOOPBACK_HOSTS.includes(new URL(value).hostname)) {
    reader.report(
      variable,
      'insecure',
      'may differ from its default only on a loopback host of a local environment',
    )
  }
  return value
}

function pushIdentityViolations(
  reader: Reader,
  credentials: PushCredentials,
  cloud: Cloud | undefined,
): void {
  const federated = credentials === 'aws' || credentials === 'azure'
  if (federated && reader.text('AYUMI_PUSH_WIF_AUDIENCE') === undefined) {
    reader.report('AYUMI_PUSH_WIF_AUDIENCE', 'missing', 'is required when the credentials are aws or azure')
  }
  for (const variable of ['AYUMI_PUSH_WIF_AUDIENCE', 'AYUMI_PUSH_WIF_SERVICE_ACCOUNT']) {
    if (!federated && reader.text(variable) !== undefined) {
      reader.report(variable, 'conflict', 'applies only when the credentials are aws or azure')
    }
  }
  const tokenAudience = reader.text('AYUMI_PUSH_AZURE_TOKEN_AUDIENCE') !== undefined
  if (credentials === 'azure' && !tokenAudience) {
    reader.report('AYUMI_PUSH_AZURE_TOKEN_AUDIENCE', 'missing', 'is required when the credentials are azure')
  }
  if (credentials !== 'azure' && tokenAudience) {
    reader.report(
      'AYUMI_PUSH_AZURE_TOKEN_AUDIENCE',
      'conflict',
      'applies only when the credentials are azure',
    )
  }
  if (cloud !== undefined && cloud !== 'local' && cloud !== credentials) {
    reader.report('AYUMI_PUSH_CREDENTIALS', 'conflict', 'must equal AYUMI_CLOUD outside a local environment')
  }
  if (reader.text('GOOGLE_APPLICATION_CREDENTIALS') !== undefined) {
    reader.report(
      'GOOGLE_APPLICATION_CREDENTIALS',
      'conflict',
      'must not be set while push is configured: no key file is accepted',
    )
  }
}

function readPush(
  reader: Reader,
  cloud: Cloud | undefined,
  publicUrl: string | undefined,
): PushConfig | null {
  const projectId = reader.optional('AYUMI_PUSH_FCM_PROJECT_ID')
  if (reader.text('AYUMI_PUSH_FCM_PROJECT_ID') === undefined) {
    for (const variable of PUSH_DETAIL_VARIABLES) {
      if (reader.text(variable) !== undefined) {
        reader.report(variable, 'conflict', 'is set without AYUMI_PUSH_FCM_PROJECT_ID')
      }
    }
    return null
  }
  const credentials = reader.required('AYUMI_PUSH_CREDENTIALS')
  if (credentials !== undefined) pushIdentityViolations(reader, credentials, cloud)
  const relaxed =
    cloud === 'local' && publicUrl !== undefined && LOOPBACK_HOSTS.includes(new URL(publicUrl).hostname)
  const push = {
    wifAudience: reader.optional('AYUMI_PUSH_WIF_AUDIENCE') ?? null,
    wifServiceAccount: reader.optional('AYUMI_PUSH_WIF_SERVICE_ACCOUNT') ?? null,
    azureTokenAudience: reader.optional('AYUMI_PUSH_AZURE_TOKEN_AUDIENCE') ?? null,
    maxDevices: reader.optional('AYUMI_PUSH_MAX_DEVICES') ?? PUSH_DEFAULTS.maxDevices,
    dailyLimit: reader.optional('AYUMI_PUSH_DAILY_LIMIT') ?? PUSH_DEFAULTS.dailyLimit,
    tickMinutes: reader.optional('AYUMI_PUSH_TICK_MINUTES') ?? PUSH_DEFAULTS.tickMinutes,
    concurrency: reader.optional('AYUMI_PUSH_CONCURRENCY') ?? PUSH_DEFAULTS.concurrency,
    fcmOrigin: readPushOrigin(reader, 'AYUMI_PUSH_FCM_ORIGIN', PUSH_DEFAULT_ORIGINS.fcm, relaxed),
    stsOrigin: readPushOrigin(reader, 'AYUMI_PUSH_STS_ORIGIN', PUSH_DEFAULT_ORIGINS.sts, relaxed),
    iamOrigin: readPushOrigin(reader, 'AYUMI_PUSH_IAM_ORIGIN', PUSH_DEFAULT_ORIGINS.iam, relaxed),
  }
  if (projectId === undefined || credentials === undefined) return null
  return { projectId, credentials, ...push }
}

// §11.7, §18.2: the API reads only the switch and the retention of the files; the rest belongs to the worker.
function readExport(reader: Reader, eventRetentionDays: number): ExportConfig | null {
  const enabled = reader.optional('AYUMI_EXPORT') ?? false
  const retentionDays = reader.optional('AYUMI_EXPORT_RETENTION_DAYS')
  if (!enabled) {
    if (reader.text('AYUMI_EXPORT_RETENTION_DAYS') !== undefined) {
      reader.report('AYUMI_EXPORT_RETENTION_DAYS', 'conflict', 'is set while AYUMI_EXPORT is not on')
    }
    return null
  }
  const days = retentionDays ?? EXPORT_DEFAULTS.retentionDays
  if (days > eventRetentionDays) {
    reader.report('AYUMI_EXPORT_RETENTION_DAYS', 'conflict', 'is greater than AYUMI_EVENT_RETENTION_DAYS')
  }
  return { retentionDays: days }
}

function readSecrets(reader: Reader, provider: SecretsProvider): SecretValues {
  const values: Partial<Record<SecretName, string>> = {}
  for (const name of Object.keys(SECRET_VARIABLES) as SecretName[]) {
    const variable = SECRET_VARIABLES[name]
    const value = reader.text(variable)
    if (value === undefined) continue
    if (provider === 'env') values[name] = value
    else reader.report(variable, 'conflict', 'is set although the secrets are read from the secret store')
  }
  return Object.freeze(values)
}

function deepFreeze<T extends object>(value: T): T {
  for (const child of Object.values(value)) {
    if (typeof child === 'object' && child !== null) deepFreeze(child as object)
  }
  return Object.freeze(value)
}

export type ConfigResult =
  | { readonly ok: true; readonly config: Config }
  | { readonly ok: false; readonly violations: readonly ConfigViolation[] }

export function parseConfig(variables: EnvironmentVariables): ConfigResult {
  const reader = new Reader(variables)
  reader.unknownVariables()

  const env = reader.required('AYUMI_ENV')
  const envKind = reader.required('AYUMI_ENV_KIND')
  const cloud = reader.required('AYUMI_CLOUD')
  const publicUrl = reader.required('AYUMI_PUBLIC_URL')
  const storage = readStorage(reader)
  const objectStorage = readObjectStorage(reader)
  const edge = reader.required('AYUMI_EDGE')
  const secretsProvider = reader.optional('AYUMI_SECRETS_PROVIDER') ?? 'env'
  const secretsPrefix = reader.optional('AYUMI_SECRETS_PREFIX') ?? null
  if (secretsProvider === 'aws-ssm' && reader.text('AYUMI_SECRETS_PREFIX') === undefined) {
    reader.report(
      'AYUMI_SECRETS_PREFIX',
      'missing',
      'is required when the secrets are read from the secret store',
    )
  }
  const push = readPush(reader, cloud, publicUrl)
  const staticDir = reader.optional('AYUMI_STATIC_DIR') ?? null
  const manifest = reader.optional('AYUMI_WEB_MANIFEST')

  const optional = {
    email: readEmail(reader, cloud, publicUrl),
    region: reader.optional('AYUMI_REGION') ?? null,
    host: reader.optional('AYUMI_HOST'),
    port: reader.optional('PORT') ?? DEFAULT_PORT,
    clientKeys: readClientKeys(reader),
    allowedOrigins: reader.optional('AYUMI_ALLOWED_ORIGINS') ?? [],
    identityVerification: reader.optional('AYUMI_IDENTITY_VERIFICATION') ?? 'required',
    clientAddressHeader: reader.optional('AYUMI_CLIENT_ADDRESS_HEADER') ?? null,
    trustedProxyHops: reader.optional('AYUMI_TRUSTED_PROXY_HOPS') ?? 0,
    adminAllowedAddresses: reader.optional('AYUMI_ADMIN_ALLOWED_ADDRESSES') ?? [],
    bootstrapAdminEmail: reader.optional('AYUMI_BOOTSTRAP_ADMIN_EMAIL') ?? null,
    recoveryOwnerEmail: reader.optional('AYUMI_RECOVERY_OWNER_EMAIL') ?? null,
    oidc: readOidc(reader),
    passwordSignIn: reader.optional('AYUMI_PASSWORD_SIGN_IN') ?? true,
    mfa: reader.optional('AYUMI_MFA') ?? 'required',
    publishApproval: reader.optional('AYUMI_PUBLISH_APPROVAL') ?? 'required',
    timezone: reader.optional('AYUMI_TIMEZONE') ?? 'UTC',
    eventRetentionDays: reader.optional('AYUMI_EVENT_RETENTION_DAYS') ?? 180,
    profileRetentionDays: reader.optional('AYUMI_PROFILE_RETENTION_DAYS') ?? 395,
    counterShards: reader.optional('AYUMI_COUNTER_SHARDS') ?? 4,
    liveFeed: reader.optional('AYUMI_LIVE_FEED') ?? true,
    piiKeys: reader.optional('AYUMI_PII_KEYS') ?? [],
    piiPlainKeys: reader.optional('AYUMI_PII_PLAIN_KEYS') ?? [],
    urlQueryAllowlist: reader.optional('AYUMI_URL_QUERY_ALLOWLIST') ?? [...DEFAULT_QUERY_ALLOWLIST],
    urlPathRedact: reader.optional('AYUMI_URL_PATH_REDACT') ?? [],
    assetOrigins: reader.optional('AYUMI_ASSET_ORIGINS') ?? [],
    linkSchemes: reader.optional('AYUMI_LINK_SCHEMES') ?? [],
    allowHttpLinks: reader.optional('AYUMI_ALLOW_HTTP_LINKS') ?? false,
    logLevel: reader.optional('AYUMI_LOG_LEVEL') ?? 'info',
    imageTotalBytes: (reader.optional('AYUMI_IMAGE_TOTAL_MB') ?? DEFAULT_IMAGE_TOTAL_MB) * MEBIBYTE,
  }
  const exportConfig = readExport(reader, optional.eventRetentionDays)
  const secrets = readSecrets(reader, secretsProvider)

  if (
    reader.violations.length > 0 ||
    env === undefined ||
    envKind === undefined ||
    cloud === undefined ||
    publicUrl === undefined ||
    storage === undefined ||
    objectStorage === undefined ||
    edge === undefined
  ) {
    return { ok: false, violations: Object.freeze([...reader.violations]) }
  }

  const loopback = LOOPBACK_HOSTS.includes(new URL(publicUrl).hostname)
  const config: Config = deepFreeze({
    ...optional,
    env,
    envKind,
    cloud,
    publicUrl,
    secureTransport: publicUrl.startsWith('https://'),
    loopback,
    localRelaxations: cloud === 'local' && loopback,
    host: optional.host ?? (cloud === 'local' ? '127.0.0.1' : '0.0.0.0'),
    storage,
    objectStorage,
    edge,
    secretsProvider,
    secretsPrefix,
    staticDir,
    webManifestPath: manifest ?? (staticDir === null ? null : join(staticDir, WEB_MANIFEST_FILE)),
    push,
    export: exportConfig,
  })
  environmentSecrets.set(config, secrets)
  return { ok: true, config }
}

export function loadConfig(variables: EnvironmentVariables): Config {
  const result = parseConfig(variables)
  if (!result.ok) throw new ConfigError(result.violations)
  return result.config
}

export type ExportStorageConfig = Exclude<ObjectStorageConfig, { readonly kind: 'none' }>

export interface ExportWorkerConfig {
  readonly enabled: boolean
  readonly cloud: Cloud
  readonly region: string | null
  readonly storage: StorageConfig
  readonly exportStorage: ExportStorageConfig | null
  readonly readBytesPerSecond: number
  readonly eventRetentionDays: number
  readonly logLevel: LogLevel
}

export type ExportWorkerConfigResult =
  | { readonly ok: true; readonly config: ExportWorkerConfig }
  | { readonly ok: false; readonly violations: readonly ConfigViolation[] }

function readExportStorage(reader: Reader): ExportStorageConfig | undefined {
  const kind = reader.required('AYUMI_EXPORT_STORAGE')
  if (kind === undefined) return undefined
  if (kind === 'memory') return { kind }
  if (kind === 'directory') {
    const path = reader.required('AYUMI_EXPORT_DIR')
    return path === undefined ? undefined : { kind, path }
  }
  if (kind === 's3' || kind === 'gcs') {
    const bucket = reader.required(kind === 's3' ? 'AYUMI_EXPORT_S3_BUCKET' : 'AYUMI_EXPORT_GCS_BUCKET')
    return bucket === undefined ? undefined : { kind, bucket }
  }
  const endpoint = reader.required('AYUMI_BLOB_ENDPOINT')
  const container = reader.required('AYUMI_EXPORT_BLOB_CONTAINER')
  if (endpoint === undefined || container === undefined) return undefined
  return { kind, endpoint, container }
}

// §18.2, SEC-87: the export worker reads no secret, so a secret given to it is a mistake of the deployment.
function refuseSecrets(reader: Reader): void {
  for (const variable of Object.values(SECRET_VARIABLES)) {
    if (reader.text(variable) !== undefined) {
      reader.report(variable, 'conflict', 'is a secret, and the export worker reads no secret')
    }
  }
}

function refuseLocalDrivers(
  reader: Reader,
  cloud: Cloud,
  storage: StorageConfig,
  exportStorage: ExportStorageConfig | null,
): void {
  if (cloud === 'local') return
  if (storage.kind === 'memory' || storage.kind === 'sqlite') {
    reader.report(
      'AYUMI_STORAGE',
      'insecure',
      'must be the database of the cloud outside a local environment',
    )
  }
  if (exportStorage?.kind === 'memory' || exportStorage?.kind === 'directory') {
    reader.report(
      'AYUMI_EXPORT_STORAGE',
      'insecure',
      'must be the object store of the cloud outside a local environment',
    )
  }
}

export function parseExportWorkerConfig(variables: EnvironmentVariables): ExportWorkerConfigResult {
  const reader = new Reader(variables)
  reader.unknownVariables()
  refuseSecrets(reader)
  const cloud = reader.required('AYUMI_CLOUD')
  const storage = readStorage(reader)
  const enabled = reader.optional('AYUMI_EXPORT') ?? false
  const exportStorage = enabled ? readExportStorage(reader) : null
  const settings = {
    region: reader.optional('AYUMI_REGION') ?? null,
    readBytesPerSecond:
      reader.optional('AYUMI_EXPORT_READ_BYTES_PER_SECOND') ?? EXPORT_DEFAULTS.readBytesPerSecond,
    eventRetentionDays: reader.optional('AYUMI_EVENT_RETENTION_DAYS') ?? 180,
    logLevel: reader.optional('AYUMI_LOG_LEVEL') ?? 'info',
  }
  if (cloud !== undefined && storage !== undefined && exportStorage !== undefined) {
    refuseLocalDrivers(reader, cloud, storage, exportStorage)
  }
  if (
    reader.violations.length > 0 ||
    cloud === undefined ||
    storage === undefined ||
    exportStorage === undefined
  ) {
    return { ok: false, violations: Object.freeze([...reader.violations]) }
  }
  return { ok: true, config: deepFreeze({ ...settings, enabled, cloud, storage, exportStorage }) }
}

export function loadExportWorkerConfig(variables: EnvironmentVariables): ExportWorkerConfig {
  const result = parseExportWorkerConfig(variables)
  if (!result.ok) throw new ConfigError(result.violations)
  return result.config
}
