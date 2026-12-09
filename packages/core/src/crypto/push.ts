import { z } from 'zod'
import {
  base64UrlDecode,
  base64UrlEncode,
  canonicalJson,
  constantTimeEqual,
  hexEncode,
  utf8Decode,
  utf8Encode,
} from '../conventions/index.js'
import { CLIENT_ID_PATTERN } from '../model/limits.js'
import { PUSH_TOKEN_PATTERN, pushCampaignIdSchema } from '../model/push.js'
import { CryptoInputError } from './errors.js'
import { AES_GCM_NONCE_BYTES, aesGcmOpen, aesGcmSeal, hmacSha256 } from './primitives.js'
import { VISITOR_DIGEST_PATTERN, matchesAnyKey, splitToken, visitorDigest } from './tokens.js'

export const PUSH_OPEN_TOKEN_TTL_SECONDS = 2_592_000
export const PUSH_RECEIPT_HASH_BYTES = 8
const SEALED_PREFIX = 't1.'
const MAX_SEALED_UNITS = 8_192
const ASSOCIATED_PREFIX = 'ayumi:push-token:v1\n'

const countSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)

export const pushOpenTokenPayloadSchema = z.strictObject({
  t: z.literal('p'),
  c: pushCampaignIdSchema,
  s: z.string().regex(VISITOR_DIGEST_PATTERN),
  i: countSchema,
  x: countSchema,
})
export type PushOpenTokenPayload = z.infer<typeof pushOpenTokenPayloadSchema>

export interface PushOpenTokenInput {
  readonly pushCampaignId: string
  readonly visitorId: string
  readonly issuedAt: number
}

export type PushOpenTokenResult =
  | { ok: true; payload: PushOpenTokenPayload }
  | { ok: false; reason: 'malformed' | 'signature' | 'expired' | 'visitor' }

function requireVisitorId(visitorId: unknown): string {
  if (typeof visitorId !== 'string' || !CLIENT_ID_PATTERN.test(visitorId)) {
    throw new CryptoInputError('invalid_payload')
  }
  return visitorId
}

function requirePayload(candidate: unknown): PushOpenTokenPayload {
  const parsed = pushOpenTokenPayloadSchema.safeParse(candidate)
  if (!parsed.success) throw new CryptoInputError('invalid_payload')
  return parsed.data
}

export async function buildPushOpenTokenPayload(input: PushOpenTokenInput): Promise<PushOpenTokenPayload> {
  return requirePayload({
    t: 'p',
    c: input.pushCampaignId,
    s: await visitorDigest(requireVisitorId(input.visitorId)),
    i: input.issuedAt,
    x: Math.floor(input.issuedAt / 1000) + PUSH_OPEN_TOKEN_TTL_SECONDS,
  })
}

export async function signPushOpenToken(key: CryptoKey, payload: PushOpenTokenPayload): Promise<string> {
  const body = base64UrlEncode(utf8Encode(canonicalJson(requirePayload(payload))))
  return `${body}.${base64UrlEncode(await hmacSha256(key, body))}`
}

function parsePayload(body: string): PushOpenTokenPayload | null {
  const bytes = base64UrlDecode(body)
  const text = bytes === null ? null : utf8Decode(bytes)
  if (text === null) return null
  let candidate: unknown
  try {
    candidate = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = pushOpenTokenPayloadSchema.safeParse(candidate)
  return parsed.success ? parsed.data : null
}

export async function verifyPushOpenToken(
  keys: readonly CryptoKey[],
  token: unknown,
  context: { readonly visitorId: string; readonly now: number },
): Promise<PushOpenTokenResult> {
  const parts = splitToken(token)
  if (parts === null) return { ok: false, reason: 'malformed' }
  if (!(await matchesAnyKey(keys, parts.body, parts.mac))) return { ok: false, reason: 'signature' }
  const payload = parsePayload(parts.body)
  if (payload === null) return { ok: false, reason: 'malformed' }
  if (!Number.isFinite(context.now) || context.now >= payload.x * 1000)
    return { ok: false, reason: 'expired' }
  const visitorId = context.visitorId
  if (typeof visitorId !== 'string' || !CLIENT_ID_PATTERN.test(visitorId))
    return { ok: false, reason: 'visitor' }
  if (!constantTimeEqual(await visitorDigest(visitorId), payload.s)) return { ok: false, reason: 'visitor' }
  return { ok: true, payload }
}

function associatedData(visitorId: string): Uint8Array {
  return utf8Encode(ASSOCIATED_PREFIX + requireVisitorId(visitorId))
}

export async function sealPushToken(
  key: CryptoKey,
  token: string,
  visitorId: string,
  nonce: Uint8Array = globalThis.crypto.getRandomValues(new Uint8Array(AES_GCM_NONCE_BYTES)),
): Promise<string> {
  if (typeof token !== 'string' || !PUSH_TOKEN_PATTERN.test(token))
    throw new CryptoInputError('invalid_payload')
  const sealed = await aesGcmSeal(key, nonce, utf8Encode(token), associatedData(visitorId))
  return SEALED_PREFIX + base64UrlEncode(sealed)
}

export async function openPushToken(
  key: CryptoKey,
  sealed: unknown,
  visitorId: string,
): Promise<string | null> {
  if (typeof sealed !== 'string' || sealed.length > MAX_SEALED_UNITS || !sealed.startsWith(SEALED_PREFIX)) {
    return null
  }
  if (typeof visitorId !== 'string' || !CLIENT_ID_PATTERN.test(visitorId)) return null
  const bytes = base64UrlDecode(sealed.slice(SEALED_PREFIX.length))
  if (bytes === null) return null
  const opened = await aesGcmOpen(key, bytes, associatedData(visitorId))
  const token = opened === null ? null : utf8Decode(opened)
  return token !== null && PUSH_TOKEN_PATTERN.test(token) ? token : null
}

export async function pushTokenIndex(key: CryptoKey, token: string): Promise<string> {
  if (typeof token !== 'string' || !PUSH_TOKEN_PATTERN.test(token))
    throw new CryptoInputError('invalid_payload')
  return hexEncode(await hmacSha256(key, token))
}

export async function pushReceiptHash(key: CryptoKey, visitorId: string): Promise<Uint8Array> {
  const mac = await hmacSha256(key, requireVisitorId(visitorId))
  return mac.slice(0, PUSH_RECEIPT_HASH_BYTES)
}
