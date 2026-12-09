import { base64Decode, isPlainRecord } from '@ayumi-cx/core'
import type { Client, Cloud, Platform } from '@ayumi-cx/core'
import {
  DEFAULT_SECRET_VERSIONS,
  DEFAULT_TUNING,
  MAX_SECRET_VERSION,
  PLATFORM_ORDER,
  SECRET_VERSION_NAMES,
  defaultPushTickMinutes,
  platformsOf,
} from './model.js'
import type {
  Answers,
  ClientKeys,
  EnvironmentRecord,
  SecretVersionName,
  SecretVersions,
  StoredSecrets,
  Tuning,
} from './model.js'
import {
  checkAddressRanges,
  checkApproval,
  checkCertificateArn,
  checkWafPolicyId,
  checkClients,
  checkCloud,
  checkDomain,
  checkDomainList,
  checkEmail,
  checkEnv,
  checkFcmProject,
  checkGcpProject,
  checkIdentityVerification,
  checkInteger,
  checkKind,
  checkLinkSchemes,
  checkMfa,
  checkOidcClientId,
  checkOidcClientSecret,
  checkOidcIssuer,
  checkOnOff,
  checkOrigins,
  checkPathPatterns,
  checkProject,
  checkPropertyKeys,
  checkPublicUrl,
  checkQueryNames,
  checkRegion,
  checkSubscription,
  checkTimezone,
  checkTokenAudience,
  checkWifAudience,
  checkWifServiceAccount,
  localRelaxed,
} from './validate.js'
import type { Checked } from './validate.js'

export const RECORD_VERSION = 1
export const MAX_RECORD_BYTES = 1_048_576
export const MAX_ENV_FILE_BYTES = 65_536

export class RecordError extends Error {
  override readonly name = 'RecordError'
  readonly field: string

  constructor(field: string) {
    super(`ayumi.json: ${field}`)
    this.field = field
  }
}

const CLIENT_KEY = /^ck_(web|ios|android)_[0-9a-f]{32}$/
const RETIRED_CLIENT_KEY = /^ck_flutter_[0-9a-f]{32}$/
const SHA256_HEX = /^[0-9a-f]{64}$/
const FILE_KEY = /^(?:clients\/(?:web|ios|android|flutter)\/[A-Za-z_.]{1,32}|[a-z]{3,5}\.tfvars)$/

const ANSWER_FIELDS = [
  'cloud',
  'env',
  'kind',
  'project',
  'region',
  'clients',
  'allowedOrigins',
  'linkSchemes',
  'assetOrigins',
  'timezone',
  'adminEmail',
  'mfa',
  'approval',
  'identityVerification',
  'adminAllowedAddresses',
  'edge',
  'gcpProject',
  'azureSubscription',
  'domain',
  'certificateArn',
  'wafPolicyId',
  'publicUrl',
  'recoveryOwnerEmail',
  'oidcIssuer',
  'oidcClientId',
  'oidcAllowedDomains',
  'passwordSignIn',
  'pushFcmProject',
  'pushWifAudience',
  'pushWifServiceAccount',
  'pushAzureTokenAudience',
] as const

const TUNING_FIELDS = [
  'eventRetentionDays',
  'profileRetentionDays',
  'counterShards',
  'liveFeed',
  'piiKeys',
  'piiPlainKeys',
  'urlQueryAllowlist',
  'urlPathRedact',
  'uploadedImageTotalMb',
  'pushMaxDevices',
  'pushDailyLimit',
  'pushTickMinutes',
  'pushConcurrency',
] as const

const RECORD_FIELDS: ReadonlySet<string> = new Set([
  'version',
  ...ANSWER_FIELDS,
  ...TUNING_FIELDS,
  'clientKeys',
  'secretVersions',
  'files',
])

function take<T>(field: string, checked: Checked<T>): T {
  if (!checked.ok) throw new RecordError(field)
  return checked.value
}

function text(source: Readonly<Record<string, unknown>>, field: string): string {
  const value = source[field]
  if (typeof value !== 'string') throw new RecordError(field)
  return value
}

function nullableText(source: Readonly<Record<string, unknown>>, field: string): string | null {
  const value = source[field]
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new RecordError(field)
  return value
}

function textList(source: Readonly<Record<string, unknown>>, field: string): string[] {
  const value = source[field]
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 200) throw new RecordError(field)
  return value.map((entry) => {
    if (typeof entry !== 'string') throw new RecordError(field)
    return entry
  })
}

function nullable<T>(
  source: Readonly<Record<string, unknown>>,
  field: string,
  check: (value: string) => Checked<T>,
): T | null {
  const value = nullableText(source, field)
  return value === null ? null : take(field, check(value))
}

