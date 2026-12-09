import { base64UrlDecode, constantTimeEqual, emailSchema, utf8Decode, utf8Encode } from '@ayumi-cx/core'
import type { PublishedKey } from '../../kernel/ports/identity-issuer.js'

export const MAX_ID_TOKEN_UNITS = 16_384
export const ID_TOKEN_SKEW_MS = 60_000
export const ID_TOKEN_MAX_AGE_MS = 600_000
const MIN_RSA_MODULUS_BYTES = 256
const MAX_KEY_ID_UNITS = 256
const SEGMENT_PATTERN = /^[A-Za-z0-9_-]+$/
const ES256_SIGNATURE_BYTES = 64

type Algorithm = 'RS256' | 'ES256'
type JsonObject = Readonly<Record<string, unknown>>

export interface IdTokenExpectations {
  readonly issuer: string
  readonly clientId: string
  readonly nonce: string
  readonly nowMs: number
}

export type KeySource = (refresh: boolean) => Promise<readonly PublishedKey[]>

export type IdTokenResult =
  { readonly ok: true; readonly email: string } | { readonly ok: false; readonly reason: string }

function refuse(reason: string): IdTokenResult {
  return { ok: false, reason }
}

function field(object: JsonObject, name: string): unknown {
  return Object.hasOwn(object, name) ? object[name] : undefined
}

function decodeObject(segment: string): JsonObject | null {
  const bytes = base64UrlDecode(segment)
  const text = bytes === null ? null : utf8Decode(bytes)
  if (text === null) return null
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonObject) : null
  } catch {
    return null
  }
}

function algorithmOf(header: JsonObject): Algorithm | null {
  const alg = field(header, 'alg')
  if (Object.hasOwn(header, 'crit')) return null
  return alg === 'RS256' || alg === 'ES256' ? alg : null
}

function fits(key: PublishedKey, alg: Algorithm): boolean {
  const use = field(key, 'use')
  const keyAlg = field(key, 'alg')
  if ((use !== undefined && use !== 'sig') || (keyAlg !== undefined && keyAlg !== alg)) return false
  if (alg === 'ES256') {
    return (
      field(key, 'kty') === 'EC' &&
      field(key, 'crv') === 'P-256' &&
      typeof field(key, 'x') === 'string' &&
      typeof field(key, 'y') === 'string'
    )
  }
  const modulus = field(key, 'n')
  const bytes = typeof modulus === 'string' ? base64UrlDecode(modulus) : null
  return (
    field(key, 'kty') === 'RSA' &&
    typeof field(key, 'e') === 'string' &&
    bytes !== null &&
    bytes.length >= MIN_RSA_MODULUS_BYTES
  )
}

function choose(keys: readonly PublishedKey[], alg: Algorithm, kid: string | null): PublishedKey | null {
  const candidates = keys.filter((key) => fits(key, alg))
  if (kid !== null) return candidates.find((key) => field(key, 'kid') === kid) ?? null
  return candidates.length === 1 ? (candidates[0] ?? null) : null
}

async function importKey(key: PublishedKey, alg: Algorithm): Promise<CryptoKey | null> {
  const jwk: JsonWebKey =
    alg === 'RS256'
      ? { kty: 'RSA', n: String(field(key, 'n')), e: String(field(key, 'e')), ext: true }
      : { kty: 'EC', crv: 'P-256', x: String(field(key, 'x')), y: String(field(key, 'y')), ext: true }
  const algorithm =
    alg === 'RS256' ? { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } : { name: 'ECDSA', namedCurve: 'P-256' }
  try {
    return await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify'])
  } catch {
    return null
  }
}

