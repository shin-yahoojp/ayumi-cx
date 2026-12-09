import {
  base64UrlDecode,
  concatBytes,
  constantTimeEqual,
  utf8Decode,
  utf8Encode,
} from '../conventions/index.js'
import { sha256, sha256Hex } from '../crypto/primitives.js'
import { CborError, decodeCbor, decodeCborItem, isCborMap } from './cbor.js'
import type { CborValue } from './cbor.js'
import { importPasskeyKey, parseCoseKey } from './cose.js'
import type { PasskeyPublicKey } from './cose.js'

export const PASSKEY_CHALLENGE_BYTES = 32
export const PASSKEY_USER_HANDLE_BYTES = 32
export const MAX_CLIENT_DATA_BYTES = 4096
export const MAX_ATTESTATION_OBJECT_BYTES = 16_384
export const MAX_ASSERTION_DATA_BYTES = 1024
export const MAX_SIGNATURE_BYTES = 1024
export const MIN_CREDENTIAL_ID_BYTES = 16
export const MAX_CREDENTIAL_ID_BYTES = 1023

const RP_ID_HASH_BYTES = 32
const FLAGS_OFFSET = 32
const SIGN_COUNT_OFFSET = 33
const FIXED_PART_BYTES = 37
const AAGUID_BYTES = 16
const FLAG_USER_PRESENT = 0x01
const FLAG_USER_VERIFIED = 0x04
const FLAG_BACKUP_ELIGIBLE = 0x08
const FLAG_BACKED_UP = 0x10
const FLAG_ATTESTED_CREDENTIAL = 0x40
const FLAG_EXTENSIONS = 0x80
const ATTESTATION_MEMBERS = ['fmt', 'attStmt', 'authData'] as const
const P256_SCALAR_BYTES = 32
const ED25519_SIGNATURE_BYTES = 64

export type PasskeyFailure =
  | 'size'
  | 'client_data'
  | 'type'
  | 'challenge'
  | 'origin'
  | 'cross_origin'
  | 'attestation_object'
  | 'authenticator_data'
  | 'rp_id'
  | 'user_presence'
  | 'attested_credential'
  | 'backup_state'
  | 'credential_id'
  | 'public_key'
  | 'signature'
  | 'sign_count'

export type PasskeyResult<T> =
  ({ readonly ok: true } & T) | { readonly ok: false; readonly reason: PasskeyFailure }

export interface PasskeyRelyingParty {
  readonly id: string
  readonly origin: string
}

export interface PasskeyFlags {
  readonly userPresent: boolean
  readonly userVerified: boolean
  readonly backupEligible: boolean
  readonly backedUp: boolean
}

export interface AuthenticatorData {
  readonly rpIdHash: Uint8Array
  readonly flags: PasskeyFlags
  readonly signCount: number
  readonly attested: { readonly credentialId: Uint8Array; readonly publicKey: CborValue } | null
}

export interface PasskeyRegistrationInput {
  readonly relyingParty: PasskeyRelyingParty
  readonly challengeHash: string
  readonly rawId: Uint8Array
  readonly clientDataJSON: Uint8Array
  readonly attestationObject: Uint8Array
}

export interface PasskeyRegistration {
  readonly credentialId: Uint8Array
  readonly publicKey: PasskeyPublicKey
  readonly signCount: number
  readonly flags: PasskeyFlags
}

export interface PasskeyAssertionInput {
  readonly relyingParty: PasskeyRelyingParty
  readonly challengeHash: string
  readonly clientDataJSON: Uint8Array
  readonly authenticatorData: Uint8Array
  readonly signature: Uint8Array
  readonly publicKey: PasskeyPublicKey
  readonly signCount: number
  readonly backupEligible: boolean
}

export interface PasskeyAssertion {
  readonly signCount: number
  readonly flags: PasskeyFlags
}

type Refusal = { readonly ok: false; readonly reason: PasskeyFailure }

function refuse(reason: PasskeyFailure): Refusal {
  return { ok: false, reason }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function checkClientData(
  bytes: Uint8Array,
  expectedType: 'webauthn.create' | 'webauthn.get',
  relyingParty: PasskeyRelyingParty,
  challengeHash: string,
): Promise<Refusal | null> {
  if (bytes.length > MAX_CLIENT_DATA_BYTES) return refuse('size')
  const text = utf8Decode(bytes)
  if (text === null) return refuse('client_data')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return refuse('client_data')
  }
  if (!isRecord(parsed)) return refuse('client_data')
  const { type, challenge, origin, crossOrigin } = parsed
  if (type !== expectedType) return refuse('type')
  const challengeBytes = typeof challenge === 'string' ? base64UrlDecode(challenge) : null
  if (challengeBytes === null) return refuse('challenge')
  if (!constantTimeEqual(await sha256Hex(challengeBytes), challengeHash)) return refuse('challenge')
  if (typeof origin !== 'string' || origin !== relyingParty.origin) return refuse('origin')
  if (crossOrigin !== undefined && crossOrigin !== false) return refuse('cross_origin')
  if (Object.hasOwn(parsed, 'topOrigin')) return refuse('cross_origin')
  return null
}