type PushFields = Pick<
  Answers,
  'pushFcmProject' | 'pushWifAudience' | 'pushWifServiceAccount' | 'pushAzureTokenAudience'
>

function readPush(source: Readonly<Record<string, unknown>>, cloud: Cloud): PushFields {
  const push: PushFields = {
    pushFcmProject: nullable(source, 'pushFcmProject', checkFcmProject),
    pushWifAudience: nullable(source, 'pushWifAudience', checkWifAudience),
    pushWifServiceAccount: nullable(source, 'pushWifServiceAccount', checkWifServiceAccount),
    pushAzureTokenAudience: nullable(source, 'pushAzureTokenAudience', checkTokenAudience),
  }
  const federated = cloud === 'aws' || cloud === 'azure'
  const detailed = push.pushWifAudience !== null || push.pushWifServiceAccount !== null
  if (push.pushFcmProject === null && (detailed || push.pushAzureTokenAudience !== null)) {
    throw new RecordError('pushFcmProject')
  }
  if (!federated && detailed) throw new RecordError('pushWifAudience')
  const azurePush = cloud === 'azure' && push.pushFcmProject !== null
  if (azurePush !== (push.pushAzureTokenAudience !== null)) throw new RecordError('pushAzureTokenAudience')
  return push
}

function readAnswers(source: Readonly<Record<string, unknown>>): Answers {
  const cloud = take('cloud', checkCloud(text(source, 'cloud')))
  const local = cloud === 'local'
  const publicUrl = nullable(source, 'publicUrl', (value) => checkPublicUrl(value, cloud))
  const relaxed = localRelaxed(cloud, publicUrl)
  return {
    cloud,
    env: take('env', checkEnv(text(source, 'env'))),
    kind: take('kind', checkKind(text(source, 'kind'))),
    project: take('project', checkProject(text(source, 'project'))),
    region: local
      ? nullable(source, 'region', (value) => checkRegion(cloud, value))
      : take('region', checkRegion(cloud, text(source, 'region'))),
    clients: take('clients', checkClients(textList(source, 'clients').join(','))),
    allowedOrigins: take('allowedOrigins', checkOrigins(textList(source, 'allowedOrigins'), relaxed)),
    linkSchemes: take('linkSchemes', checkLinkSchemes(textList(source, 'linkSchemes'))),
    assetOrigins: take('assetOrigins', checkOrigins(textList(source, 'assetOrigins'), relaxed)),
    timezone: take('timezone', checkTimezone(text(source, 'timezone'))),
    adminEmail: take('adminEmail', checkEmail(text(source, 'adminEmail'))),
    mfa: take('mfa', checkMfa(text(source, 'mfa'))),
    approval: take('approval', checkApproval(text(source, 'approval'))),
    identityVerification: take(
      'identityVerification',
      checkIdentityVerification(text(source, 'identityVerification')),
    ),
    adminAllowedAddresses: take(
      'adminAllowedAddresses',
      checkAddressRanges(textList(source, 'adminAllowedAddresses')),
    ),
    edge: nullable(source, 'edge', checkOnOff),
    gcpProject: nullable(source, 'gcpProject', checkGcpProject),
    azureSubscription: nullable(source, 'azureSubscription', checkSubscription),
    domain: nullable(source, 'domain', checkDomain),
    certificateArn: nullable(source, 'certificateArn', checkCertificateArn),
    wafPolicyId: nullable(source, 'wafPolicyId', (value) => checkWafPolicyId(value, cloud)),
    publicUrl,
    recoveryOwnerEmail: nullable(source, 'recoveryOwnerEmail', checkEmail),
    oidcIssuer: nullable(source, 'oidcIssuer', (value) => checkOidcIssuer(value, cloud)),
    oidcClientId: nullable(source, 'oidcClientId', checkOidcClientId),
    oidcAllowedDomains: take(
      'oidcAllowedDomains',
      checkDomainList(textList(source, 'oidcAllowedDomains').join(',')),
    ),
    passwordSignIn:
      source.passwordSignIn === undefined
        ? 'on'
        : take('passwordSignIn', checkOnOff(text(source, 'passwordSignIn'))),
    ...readPush(source, cloud),
  }
}

function optionalInteger(
  source: Readonly<Record<string, unknown>>,
  field: string,
  fallback: number,
  min: number,
  max: number,
): number {
  return source[field] === undefined ? fallback : take(field, checkInteger(source[field], min, max))
}

