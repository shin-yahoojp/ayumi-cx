import { base64UrlDecode, base64UrlEncode, constantTimeEqual } from '../conventions/index.js'
import { sha256Hex } from '../crypto/index.js'
import { CredentialError } from './errors.js'

export const SECRET_TOKEN_BYTES = 32
export const SECRET_TOKEN_UNITS = 43
export const CREDENTIAL_TOKEN_TTL_MS = 259_200_000
const NO_MATCH_DIGEST = '0'.repeat(64)

export function encodeSecretToken(randomBytes: Uint8Array): string {
  if (!(randomBytes instanceof Uint8Array) || randomBytes.length !== SECRET_TOKEN_BYTES) {
    throw new CredentialError('invalid_random_bytes')
  }
  return base64UrlEncode(randomBytes)
}

export async function hashSecretToken(token: unknown): Promise<string | null> {
  if (typeof token !== 'string' || token.length !== SECRET_TOKEN_UNITS) return null
  const bytes = base64UrlDecode(token)
  return bytes?.length === SECRET_TOKEN_BYTES ? sha256Hex(bytes) : null
}

export async function verifySecretToken(token: unknown, storedHash: string): Promise<boolean> {
  const digest = await hashSecretToken(token)
  const matches = typeof storedHash === 'string' && constantTimeEqual(digest ?? NO_MATCH_DIGEST, storedHash)
  return matches && digest !== null
}
