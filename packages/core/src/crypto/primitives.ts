import {
  type Bytes,
  base64Decode,
  base64UrlEncode,
  concatBytes,
  constantTimeEqual,
  hexEncode,
  utf8Encode,
} from '../conventions/index.js'
import { CryptoInputError, SecretFormatError } from './errors.js'

export const MIN_SECRET_BYTES = 32
export const AES_GCM_NONCE_BYTES = 12
const MAX_SECRET_UNITS = 1024
const MAX_HKDF_BYTES = 255 * 32
const GCM_TAG_BITS = 128

function subtle(): SubtleCrypto {
  return globalThis.crypto.subtle
}

function toBytes(data: string | Uint8Array): Bytes {
  return typeof data === 'string' ? utf8Encode(data) : new Uint8Array(data)
}

export function decodeSecret(secret: string): Bytes {
  if (typeof secret !== 'string' || secret.length > MAX_SECRET_UNITS) throw new SecretFormatError()
  const bytes = base64Decode(secret)
  if (bytes === null || bytes.length < MIN_SECRET_BYTES) throw new SecretFormatError()
  return bytes
}

export async function sha256(data: string | Uint8Array): Promise<Bytes> {
  return new Uint8Array(await subtle().digest('SHA-256', toBytes(data)))
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  return hexEncode(await sha256(data))
}

export async function importHmacKey(keyBytes: Uint8Array): Promise<CryptoKey> {
  return subtle().importKey('raw', toBytes(keyBytes), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}

export async function importAesKey(keyBytes: Uint8Array): Promise<CryptoKey> {
  return subtle().importKey('raw', toBytes(keyBytes), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export async function importSecretKey(secret: string): Promise<CryptoKey> {
  return importHmacKey(decodeSecret(secret))
}

export async function hmacSha256(key: CryptoKey, data: string | Uint8Array): Promise<Bytes> {
  return new Uint8Array(await subtle().sign('HMAC', key, toBytes(data)))
}

export async function keyedHash(key: CryptoKey, text: string): Promise<string> {
  return base64UrlEncode(await hmacSha256(key, text))
}

export async function verifyKeyedHash(key: CryptoKey, text: string, expected: string): Promise<boolean> {
  const actual = await keyedHash(key, text)
  return typeof expected === 'string' && constantTimeEqual(actual, expected)
}

export async function hkdfSha256(
  inputKeyMaterial: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Bytes> {
  if (!Number.isInteger(length) || length < 1 || length > MAX_HKDF_BYTES) {
    throw new CryptoInputError('invalid_length')
  }
  const material = await subtle().importKey('raw', toBytes(inputKeyMaterial), 'HKDF', false, ['deriveBits'])
  const parameters = { name: 'HKDF', hash: 'SHA-256', salt: toBytes(salt), info: toBytes(info) }
  return new Uint8Array(await subtle().deriveBits(parameters, material, length * 8))
}

export async function aesGcmSeal(
  key: CryptoKey,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  associatedData: Uint8Array,
): Promise<Bytes> {
  if (nonce.length !== AES_GCM_NONCE_BYTES) throw new CryptoInputError('invalid_nonce')
  const parameters = {
    name: 'AES-GCM',
    iv: toBytes(nonce),
    additionalData: toBytes(associatedData),
    tagLength: GCM_TAG_BITS,
  }
  const sealed = new Uint8Array(await subtle().encrypt(parameters, key, toBytes(plaintext)))
  return concatBytes(nonce, sealed)
}

export async function aesGcmOpen(
  key: CryptoKey,
  sealed: Uint8Array,
  associatedData: Uint8Array,
): Promise<Bytes | null> {
  if (sealed.length < AES_GCM_NONCE_BYTES + GCM_TAG_BITS / 8) return null
  const parameters = {
    name: 'AES-GCM',
    iv: toBytes(sealed.subarray(0, AES_GCM_NONCE_BYTES)),
    additionalData: toBytes(associatedData),
    tagLength: GCM_TAG_BITS,
  }
  try {
    return new Uint8Array(
      await subtle().decrypt(parameters, key, toBytes(sealed.subarray(AES_GCM_NONCE_BYTES))),
    )
  } catch {
    return null
  }
}