function readUint32(bytes: Uint8Array, offset: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return view.getUint32(offset)
}

function flagsOf(value: number): PasskeyFlags {
  return {
    userPresent: (value & FLAG_USER_PRESENT) !== 0,
    userVerified: (value & FLAG_USER_VERIFIED) !== 0,
    backupEligible: (value & FLAG_BACKUP_ELIGIBLE) !== 0,
    backedUp: (value & FLAG_BACKED_UP) !== 0,
  }
}

function readAttested(
  bytes: Uint8Array,
  offset: number,
): { attested: NonNullable<AuthenticatorData['attested']>; end: number } | null {
  const lengthOffset = offset + AAGUID_BYTES
  if (bytes.length < lengthOffset + 2) return null
  const length = ((bytes[lengthOffset] ?? 0) << 8) | (bytes[lengthOffset + 1] ?? 0)
  const idStart = lengthOffset + 2
  if (length < MIN_CREDENTIAL_ID_BYTES || length > MAX_CREDENTIAL_ID_BYTES) return null
  if (bytes.length < idStart + length) return null
  const credentialId = bytes.slice(idStart, idStart + length)
  const key = decodeCborItem(bytes, idStart + length)
  return { attested: { credentialId, publicKey: key.value }, end: key.end }
}

export function parseAuthenticatorData(bytes: Uint8Array): AuthenticatorData | null {
  if (bytes.length < FIXED_PART_BYTES) return null
  const flagByte = bytes[FLAGS_OFFSET] ?? 0
  let offset = FIXED_PART_BYTES
  let attested: AuthenticatorData['attested'] = null
  try {
    if ((flagByte & FLAG_ATTESTED_CREDENTIAL) !== 0) {
      const read = readAttested(bytes, offset)
      if (read === null) return null
      attested = read.attested
      offset = read.end
    }
    if ((flagByte & FLAG_EXTENSIONS) !== 0) {
      const extensions = decodeCborItem(bytes, offset)
      if (!isCborMap(extensions.value)) return null
      offset = extensions.end
    }
  } catch (error) {
    if (error instanceof CborError) return null
    throw error
  }
  if (offset !== bytes.length) return null
  return {
    rpIdHash: bytes.slice(0, RP_ID_HASH_BYTES),
    flags: flagsOf(flagByte),
    signCount: readUint32(bytes, SIGN_COUNT_OFFSET),
    attested,
  }
}

async function checkCommonData(
  data: AuthenticatorData,
  relyingParty: PasskeyRelyingParty,
): Promise<Refusal | null> {
  if (!constantTimeEqual(data.rpIdHash, await sha256(utf8Encode(relyingParty.id)))) return refuse('rp_id')
  if (!data.flags.userPresent) return refuse('user_presence')
  if (data.flags.backedUp && !data.flags.backupEligible) return refuse('backup_state')
  return null
}

function readAttestationObject(bytes: Uint8Array): Uint8Array | null {
  let decoded: CborValue
  try {
    decoded = decodeCbor(bytes)
  } catch (error) {
    if (error instanceof CborError) return null
    throw error
  }
  if (!isCborMap(decoded) || decoded.size !== ATTESTATION_MEMBERS.length) return null
  const fmt = decoded.get('fmt')
  const statement = decoded.get('attStmt')
  const authData = decoded.get('authData')
  if (typeof fmt !== 'string' || !isCborMap(statement) || !(authData instanceof Uint8Array)) return null
  return authData
}

export async function verifyPasskeyRegistration(
  input: PasskeyRegistrationInput,
): Promise<PasskeyResult<PasskeyRegistration>> {
  if (input.attestationObject.length > MAX_ATTESTATION_OBJECT_BYTES) return refuse('size')
  const clientData = await checkClientData(
    input.clientDataJSON,
    'webauthn.create',
    input.relyingParty,
    input.challengeHash,
  )
  if (clientData !== null) return clientData
  const authData = readAttestationObject(input.attestationObject)
  if (authData === null) return refuse('attestation_object')
  const data = parseAuthenticatorData(authData)
  if (data === null) return refuse('authenticator_data')
  const common = await checkCommonData(data, input.relyingParty)
  if (common !== null) return common
  if (data.attested === null) return refuse('attested_credential')
  if (!constantTimeEqual(data.attested.credentialId, input.rawId)) return refuse('credential_id')
  const publicKey = parseCoseKey(data.attested.publicKey)
  if (publicKey === null || (await importPasskeyKey(publicKey)) === null) return refuse('public_key')
  return {
    ok: true,
    credentialId: data.attested.credentialId,
    publicKey,
    signCount: data.signCount,
    flags: data.flags,
  }
}

