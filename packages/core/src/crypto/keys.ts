import { utf8Encode } from '../conventions/index.js'
import { ENVIRONMENT_PATTERN, MAX_ENVIRONMENT_UNITS } from '../model/limits.js'
import { CryptoInputError } from './errors.js'
import { decodeSecret, hkdfSha256, importAesKey, importHmacKey } from './primitives.js'

const KEY_BYTES = 32

export interface DerivedKeys {
  readonly user: CryptoKey
  readonly property: CryptoKey
  readonly assign: CryptoKey
  readonly field: CryptoKey
  readonly csrf: CryptoKey
  readonly throttle: CryptoKey
  readonly audit: CryptoKey
  readonly auditTarget: CryptoKey
  readonly handle: CryptoKey
  readonly meta: CryptoKey
  readonly sso: CryptoKey
  readonly pushField: CryptoKey
  readonly pushIndex: CryptoKey
  readonly pushReceipt: CryptoKey
  readonly export: CryptoKey
}

export type KeyPurpose =
  | 'user'
  | 'property'
  | 'assign'
  | 'field'
  | 'csrf'
  | 'throttle'
  | 'audit'
  | 'audit-target'
  | 'handle'
  | 'meta'
  | 'sso'
  | 'push-field'
  | 'push-index'
  | 'push-receipt'
  | 'export'
  | 'token'

export function isEnvironmentName(environment: unknown): environment is string {
  return (
    typeof environment === 'string' &&
    environment.length <= MAX_ENVIRONMENT_UNITS &&
    ENVIRONMENT_PATTERN.test(environment)
  )
}

export function requireEnvironmentName(environment: unknown): string {
  if (!isEnvironmentName(environment)) throw new CryptoInputError('invalid_environment')
  return environment
}

async function deriveKeyBytes(secret: Uint8Array, environment: string, purpose: KeyPurpose) {
  return hkdfSha256(secret, utf8Encode(environment), utf8Encode(`ayumi/${purpose}/v1`), KEY_BYTES)
}

export async function deriveKeys(masterSecret: string, environment: string): Promise<DerivedKeys> {
  const secret = decodeSecret(masterSecret)
  const salt = requireEnvironmentName(environment)
  const hmac = async (purpose: KeyPurpose) => importHmacKey(await deriveKeyBytes(secret, salt, purpose))
  const aes = async (purpose: KeyPurpose) => importAesKey(await deriveKeyBytes(secret, salt, purpose))
  const [user, property, assign, field, csrf, throttle, audit, auditTarget, handle, meta, sso] =
    await Promise.all([
      hmac('user'),
      hmac('property'),
      hmac('assign'),
      aes('field'),
      hmac('csrf'),
      hmac('throttle'),
      hmac('audit'),
      hmac('audit-target'),
      aes('handle'),
      hmac('meta'),
      hmac('sso'),
    ])
  const [pushField, pushIndex, pushReceipt, exportKey] = await Promise.all([
    aes('push-field'),
    hmac('push-index'),
    hmac('push-receipt'),
    hmac('export'),
  ])
  return {
    user,
    property,
    assign,
    field,
    csrf,
    throttle,
    audit,
    auditTarget,
    handle,
    meta,
    sso,
    pushField,
    pushIndex,
    pushReceipt,
    export: exportKey,
  }
}

export async function deriveTokenKey(tokenSecret: string, environment: string): Promise<CryptoKey> {
  const secret = decodeSecret(tokenSecret)
  const salt = requireEnvironmentName(environment)
  return importHmacKey(await deriveKeyBytes(secret, salt, 'token'))
}