async function verifySignature(
  key: CryptoKey,
  alg: Algorithm,
  signature: Uint8Array,
  signed: string,
): Promise<boolean> {
  if (alg === 'ES256' && signature.length !== ES256_SIGNATURE_BYTES) return false
  const algorithm = alg === 'RS256' ? { name: 'RSASSA-PKCS1-v1_5' } : { name: 'ECDSA', hash: 'SHA-256' }
  try {
    return await crypto.subtle.verify(algorithm, key, new Uint8Array(signature), utf8Encode(signed))
  } catch {
    return false
  }
}

function audienceMatches(payload: JsonObject, clientId: string): boolean {
  const aud = field(payload, 'aud')
  const audiences = Array.isArray(aud) ? aud : [aud]
  if (!audiences.includes(clientId)) return false
  const azp = field(payload, 'azp')
  if (azp !== undefined || audiences.length > 1) return azp === clientId
  return true
}

function timesMatch(payload: JsonObject, nowMs: number): boolean {
  const exp = field(payload, 'exp')
  const iat = field(payload, 'iat')
  if (typeof exp !== 'number' || typeof iat !== 'number') return false
  if (!Number.isFinite(exp) || !Number.isFinite(iat)) return false
  return (
    exp * 1000 > nowMs - ID_TOKEN_SKEW_MS &&
    iat * 1000 <= nowMs + ID_TOKEN_SKEW_MS &&
    iat * 1000 >= nowMs - ID_TOKEN_MAX_AGE_MS
  )
}

function claimsProblem(payload: JsonObject, expected: IdTokenExpectations): string | null {
  if (field(payload, 'iss') !== expected.issuer) return 'iss'
  if (!audienceMatches(payload, expected.clientId)) return 'aud'
  if (!timesMatch(payload, expected.nowMs)) return 'time'
  const nonce = field(payload, 'nonce')
  if (typeof nonce !== 'string' || !constantTimeEqual(nonce, expected.nonce)) return 'nonce'
  const sub = field(payload, 'sub')
  if (typeof sub !== 'string' || sub.length === 0) return 'sub'
  if (field(payload, 'email_verified') !== true) return 'email_verified'
  return null
}

async function signingKey(
  header: JsonObject,
  alg: Algorithm,
  keys: KeySource,
): Promise<{ key: CryptoKey } | { problem: string }> {
  const kid = field(header, 'kid')
  if (kid !== undefined && (typeof kid !== 'string' || kid.length > MAX_KEY_ID_UNITS))
    return { problem: 'kid' }
  const wanted = typeof kid === 'string' ? kid : null
  let chosen = choose(await keys(false), alg, wanted)
  if (chosen === null && wanted !== null) chosen = choose(await keys(true), alg, wanted)
  if (chosen === null) return { problem: 'key' }
  const key = await importKey(chosen, alg)
  return key === null ? { problem: 'key' } : { key }
}

// SEC-27: signature first, then every claim; anything unexpected refuses the sign-in.
export async function verifyIdToken(
  token: string,
  expected: IdTokenExpectations,
  keys: KeySource,
): Promise<IdTokenResult> {
  if (token.length > MAX_ID_TOKEN_UNITS) return refuse('size')
  const parts = token.split('.')
  if (parts.length !== 3 || !parts.every((part) => SEGMENT_PATTERN.test(part))) return refuse('form')
  const [headerPart = '', payloadPart = '', signaturePart = ''] = parts
  const header = decodeObject(headerPart)
  const payload = decodeObject(payloadPart)
  const signature = base64UrlDecode(signaturePart)
  if (header === null || payload === null || signature === null) return refuse('form')
  const alg = algorithmOf(header)
  if (alg === null) return refuse('alg')
  const found = await signingKey(header, alg, keys)
  if ('problem' in found) return refuse(found.problem)
  if (!(await verifySignature(found.key, alg, signature, `${headerPart}.${payloadPart}`))) {
    return refuse('signature')
  }
  const problem = claimsProblem(payload, expected)
  if (problem !== null) return refuse(problem)
  const email = emailSchema.safeParse(field(payload, 'email'))
  return email.success ? { ok: true, email: email.data } : refuse('email')
}
