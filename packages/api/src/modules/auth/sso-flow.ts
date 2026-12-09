import {
  base64UrlDecode,
  base64UrlEncode,
  constantTimeEqual,
  hmacSha256,
  sha256,
  utf8Encode,
} from '@ayumi-cx/core'
import type { Random } from '../../kernel/ports/random.js'

export const SSO_FLOW_LIFETIME_MS = 600_000
export const SSO_FLOW_LIFETIME_SECONDS = 600
export const SSO_CLOCK_SKEW_MS = 60_000
const FLOW_LABEL = utf8Encode('ayumi:sso-flow:v1')
const TIME_BYTES = 8
const FLOW_BYTES = 32
const MAC_BYTES = 32
const COOKIE_BYTES = TIME_BYTES + FLOW_BYTES + MAC_BYTES

export interface SsoFlowValues {
  readonly flowId: string
  readonly state: string
  readonly nonce: string
  readonly codeVerifier: string
}

export interface NewSsoFlow extends SsoFlowValues {
  readonly cookie: string
  readonly codeChallenge: string
}

function timeBytes(ms: number): Uint8Array {
  const bytes = new Uint8Array(TIME_BYTES)
  new DataView(bytes.buffer).setBigUint64(0, BigInt(ms))
  return bytes
}

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

async function derive(key: CryptoKey, name: string, flowId: string): Promise<string> {
  return base64UrlEncode(await hmacSha256(key, `${name}\n${flowId}`))
}

async function values(key: CryptoKey, flow: Uint8Array): Promise<SsoFlowValues> {
  const flowId = base64UrlEncode(flow)
  return {
    flowId,
    state: await derive(key, 'state', flowId),
    nonce: await derive(key, 'nonce', flowId),
    codeVerifier: await derive(key, 'verifier', flowId),
  }
}

function mac(key: CryptoKey, time: Uint8Array, flow: Uint8Array): Promise<Uint8Array> {
  return hmacSha256(key, concat(FLOW_LABEL, time, flow))
}

// SEC-27: the flow lives only in the browser's cookie; the key binds it to this environment.
export async function createSsoFlow(key: CryptoKey, random: Random, nowMs: number): Promise<NewSsoFlow> {
  const time = timeBytes(nowMs)
  const flow = random.bytes(FLOW_BYTES)
  const derived = await values(key, flow)
  return {
    ...derived,
    cookie: base64UrlEncode(concat(time, flow, await mac(key, time, flow))),
    codeChallenge: base64UrlEncode(await sha256(derived.codeVerifier)),
  }
}

export async function openSsoFlow(
  key: CryptoKey,
  cookie: string | null,
  nowMs: number,
): Promise<SsoFlowValues | null> {
  const bytes = cookie === null ? null : base64UrlDecode(cookie)
  if (bytes?.length !== COOKIE_BYTES) return null
  const time = bytes.slice(0, TIME_BYTES)
  const flow = bytes.slice(TIME_BYTES, TIME_BYTES + FLOW_BYTES)
  const expected = await mac(key, time, flow)
  if (!constantTimeEqual(expected, bytes.slice(TIME_BYTES + FLOW_BYTES))) return null
  const issuedAt = Number(new DataView(time.buffer).getBigUint64(0))
  if (issuedAt - nowMs > SSO_CLOCK_SKEW_MS || nowMs - issuedAt >= SSO_FLOW_LIFETIME_MS) return null
  return values(key, flow)
}
