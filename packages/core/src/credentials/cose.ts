import { base64UrlDecode, base64UrlEncode } from '../conventions/index.js'
import type { CborKey, CborMap, CborValue } from './cbor.js'

export const PASSKEY_ALGORITHMS = [-7, -8, -257] as const
export type PasskeyAlgorithm = (typeof PASSKEY_ALGORITHMS)[number]

export const MIN_RSA_MODULUS_BITS = 2048
export const MAX_RSA_MODULUS_BITS = 4096
const MAX_RSA_EXPONENT_BYTES = 8
const COORDINATE_BYTES = 32

const LABEL_KTY = 1
const LABEL_ALG = 3
const LABEL_CRV = -1
const LABEL_X = -2
const LABEL_Y = -3
const LABEL_N = -1
const LABEL_E = -2
const KTY_OKP = 1
const KTY_EC2 = 2
const KTY_RSA = 3
const CRV_P256 = 1
const CRV_ED25519 = 6

export type PasskeyPublicJwk =
  | { readonly kty: 'EC'; readonly crv: 'P-256'; readonly x: string; readonly y: string }
  | { readonly kty: 'OKP'; readonly crv: 'Ed25519'; readonly x: string }
  | { readonly kty: 'RSA'; readonly n: string; readonly e: string }

export interface PasskeyPublicKey {
  readonly alg: PasskeyAlgorithm
  readonly jwk: PasskeyPublicJwk
}

function hasExactLabels(map: CborMap, labels: readonly CborKey[]): boolean {
  return map.size === labels.length && labels.every((label) => map.has(label))
}

function bytesOf(value: CborValue | undefined, length?: number): Uint8Array | null {
  if (!(value instanceof Uint8Array)) return null
  return length === undefined || value.length === length ? value : null
}

function ec2Key(map: CborMap): PasskeyPublicKey | null {
  if (!hasExactLabels(map, [LABEL_KTY, LABEL_ALG, LABEL_CRV, LABEL_X, LABEL_Y])) return null
  if (map.get(LABEL_ALG) !== -7 || map.get(LABEL_CRV) !== CRV_P256) return null
  const x = bytesOf(map.get(LABEL_X), COORDINATE_BYTES)
  const y = bytesOf(map.get(LABEL_Y), COORDINATE_BYTES)
  if (x === null || y === null) return null
  return { alg: -7, jwk: { kty: 'EC', crv: 'P-256', x: base64UrlEncode(x), y: base64UrlEncode(y) } }
}

function okpKey(map: CborMap): PasskeyPublicKey | null {
  if (!hasExactLabels(map, [LABEL_KTY, LABEL_ALG, LABEL_CRV, LABEL_X])) return null
  if (map.get(LABEL_ALG) !== -8 || map.get(LABEL_CRV) !== CRV_ED25519) return null
  const x = bytesOf(map.get(LABEL_X), COORDINATE_BYTES)
  if (x === null) return null
  return { alg: -8, jwk: { kty: 'OKP', crv: 'Ed25519', x: base64UrlEncode(x) } }
}

export function rsaModulusBits(modulus: Uint8Array): number {
  const first = modulus[0] ?? 0
  return first === 0 ? 0 : (modulus.length - 1) * 8 + (32 - Math.clz32(first))
}

function rsaKey(map: CborMap): PasskeyPublicKey | null {
  if (!hasExactLabels(map, [LABEL_KTY, LABEL_ALG, LABEL_N, LABEL_E])) return null
  if (map.get(LABEL_ALG) !== -257) return null
  const n = bytesOf(map.get(LABEL_N))
  const e = bytesOf(map.get(LABEL_E))
  if (n === null || e === null) return null
  const bits = rsaModulusBits(n)
  if (bits < MIN_RSA_MODULUS_BITS || bits > MAX_RSA_MODULUS_BITS) return null
  if (e.length < 1 || e.length > MAX_RSA_EXPONENT_BYTES || e[0] === 0) return null
  return { alg: -257, jwk: { kty: 'RSA', n: base64UrlEncode(n), e: base64UrlEncode(e) } }
}

export function parseCoseKey(value: CborValue): PasskeyPublicKey | null {
  if (!(value instanceof Map)) return null
  const map: CborMap = value
  switch (map.get(LABEL_KTY)) {
    case KTY_EC2:
      return ec2Key(map)
    case KTY_OKP:
      return okpKey(map)
    case KTY_RSA:
      return rsaKey(map)
    default:
      return null
  }
}

function importParameters(alg: PasskeyAlgorithm): EcKeyImportParams | RsaHashedImportParams | Algorithm {
  if (alg === -7) return { name: 'ECDSA', namedCurve: 'P-256' }
  if (alg === -8) return { name: 'Ed25519' }
  return { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
}

function matchesAlgorithm(key: PasskeyPublicKey): boolean {
  const { alg, jwk } = key
  if (alg === -7) return jwk.kty === 'EC'
  if (alg === -8) return jwk.kty === 'OKP'
  return jwk.kty === 'RSA'
}

function wellFormedJwk(jwk: PasskeyPublicJwk): boolean {
  if (jwk.kty === 'RSA') {
    const n = base64UrlDecode(jwk.n)
    const e = base64UrlDecode(jwk.e)
    if (n === null || e === null) return false
    const bits = rsaModulusBits(n)
    return bits >= MIN_RSA_MODULUS_BITS && bits <= MAX_RSA_MODULUS_BITS && e.length >= 1 && e.length <= 8
  }
  const x = base64UrlDecode(jwk.x)
  if (x?.length !== COORDINATE_BYTES) return false
  return jwk.kty === 'OKP' || base64UrlDecode(jwk.y)?.length === COORDINATE_BYTES
}

export async function importPasskeyKey(key: PasskeyPublicKey): Promise<CryptoKey | null> {
  if (!matchesAlgorithm(key) || !wellFormedJwk(key.jwk)) return null
  try {
    return await globalThis.crypto.subtle.importKey(
      'jwk',
      { ...key.jwk, ext: true },
      importParameters(key.alg),
      false,
      ['verify'],
    )
  } catch {
    return null
  }
}
