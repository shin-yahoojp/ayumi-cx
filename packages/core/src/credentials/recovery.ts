import { base32Decode, base32Encode, constantTimeEqual } from '../conventions/index.js'
import { sha256Hex } from '../crypto/index.js'
import { RECOVERY_CODE_COUNT } from '../model/limits.js'
import { CredentialError } from './errors.js'

export const RECOVERY_CODE_UNITS = 16
export const RECOVERY_CODE_BYTES = 10
const GROUP_UNITS = 4
const MAX_INPUT_UNITS = 64
const NO_MATCH_DIGEST = '0'.repeat(64)

export function generateRecoveryCodes(randomBytes: Uint8Array): string[] {
  if (
    !(randomBytes instanceof Uint8Array) ||
    randomBytes.length !== RECOVERY_CODE_COUNT * RECOVERY_CODE_BYTES
  ) {
    throw new CredentialError('invalid_random_bytes')
  }
  const codes: string[] = []
  for (let index = 0; index < RECOVERY_CODE_COUNT; index += 1) {
    const start = index * RECOVERY_CODE_BYTES
    codes.push(base32Encode(randomBytes.subarray(start, start + RECOVERY_CODE_BYTES)))
  }
  if (new Set(codes).size !== RECOVERY_CODE_COUNT) throw new CredentialError('weak_random_bytes')
  return codes
}

export function normalizeRecoveryCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > MAX_INPUT_UNITS) return null
  let code = ''
  for (let index = 0; index < input.length; index += 1) {
    const unit = input.charCodeAt(index)
    if (unit === 0x20 || unit === 0x2d) continue
    code += unit >= 0x61 && unit <= 0x7a ? String.fromCharCode(unit - 0x20) : input.charAt(index)
  }
  if (code.length !== RECOVERY_CODE_UNITS) return null
  return base32Decode(code)?.length === RECOVERY_CODE_BYTES ? code : null
}

export function formatRecoveryCode(code: string): string {
  const normalized = normalizeRecoveryCode(code)
  if (normalized === null) throw new CredentialError('invalid_code')
  const groups: string[] = []
  for (let index = 0; index < RECOVERY_CODE_UNITS; index += GROUP_UNITS) {
    groups.push(normalized.slice(index, index + GROUP_UNITS))
  }
  return groups.join('-')
}

export async function hashRecoveryCode(code: string): Promise<string> {
  const normalized = normalizeRecoveryCode(code)
  if (normalized === null) throw new CredentialError('invalid_code')
  return sha256Hex(normalized)
}

export async function findRecoveryCode(hashes: readonly string[], input: unknown): Promise<number> {
  const normalized = normalizeRecoveryCode(input)
  const digest = normalized === null ? NO_MATCH_DIGEST : await sha256Hex(normalized)
  let found = -1
  for (let index = 0; index < hashes.length; index += 1) {
    const candidate = hashes[index]
    const matches = typeof candidate === 'string' && constantTimeEqual(candidate, digest)
    if (matches && normalized !== null && found === -1) found = index
  }
  return found
}