function readTuning(source: Readonly<Record<string, unknown>>, cloud: Cloud): Tuning {
  return {
    eventRetentionDays: take('eventRetentionDays', checkInteger(source.eventRetentionDays, 1, 3650)),
    profileRetentionDays: take('profileRetentionDays', checkInteger(source.profileRetentionDays, 30, 3650)),
    counterShards: take('counterShards', checkInteger(source.counterShards, 1, 16)),
    liveFeed: take('liveFeed', checkOnOff(text(source, 'liveFeed'))),
    piiKeys: take('piiKeys', checkPropertyKeys(textList(source, 'piiKeys'))),
    piiPlainKeys: take('piiPlainKeys', checkPropertyKeys(textList(source, 'piiPlainKeys'))),
    urlQueryAllowlist: take('urlQueryAllowlist', checkQueryNames(textList(source, 'urlQueryAllowlist'))),
    urlPathRedact: take('urlPathRedact', checkPathPatterns(textList(source, 'urlPathRedact'))),
    uploadedImageTotalMb:
      source.uploadedImageTotalMb === undefined
        ? DEFAULT_TUNING.uploadedImageTotalMb
        : take('uploadedImageTotalMb', checkInteger(source.uploadedImageTotalMb, 0, 1000)),
    pushMaxDevices: optionalInteger(source, 'pushMaxDevices', DEFAULT_TUNING.pushMaxDevices, 1, 1_000_000),
    pushDailyLimit: optionalInteger(source, 'pushDailyLimit', DEFAULT_TUNING.pushDailyLimit, 0, 1_000_000),
    pushTickMinutes: optionalInteger(source, 'pushTickMinutes', defaultPushTickMinutes(cloud), 1, 15),
    pushConcurrency: optionalInteger(source, 'pushConcurrency', DEFAULT_TUNING.pushConcurrency, 1, 50),
  }
}

function isRetiredClientKey(name: string, key: unknown): boolean {
  if (name !== 'flutter') return false
  if (typeof key !== 'string' || !RETIRED_CLIENT_KEY.test(key)) throw new RecordError('clientKeys.flutter')
  return true
}

function readClientKeys(value: unknown, clients: readonly Client[]): ClientKeys {
  if (!isPlainRecord(value)) throw new RecordError('clientKeys')
  const needed = platformsOf(clients)
  const keys: Partial<Record<Platform, string>> = {}
  for (const name of Object.keys(value)) {
    const key = value[name]
    if (isRetiredClientKey(name, key)) continue
    const platform = PLATFORM_ORDER.find((candidate) => candidate === name)
    if (platform === undefined || typeof key !== 'string') throw new RecordError('clientKeys')
    const match = CLIENT_KEY.exec(key)
    if (match?.[1] !== platform) throw new RecordError(`clientKeys.${platform}`)
    if (needed.includes(platform)) keys[platform] = key
  }
  return keys
}

function secretVersionName(name: string): SecretVersionName | undefined {
  return SECRET_VERSION_NAMES.find((candidate) => candidate === name)
}

function isSecretVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_SECRET_VERSION
}

function readSecretVersions(value: unknown): SecretVersions {
  if (value === undefined) return DEFAULT_SECRET_VERSIONS
  if (!isPlainRecord(value)) throw new RecordError('secretVersions')
  const versions: Record<SecretVersionName, number> = { ...DEFAULT_SECRET_VERSIONS }
  for (const name of Object.keys(value)) {
    const known = secretVersionName(name)
    const version = value[name]
    if (known === undefined || !isSecretVersion(version)) throw new RecordError('secretVersions')
    versions[known] = version
  }
  return versions
}

const TFVARS_MAP_START = /^secret_versions\s*=\s*\{\s*$/
const TFVARS_MAP_ENTRY = /^\s*([a-z_]{1,32})\s*=\s*([0-9]{1,7})\s*$/

export function readTfvarsSecretVersions(content: string): Partial<Record<SecretVersionName, number>> {
  const versions: Partial<Record<SecretVersionName, number>> = {}
  const lines = content.split('\n')
  const start = lines.findIndex((line) => TFVARS_MAP_START.test(line))
  if (start < 0) return versions
  for (const line of lines.slice(start + 1)) {
    const match = TFVARS_MAP_ENTRY.exec(line)
    if (match === null) break
    const name = secretVersionName(match[1] ?? '')
    const version = Number(match[2])
    if (name !== undefined && isSecretVersion(version)) versions[name] = version
  }
  return versions
}

function readFiles(value: unknown): Record<string, string> {
  const files: Record<string, string> = Object.create(null) as Record<string, string>
  if (value === undefined) return files
  if (!isPlainRecord(value)) throw new RecordError('files')
  for (const name of Object.keys(value)) {
    const digest = value[name]
    if (!FILE_KEY.test(name) || typeof digest !== 'string' || !SHA256_HEX.test(digest)) {
      throw new RecordError('files')
    }
    files[name] = digest
  }
  return files
}

export function parseRecord(content: string, env: string): EnvironmentRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new RecordError('json')
  }
  if (!isPlainRecord(parsed)) throw new RecordError('json')
  for (const key of Object.keys(parsed)) {
    if (!RECORD_FIELDS.has(key)) throw new RecordError(key.slice(0, 40))
  }
  if (parsed.version !== RECORD_VERSION) throw new RecordError('version')
  const answers = readAnswers(parsed)
  if (answers.env !== env) throw new RecordError('env')
  return {
    answers,
    tuning: readTuning(parsed, answers.cloud),
    clientKeys: readClientKeys(parsed.clientKeys ?? {}, answers.clients),
    secretVersions: readSecretVersions(parsed.secretVersions),
    files: readFiles(parsed.files),
  }
}

