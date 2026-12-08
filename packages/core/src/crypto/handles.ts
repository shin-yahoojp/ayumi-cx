import {
  base64UrlDecode,
  base64UrlEncode,
  canonicalJson,
  utf8Decode,
  utf8Encode,
} from '../conventions/index.js'
import { MAX_PROFILE_ID_UNITS, PROFILE_ID_PATTERN } from '../model/limits.js'
import { CryptoInputError } from './errors.js'
import { AES_GCM_NONCE_BYTES, aesGcmOpen, aesGcmSeal } from './primitives.js'

export const HANDLE_TTL_MS = 900_000
const HANDLE_PREFIX = 'h1.'
const MAX_HANDLE_UNITS = 512
const ASSOCIATED_DATA = utf8Encode('ayumi:handle:v1')

export type HandleFailure = 'malformed' | 'invalid' | 'expired'
export type HandleResult =
  { ok: true; profileId: string; expiresAt: number } | { ok: false; reason: HandleFailure }

export function isProfileId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_PROFILE_ID_UNITS && PROFILE_ID_PATTERN.test(value)
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export async function sealHandle(
  key: CryptoKey,
  profileId: string,
  now: number,
  nonce: Uint8Array = globalThis.crypto.getRandomValues(new Uint8Array(AES_GCM_NONCE_BYTES)),
): Promise<string> {
  if (!isProfileId(profileId)) throw new CryptoInputError('invalid_profile_id')
  if (!isTime(now)) throw new CryptoInputError('invalid_time')
  const plaintext = utf8Encode(canonicalJson({ e: now + HANDLE_TTL_MS, p: profileId }))
  return HANDLE_PREFIX + base64UrlEncode(await aesGcmSeal(key, nonce, plaintext, ASSOCIATED_DATA))
}

function parseContent(bytes: Uint8Array): { profileId: string; expiresAt: number } | null {
  const text = utf8Decode(bytes)
  if (text === null) return null
  let candidate: unknown
  try {
    candidate = JSON.parse(text)
  } catch {
    return null
  }
  if (candidate === null || typeof candidate !== 'object') return null
  const { e: expiresAt, p: profileId } = candidate as { e?: unknown; p?: unknown }
  return isTime(expiresAt) && isProfileId(profileId) ? { profileId, expiresAt } : null
}

export async function openHandle(key: CryptoKey, handle: unknown, now: number): Promise<HandleResult> {
  if (typeof handle !== 'string' || handle.length > MAX_HANDLE_UNITS || !handle.startsWith(HANDLE_PREFIX)) {
    return { ok: false, reason: 'malformed' }
  }
  const sealed = base64UrlDecode(handle.slice(HANDLE_PREFIX.length))
  if (sealed === null) return { ok: false, reason: 'malformed' }
  const opened = await aesGcmOpen(key, sealed, ASSOCIATED_DATA)
  const content = opened === null ? null : parseContent(opened)
  if (content === null) return { ok: false, reason: 'invalid' }
  if (!Number.isFinite(now) || now >= content.expiresAt) return { ok: false, reason: 'expired' }
  return { ok: true, ...content }
}
