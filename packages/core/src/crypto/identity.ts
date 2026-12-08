import { base64UrlDecode, base64UrlEncode, constantTimeEqual } from '../conventions/index.js'
import { CLIENT_ID_PATTERN, MAX_PROOF_UNITS } from '../model/limits.js'
import { validateUserId } from '../validation/index.js'
import { CryptoInputError } from './errors.js'
import { isEnvironmentName } from './keys.js'
import { hmacSha256, importSecretKey } from './primitives.js'

export const IDENTITY_PROOF_MAX_AHEAD_MS = 86_700_000
const PROOF_PREFIX = 'v1.'
const MAX_EXPIRY_DIGITS = 12
const MAX_VISITOR_UNITS = 64
const MAC_BYTES = 32

export type IdentitySecret = string | CryptoKey

export interface IdentityProofInput {
  readonly environment: string
  readonly userId: string
  readonly expiry: number
  readonly binding?: string
}

export interface IdentityProofContext {
  readonly environment: string
  readonly userId: string
  readonly visitorId: string
  readonly now: number
}

export type IdentityProofFailure = 'malformed' | 'signature' | 'expired' | 'too_far_ahead'
export type IdentityProofResult =
  { ok: true; bound: boolean; expiry: number } | { ok: false; reason: IdentityProofFailure }

function isVisitorId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_VISITOR_UNITS && CLIENT_ID_PATTERN.test(value)
}

async function toKey(secret: IdentitySecret): Promise<CryptoKey> {
  return typeof secret === 'string' ? importSecretKey(secret) : secret
}

function message(environment: string, userId: string, expiry: number, binding: string): string {
  return `ayumi:identity:v1\n${environment}\n${userId}\n${expiry}\n${binding}`
}

export async function createIdentityProof(
  secret: IdentitySecret,
  input: IdentityProofInput,
): Promise<string> {
  const key = await toKey(secret)
  if (!isEnvironmentName(input.environment)) throw new CryptoInputError('invalid_environment')
  const user = validateUserId(input.userId)
  if (!user.valid) throw new CryptoInputError('invalid_user_id')
  const binding = input.binding ?? ''
  if (binding !== '' && !isVisitorId(binding)) throw new CryptoInputError('invalid_binding')
  if (
    !Number.isSafeInteger(input.expiry) ||
    input.expiry < 1 ||
    String(input.expiry).length > MAX_EXPIRY_DIGITS
  ) {
    throw new CryptoInputError('invalid_expiry')
  }
  const mac = await hmacSha256(key, message(input.environment, user.value, input.expiry, binding))
  return `${PROOF_PREFIX}${input.expiry}.${base64UrlEncode(mac)}`
}

function parseExpiry(text: string): number | null {
  if (text.length < 1 || text.length > MAX_EXPIRY_DIGITS || text.charCodeAt(0) === 0x30) return null
  let value = 0
  for (let index = 0; index < text.length; index += 1) {
    const digit = text.charCodeAt(index) - 0x30
    if (digit < 0 || digit > 9) return null
    value = value * 10 + digit
  }
  return value
}

function parseProof(proof: unknown): { expiry: number; mac: Uint8Array } | null {
  if (typeof proof !== 'string' || proof.length > MAX_PROOF_UNITS || !proof.startsWith(PROOF_PREFIX))
    return null
  const cut = proof.indexOf('.', PROOF_PREFIX.length)
  if (cut === -1 || cut !== proof.lastIndexOf('.')) return null
  const expiry = parseExpiry(proof.slice(PROOF_PREFIX.length, cut))
  const mac = base64UrlDecode(proof.slice(cut + 1))
  if (expiry === null || mac?.length !== MAC_BYTES) return null
  return { expiry, mac }
}

export async function verifyIdentityProof(
  secrets: readonly IdentitySecret[],
  proof: unknown,
  context: IdentityProofContext,
): Promise<IdentityProofResult> {
  const keys = await Promise.all(secrets.map(toKey))
  const parsed = parseProof(proof)
  const user = validateUserId(context.userId)
  if (
    parsed === null ||
    !user.valid ||
    !isEnvironmentName(context.environment) ||
    !isVisitorId(context.visitorId)
  ) {
    return { ok: false, reason: 'malformed' }
  }
  const unboundMessage = message(context.environment, user.value, parsed.expiry, '')
  const boundMessage = message(context.environment, user.value, parsed.expiry, context.visitorId)
  let unbound = false
  let bound = false
  for (const key of keys) {
    if (constantTimeEqual(await hmacSha256(key, unboundMessage), parsed.mac)) unbound = true
    if (constantTimeEqual(await hmacSha256(key, boundMessage), parsed.mac)) bound = true
  }
  if (!unbound && !bound) return { ok: false, reason: 'signature' }
  const expiryMs = parsed.expiry * 1000
  if (!Number.isFinite(context.now) || expiryMs <= context.now) return { ok: false, reason: 'expired' }
  if (expiryMs > context.now + IDENTITY_PROOF_MAX_AHEAD_MS) return { ok: false, reason: 'too_far_ahead' }
  return { ok: true, bound, expiry: parsed.expiry }
}
