import { z } from 'zod'
import {
  base64UrlDecode,
  base64UrlEncode,
  canonicalJson,
  constantTimeEqual,
  utf8Decode,
  utf8Encode,
} from '../conventions/index.js'
import { MAX_TOKEN_UNITS } from '../model/limits.js'
import { CryptoInputError } from './errors.js'
import { hmacSha256, sha256Hex } from './primitives.js'

export const DECISION_TOKEN_TTL_SECONDS = 604_800
const MAX_VISITOR_UNITS = 64
const MAC_BYTES = 32
const VISITOR_DIGEST_UNITS = 16

const identifierSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9_]{1,64}$/)
const countSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
export const VISITOR_DIGEST_PATTERN = /^[0-9a-f]{16}$/

export const decisionTokenPayloadSchema = z.strictObject({
  t: z.literal('d'),
  c: identifierSchema,
  v: identifierSchema.nullable(),
  r: countSchema,
  s: z.string().regex(VISITOR_DIGEST_PATTERN),
  i: countSchema,
  x: countSchema,
  p: z.literal(1).optional(),
})
export type DecisionTokenPayload = z.infer<typeof decisionTokenPayloadSchema>

export interface DecisionTokenInput {
  readonly campaignId: string
  readonly variantId: string | null
  readonly revision: number
  readonly visitorId: string
  readonly issuedAt: number
  readonly preview?: boolean
}

export type DecisionTokenFailure = 'malformed' | 'signature' | 'expired' | 'visitor'
export type DecisionTokenResult =
  { ok: true; payload: DecisionTokenPayload; preview: boolean } | { ok: false; reason: DecisionTokenFailure }

export async function visitorDigest(visitorId: string): Promise<string> {
  return (await sha256Hex(visitorId)).slice(0, VISITOR_DIGEST_UNITS)
}

export async function buildDecisionTokenPayload(input: DecisionTokenInput): Promise<DecisionTokenPayload> {
  const candidate = {
    t: 'd',
    c: input.campaignId,
    v: input.variantId,
    r: input.revision,
    s: await visitorDigest(input.visitorId),
    i: input.issuedAt,
    x: Math.floor(input.issuedAt / 1000) + DECISION_TOKEN_TTL_SECONDS,
    ...(input.preview === true ? { p: 1 } : {}),
  }
  return requirePayload(candidate)
}

function requirePayload(candidate: unknown): DecisionTokenPayload {
  const parsed = decisionTokenPayloadSchema.safeParse(candidate)
  if (!parsed.success) throw new CryptoInputError('invalid_payload')
  return parsed.data
}

export async function signDecisionToken(key: CryptoKey, payload: DecisionTokenPayload): Promise<string> {
  const body = base64UrlEncode(utf8Encode(canonicalJson(requirePayload(payload))))
  return `${body}.${base64UrlEncode(await hmacSha256(key, body))}`
}

export async function matchesAnyKey(
  keys: readonly CryptoKey[],
  body: string,
  mac: Uint8Array,
): Promise<boolean> {
  let matched = false
  for (const key of keys) {
    const expected = await hmacSha256(key, body)
    if (constantTimeEqual(expected, mac)) matched = true
  }
  return matched
}

function parsePayload(body: string): DecisionTokenPayload | null {
  const bytes = base64UrlDecode(body)
  const text = bytes === null ? null : utf8Decode(bytes)
  if (text === null) return null
  let candidate: unknown
  try {
    candidate = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = decisionTokenPayloadSchema.safeParse(candidate)
  return parsed.success ? parsed.data : null
}

export function splitToken(token: unknown): { body: string; mac: Uint8Array } | null {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_UNITS) return null
  const cut = token.indexOf('.')
  if (cut < 1 || cut !== token.lastIndexOf('.')) return null
  const mac = base64UrlDecode(token.slice(cut + 1))
  if (mac?.length !== MAC_BYTES) return null
  return { body: token.slice(0, cut), mac }
}

export async function verifyDecisionToken(
  keys: readonly CryptoKey[],
  token: unknown,
  context: { readonly visitorId: string; readonly now: number },
): Promise<DecisionTokenResult> {
  const parts = splitToken(token)
  if (parts === null) return { ok: false, reason: 'malformed' }
  if (!(await matchesAnyKey(keys, parts.body, parts.mac))) return { ok: false, reason: 'signature' }
  const payload = parsePayload(parts.body)
  if (payload === null) return { ok: false, reason: 'malformed' }
  if (!Number.isFinite(context.now) || context.now >= payload.x * 1000)
    return { ok: false, reason: 'expired' }
  const visitorId = context.visitorId
  if (typeof visitorId !== 'string' || visitorId.length < 1 || visitorId.length > MAX_VISITOR_UNITS) {
    return { ok: false, reason: 'visitor' }
  }
  if (!constantTimeEqual(await visitorDigest(visitorId), payload.s)) return { ok: false, reason: 'visitor' }
  return { ok: true, payload, preview: payload.p === 1 }
}