export function renderRecord(record: EnvironmentRecord): string {
  const files: Record<string, string> = {}
  for (const name of Object.keys(record.files).sort()) files[name] = record.files[name] ?? ''
  const clientKeys: Record<string, string> = {}
  for (const platform of PLATFORM_ORDER) {
    const key = record.clientKeys[platform]
    if (key !== undefined) clientKeys[platform] = key
  }
  const document = {
    version: RECORD_VERSION,
    ...record.answers,
    ...record.tuning,
    clientKeys,
    secretVersions: record.secretVersions,
    files,
  }
  return `${JSON.stringify(document, null, 2)}\n`
}

const ENV_LINE = /^([A-Za-z_][A-Za-z0-9_]{0,63})='([^'\r\n]*)'$/
const LOCAL_SECRET_NAMES = {
  AYUMI_MASTER_SECRET: 'master',
  AYUMI_TOKEN_SECRET: 'token',
  AYUMI_IDENTITY_SECRET: 'identity',
} as const

export function firstUnreadableLine(content: string): number | null {
  const lines = content.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (line.trim() === '' || line.startsWith('#')) continue
    if (!ENV_LINE.test(line)) return index + 1
  }
  return null
}

export function parseEnvFile(content: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const line of content.split('\n')) {
    const match = ENV_LINE.exec(line)
    const name = match?.[1]
    const value = match?.[2]
    if (name !== undefined && value !== undefined) values.set(name, value)
  }
  return values
}

export function isSecretValue(text: string): boolean {
  const parts = text.split(',')
  if (parts.length > 2) return false
  return parts.every((part) => {
    if (part.length < 44 || part.length > 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(part)) return false
    const bytes = base64Decode(part)
    return bytes !== null && bytes.byteLength >= 32
  })
}

export function readStoredSecrets(
  values: ReadonlyMap<string, string>,
  local: boolean,
  isHash: (value: string) => boolean,
): StoredSecrets {
  const adminName = local ? 'AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH' : 'TF_VAR_admin_password_hash'
  const clientSecretName = local ? 'AYUMI_OIDC_CLIENT_SECRET' : 'TF_VAR_oidc_client_secret'
  const clientSecretValue = values.get(clientSecretName)
  const clientSecret =
    clientSecretValue !== undefined && checkOidcClientSecret(clientSecretValue).ok ? clientSecretValue : null
  const recoveryName = local ? 'AYUMI_RECOVERY_PASSWORD_HASH' : 'TF_VAR_recovery_password_hash'
  const hash = (name: string): string | null => {
    const value = values.get(name)
    return value !== undefined && isHash(value) ? value : null
  }
  const secrets: { master?: string; token?: string; identity?: string } = {}
  const invalid: string[] = []
  for (const name of [adminName, recoveryName]) {
    if (values.has(name) && hash(name) === null) invalid.push(name)
  }
  if (clientSecretValue !== undefined && clientSecret === null) invalid.push(clientSecretName)
  if (local) {
    for (const [name, field] of Object.entries(LOCAL_SECRET_NAMES)) {
      const value = values.get(name)
      if (value === undefined) continue
      if (isSecretValue(value)) secrets[field] = value
      else invalid.push(name)
    }
  }
  return {
    invalid,
    adminPasswordHash: hash(adminName),
    recoveryPasswordHash: hash(recoveryName),
    oidcClientSecret: clientSecret,
    local: secrets,
    names: [...values.keys()],
  }
}

function isWritableEnvValue(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index)
    if (unit < 0x20 || unit === 0x7f || unit === 0x27 || unit === 0x5c) return false
  }
  return true
}

export function renderEnvFile(entries: readonly (readonly [string, string])[]): string {
  const lines = entries.map(([name, value]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) || !isWritableEnvValue(value)) {
      throw new TypeError(`the value of ${name} cannot be written safely`)
    }
    return `${name}='${value}'`
  })
  return `${lines.join('\n')}\n`
}
