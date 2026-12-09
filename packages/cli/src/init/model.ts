import type { Client, Cloud, EnvKind, Platform } from '@ayumi-cx/core'

export type OnOff = 'on' | 'off'
export type MfaMode = 'required' | 'optional'
export type ApprovalSetting = 'required' | 'off'
export type IdentityVerification = 'required' | 'unverified'

export const CLOUDS: readonly Cloud[] = ['aws', 'gcp', 'azure', 'local']
export const ENV_KINDS: readonly EnvKind[] = ['production', 'staging', 'test', 'development']
export const CLIENT_ORDER: readonly Client[] = ['web', 'ios', 'android', 'flutter']
export const PLATFORM_ORDER: readonly Platform[] = ['web', 'ios', 'android']
export const APP_CLIENTS: readonly Client[] = ['ios', 'android', 'flutter']
const PLATFORMS_OF_CLIENT: Readonly<Record<Client, readonly Platform[]>> = {
  web: ['web'],
  ios: ['ios'],
  android: ['android'],
  flutter: ['ios', 'android'],
}
export const DEFAULT_PROJECT = 'ayumi'
export const LOCAL_PUBLIC_URL = 'http://localhost:8787'
export const DEFAULT_QUERY_ALLOWLIST: readonly string[] = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
]

export const DEFAULT_REGIONS: Readonly<Record<Exclude<Cloud, 'local'>, string>> = {
  aws: 'ap-northeast-1',
  gcp: 'asia-northeast1',
  azure: 'japaneast',
}

export interface Answers {
  readonly cloud: Cloud
  readonly env: string
  readonly kind: EnvKind
  readonly project: string
  readonly region: string | null
  readonly clients: readonly Client[]
  readonly allowedOrigins: readonly string[]
  readonly linkSchemes: readonly string[]
  readonly assetOrigins: readonly string[]
  readonly timezone: string
  readonly adminEmail: string
  readonly mfa: MfaMode
  readonly approval: ApprovalSetting
  readonly identityVerification: IdentityVerification
  readonly adminAllowedAddresses: readonly string[]
  readonly edge: OnOff | null
  readonly gcpProject: string | null
  readonly azureSubscription: string | null
  readonly domain: string | null
  readonly certificateArn: string | null
  readonly wafPolicyId: string | null
  readonly publicUrl: string | null
  readonly recoveryOwnerEmail: string | null
  readonly oidcIssuer: string | null
  readonly oidcClientId: string | null
  readonly oidcAllowedDomains: readonly string[]
  readonly passwordSignIn: OnOff
  readonly pushFcmProject: string | null
  readonly pushWifAudience: string | null
  readonly pushWifServiceAccount: string | null
  readonly pushAzureTokenAudience: string | null
}

export interface Tuning {
  readonly eventRetentionDays: number
  readonly profileRetentionDays: number
  readonly counterShards: number
  readonly liveFeed: OnOff
  readonly piiKeys: readonly string[]
  readonly piiPlainKeys: readonly string[]
  readonly urlQueryAllowlist: readonly string[]
  readonly urlPathRedact: readonly string[]
  readonly uploadedImageTotalMb: number
  readonly pushMaxDevices: number
  readonly pushDailyLimit: number
  readonly pushTickMinutes: number
  readonly pushConcurrency: number
}

export const DEFAULT_TUNING: Tuning = {
  eventRetentionDays: 180,
  profileRetentionDays: 395,
  counterShards: 4,
  liveFeed: 'on',
  piiKeys: [],
  piiPlainKeys: [],
  urlQueryAllowlist: DEFAULT_QUERY_ALLOWLIST,
  urlPathRedact: [],
  uploadedImageTotalMb: 100,
  pushMaxDevices: 200_000,
  pushDailyLimit: 50_000,
  pushTickMinutes: 1,
  pushConcurrency: 20,
}

export function defaultPushTickMinutes(cloud: Cloud): number {
  return cloud === 'azure' ? 5 : DEFAULT_TUNING.pushTickMinutes
}

export function defaultTuning(cloud: Cloud): Tuning {
  return { ...DEFAULT_TUNING, pushTickMinutes: defaultPushTickMinutes(cloud) }
}

export function defaultPushTokenAudience(project: string, env: string): string {
  return `api://${project}-${env}-push`
}

export type ClientKeys = Readonly<Partial<Record<Platform, string>>>

export const SECRET_VERSION_NAMES = [
  'token',
  'identity',
  'edge',
  'admin_password',
  'recovery_password',
  'oidc_client_secret',
] as const
export type SecretVersionName = (typeof SECRET_VERSION_NAMES)[number]
export type SecretVersions = Readonly<Record<SecretVersionName, number>>
export const MAX_SECRET_VERSION = 1_000_000
export const DEFAULT_SECRET_VERSIONS: SecretVersions = {
  token: 1,
  identity: 1,
  edge: 1,
  admin_password: 1,
  recovery_password: 1,
  oidc_client_secret: 1,
}

export interface EnvironmentRecord {
  readonly answers: Answers
  readonly tuning: Tuning
  readonly clientKeys: ClientKeys
  readonly secretVersions: SecretVersions
  readonly files: Readonly<Record<string, string>>
}

export interface LocalSecrets {
  readonly master: string
  readonly token: string
  readonly identity: string
}

export interface StoredSecrets {
  readonly adminPasswordHash: string | null
  readonly recoveryPasswordHash: string | null
  readonly oidcClientSecret: string | null
  readonly local: Partial<LocalSecrets>
  readonly names: readonly string[]
  readonly invalid: readonly string[]
}

export function suggestKind(env: string): EnvKind {
  if (env.startsWith('prod')) return 'production'
  if (env.startsWith('stg') || env.startsWith('stag') || env === 'uat') return 'staging'
  if (env.startsWith('test') || env === 'qa') return 'test'
  return 'development'
}

export function defaultRegion(cloud: Cloud): string | null {
  return cloud === 'local' ? null : DEFAULT_REGIONS[cloud]
}

export function defaultMfa(cloud: Cloud): MfaMode {
  return cloud === 'local' ? 'optional' : 'required'
}

export function defaultApproval(cloud: Cloud): ApprovalSetting {
  return cloud === 'local' ? 'off' : 'required'
}

export function defaultEdge(cloud: Cloud, kind: EnvKind): OnOff | null {
  if (cloud !== 'gcp' && cloud !== 'azure') return null
  return kind === 'production' ? 'on' : 'off'
}

export function hasAppClient(clients: readonly Client[]): boolean {
  return clients.some((client) => APP_CLIENTS.includes(client))
}

export function platformsOf(clients: readonly Client[]): Platform[] {
  return PLATFORM_ORDER.filter((platform) =>
    clients.some((client) => PLATFORMS_OF_CLIENT[client].includes(platform)),
  )
}

export function environmentDirectory(env: string): string {
  return `environments/${env}`
}

export function envFileName(env: string): string {
  return `.env.${env}`
}
