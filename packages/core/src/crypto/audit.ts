import { canonicalJson, constantTimeEqual, hexEncode } from '../conventions/index.js'
import { SHA256_HEX_PATTERN } from '../model/limits.js'
import { CryptoInputError } from './errors.js'
import { hmacSha256 } from './primitives.js'

function isHash(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && SHA256_HEX_PATTERN.test(value)
}

function withoutHash(entry: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const copy = Object.create(null) as Record<string, unknown>
  for (const key of Object.keys(entry)) {
    if (key !== 'hash') copy[key] = entry[key]
  }
  return copy
}

export async function auditHash(
  key: CryptoKey,
  prevHash: string,
  entry: Readonly<Record<string, unknown>>,
): Promise<string> {
  if (!isHash(prevHash)) throw new CryptoInputError('invalid_hash')
  const body = withoutHash(entry)
  if (body.prevHash !== undefined && body.prevHash !== prevHash) throw new CryptoInputError('invalid_hash')
  return hexEncode(await hmacSha256(key, `${prevHash}\n${canonicalJson(body)}`))
}

export async function verifyAuditHash(
  key: CryptoKey,
  prevHash: string,
  entry: Readonly<Record<string, unknown>>,
): Promise<boolean> {
  const claimed = entry.hash
  if (!isHash(claimed) || !isHash(prevHash)) return false
  try {
    return constantTimeEqual(await auditHash(key, prevHash, entry), claimed)
  } catch {
    return false
  }
}