function derInteger(bytes: Uint8Array, offset: number): { value: Uint8Array; end: number } | null {
  if (bytes[offset] !== 0x02) return null
  const length = bytes[offset + 1]
  if (length === undefined || length < 1 || length > P256_SCALAR_BYTES + 1) return null
  const start = offset + 2
  if (bytes.length < start + length) return null
  const value = bytes.slice(start, start + length)
  const first = value[0] ?? 0
  const second = value[1] ?? 0
  if (first >= 0x80) return null
  if (first === 0 && (length === 1 || second < 0x80)) return null
  const scalar = first === 0 ? value.slice(1) : value
  if (scalar.length > P256_SCALAR_BYTES) return null
  return { value: scalar, end: start + length }
}

export function ecdsaDerToRaw(der: Uint8Array): Uint8Array | null {
  if (der[0] !== 0x30) return null
  const length = der[1]
  if (length === undefined || length >= 0x80 || der.length !== length + 2) return null
  const r = derInteger(der, 2)
  if (r === null) return null
  const s = derInteger(der, r.end)
  if (s === null || s.end !== der.length) return null
  const raw = new Uint8Array(P256_SCALAR_BYTES * 2)
  raw.set(r.value, P256_SCALAR_BYTES - r.value.length)
  raw.set(s.value, P256_SCALAR_BYTES * 2 - s.value.length)
  return raw
}

function signatureFor(publicKey: PasskeyPublicKey, signature: Uint8Array): Uint8Array | null {
  if (publicKey.alg === -7) return ecdsaDerToRaw(signature)
  if (publicKey.alg === -8) return signature.length === ED25519_SIGNATURE_BYTES ? signature : null
  if (publicKey.jwk.kty !== 'RSA') return null
  return signature.length === base64UrlDecode(publicKey.jwk.n)?.length ? signature : null
}

function verifyParameters(publicKey: PasskeyPublicKey): EcdsaParams | Algorithm {
  if (publicKey.alg === -7) return { name: 'ECDSA', hash: 'SHA-256' }
  if (publicKey.alg === -8) return { name: 'Ed25519' }
  return { name: 'RSASSA-PKCS1-v1_5' }
}

async function verifySignature(
  publicKey: PasskeyPublicKey,
  signature: Uint8Array,
  signed: Uint8Array,
): Promise<boolean> {
  const raw = signatureFor(publicKey, signature)
  const key = raw === null ? null : await importPasskeyKey(publicKey)
  if (raw === null || key === null) return false
  try {
    return await globalThis.crypto.subtle.verify(
      verifyParameters(publicKey),
      key,
      new Uint8Array(raw),
      new Uint8Array(signed),
    )
  } catch {
    return false
  }
}

export function signCountAdvances(stored: number, presented: number): boolean {
  if (stored === 0 && presented === 0) return true
  return presented > stored
}

export async function verifyPasskeyAssertion(
  input: PasskeyAssertionInput,
): Promise<PasskeyResult<PasskeyAssertion>> {
  if (input.authenticatorData.length > MAX_ASSERTION_DATA_BYTES) return refuse('size')
  if (input.signature.length > MAX_SIGNATURE_BYTES) return refuse('size')
  const clientData = await checkClientData(
    input.clientDataJSON,
    'webauthn.get',
    input.relyingParty,
    input.challengeHash,
  )
  if (clientData !== null) return clientData
  const data = parseAuthenticatorData(input.authenticatorData)
  if (data === null) return refuse('authenticator_data')
  const common = await checkCommonData(data, input.relyingParty)
  if (common !== null) return common
  if (data.attested !== null) return refuse('attested_credential')
  if (data.flags.backupEligible !== input.backupEligible) return refuse('backup_state')
  const signed = concatBytes(input.authenticatorData, await sha256(input.clientDataJSON))
  if (!(await verifySignature(input.publicKey, input.signature, signed))) return refuse('signature')
  if (!signCountAdvances(input.signCount, data.signCount)) return refuse('sign_count')
  return { ok: true, signCount: data.signCount, flags: data.flags }
}
