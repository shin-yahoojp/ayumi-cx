import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  base64Encode,
  base64UrlDecode,
  base64UrlEncode,
  utf8Decode,
  utf8Encode,
} from '../../src/conventions/index.js'
import {
  CryptoInputError,
  DECISION_TOKEN_TTL_SECONDS,
  type DecisionTokenPayload,
  buildDecisionTokenPayload,
  deriveTokenKey,
  signDecisionToken,
  verifyDecisionToken,
  visitorDigest,
} from '../../src/crypto/index.js'

const CURRENT = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
const PREVIOUS = base64Encode(new Uint8Array(32).fill(0x5a))
const VISITOR = '3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60'
const OTHER_VISITOR = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'
const ISSUED_AT = 1_796_117_400_123
const EXPIRY_SECONDS = Math.floor(ISSUED_AT / 1000) + 604_800

const input = {
  campaignId: 'cmp_01jz0000000000000000000000',
  variantId: 'var_01jz0000000000000000000001',
  revision: 3,
  visitorId: VISITOR,
  issuedAt: ISSUED_AT,
}

async function fixture() {
  const current = await deriveTokenKey(CURRENT, 'prod')
  const previous = await deriveTokenKey(PREVIOUS, 'prod')
  const payload = await buildDecisionTokenPayload(input)
  const token = await signDecisionToken(current, payload)
  return { current, previous, payload, token }
}

function encodeBody(value: unknown): string {
  return base64UrlEncode(utf8Encode(typeof value === 'string' ? value : JSON.stringify(value)))
}

function signRaw(body: string): string {
  const key = Buffer.from(hkdfSync('sha256', Buffer.from(CURRENT, 'base64'), 'prod', 'ayumi/token/v1', 32))
  return `${body}.${createHmac('sha256', key).update(body, 'utf8').digest('base64url')}`
}

describe('buildDecisionTokenPayload', () => {
  it('fills the fields of the token payload', async () => {
    const payload = await buildDecisionTokenPayload(input)
    expect(payload).toEqual({
      t: 'd',
      c: input.campaignId,
      v: input.variantId,
      r: 3,
      s: createHash('sha256').update(VISITOR).digest('hex').slice(0, 16),
      i: ISSUED_AT,
      x: EXPIRY_SECONDS,
    })
    expect(DECISION_TOKEN_TTL_SECONDS).toBe(7 * 24 * 60 * 60)
    expect(await visitorDigest(VISITOR)).toBe(payload.s)
  })

  it('marks a holdout with null and a preview with p = 1', async () => {
    const holdout = await buildDecisionTokenPayload({ ...input, variantId: null })
    expect(holdout.v).toBeNull()
    expect('p' in holdout).toBe(false)
    expect((await buildDecisionTokenPayload({ ...input, preview: true })).p).toBe(1)
    expect('p' in (await buildDecisionTokenPayload({ ...input, preview: false }))).toBe(false)
  })

  it.each([
    ['an empty campaign id', { campaignId: '' }],
    ['a campaign id with a separator', { campaignId: 'cmp.1' }],
    ['an over-long campaign id', { campaignId: 'c'.repeat(65) }],
    ['an empty variant id', { variantId: '' }],
    ['a negative revision', { revision: -1 }],
    ['a fractional revision', { revision: 1.5 }],
    ['a fractional issue time', { issuedAt: 1.5 }],
    ['a negative issue time', { issuedAt: -1 }],
    ['an infinite issue time', { issuedAt: Number.POSITIVE_INFINITY }],
  ])('rejects %s', async (_name, change) => {
    await expect(buildDecisionTokenPayload({ ...input, ...change })).rejects.toThrow(CryptoInputError)
  })
})

describe('signDecisionToken', () => {
  it('writes base64url(canonical payload) + "." + base64url(MAC over that text)', async () => {
    const { token, payload } = await fixture()
    const [body, mac, ...rest] = token.split('.')
    expect(rest).toEqual([])
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/)
    const bytes = base64UrlDecode(body!)
    expect(utf8Decode(bytes!)).toBe(
      `{"c":"${payload.c}","i":${ISSUED_AT},"r":3,"s":"${payload.s}","t":"d","v":"${payload.v!}","x":${EXPIRY_SECONDS}}`,
    )
    expect(signRaw(body!)).toBe(`${body!}.${mac!}`)
  })

  it('is deterministic and does not contain the visitor id', async () => {
    const { current, payload, token } = await fixture()
    expect(await signDecisionToken(current, payload)).toBe(token)
    expect(utf8Decode(base64UrlDecode(token.split('.')[0]!)!)).not.toContain(VISITOR)
  })

  it.each([
    ['an unknown field', { extra: 1 }],
    ['another type', { t: 'x' }],
    ['a preview flag other than 1', { p: 2 }],
    ['a digest of the wrong length', { s: 'abc' }],
    ['an upper-case digest', { s: 'ABCDEF0123456789' }],
  ])('refuses to sign a payload with %s', async (_name, change) => {
    const { current, payload } = await fixture()
    const bad = { ...payload, ...change } as unknown as DecisionTokenPayload
    await expect(signDecisionToken(current, bad)).rejects.toThrow(CryptoInputError)
  })
})

describe('verifyDecisionToken', () => {
  const now = ISSUED_AT + 1000

  it('accepts a token for the visitor it was issued to', async () => {
    const { current, token, payload } = await fixture()
    expect(await verifyDecisionToken([current], token, { visitorId: VISITOR, now })).toEqual({
      ok: true,
      payload,
      preview: false,
    })
  })

  it('round-trips the preview flag and the holdout arm', async () => {
    const { current } = await fixture()
    const payload = await buildDecisionTokenPayload({ ...input, variantId: null, preview: true })
    const token = await signDecisionToken(current, payload)
    const result = await verifyDecisionToken([current], token, { visitorId: VISITOR, now })
    expect(result).toEqual({ ok: true, payload, preview: true })
  })

  it('accepts a token signed with the previous key and rejects one signed with an unknown key', async () => {
    const { current, previous, payload } = await fixture()
    const old = await signDecisionToken(previous, payload)
    expect((await verifyDecisionToken([current, previous], old, { visitorId: VISITOR, now })).ok).toBe(true)
    expect(await verifyDecisionToken([current], old, { visitorId: VISITOR, now })).toEqual({
      ok: false,
      reason: 'signature',
    })
    expect(await verifyDecisionToken([], old, { visitorId: VISITOR, now })).toEqual({
      ok: false,
      reason: 'signature',
    })
  })

  it('rejects a token of another environment', async () => {
    const { payload } = await fixture()
    const prod = await deriveTokenKey(CURRENT, 'prod')
    const dev = await deriveTokenKey(CURRENT, 'dev')
    const token = await signDecisionToken(dev, payload)
    expect((await verifyDecisionToken([prod], token, { visitorId: VISITOR, now })).ok).toBe(false)
  })

  it('rejects another visitor', async () => {
    const { current, token } = await fixture()
    expect(await verifyDecisionToken([current], token, { visitorId: OTHER_VISITOR, now })).toEqual({
      ok: false,
      reason: 'visitor',
    })
    for (const visitorId of ['', 'v'.repeat(65), undefined, null, 7]) {
      const result = await verifyDecisionToken([current], token, { visitorId: visitorId as string, now })
      expect(result).toEqual({ ok: false, reason: 'visitor' })
    }
  })

  it('expires exactly at the expiry second', async () => {
    const { current, token } = await fixture()
    const expiryMs = EXPIRY_SECONDS * 1000
    expect((await verifyDecisionToken([current], token, { visitorId: VISITOR, now: expiryMs - 1 })).ok).toBe(
      true,
    )
    expect(await verifyDecisionToken([current], token, { visitorId: VISITOR, now: expiryMs })).toEqual({
      ok: false,
      reason: 'expired',
    })
    expect(await verifyDecisionToken([current], token, { visitorId: VISITOR, now: expiryMs + 1 })).toEqual({
      ok: false,
      reason: 'expired',
    })
    expect((await verifyDecisionToken([current], token, { visitorId: VISITOR, now: Number.NaN })).ok).toBe(
      false,
    )
  })

  it('rejects a change to any single character', async () => {
    const { current, token } = await fixture()
    for (let index = 0; index < token.length; index += 1) {
      const replacement = token[index] === 'A' ? 'B' : 'A'
      const tampered = token.slice(0, index) + replacement + token.slice(index + 1)
      const result = await verifyDecisionToken([current], tampered, { visitorId: VISITOR, now })
      expect(result.ok, `character ${index}`).toBe(false)
    }
  })

  it('rejects swapped, truncated and extended parts', async () => {
    const { current, token, payload } = await fixture()
    const [body, mac] = token.split('.') as [string, string]
    const other = await signDecisionToken(current, { ...payload, r: 4 })
    const [otherBody, otherMac] = other.split('.') as [string, string]
    const candidates = [
      `${body}.${otherMac}`,
      `${otherBody}.${mac}`,
      `${mac}.${body}`,
      body,
      `${body}.`,
      `.${mac}`,
      `${body}.${mac}.`,
      `${body}.${mac}.${mac}`,
      `${body}..${mac}`,
      `${body}.${mac.slice(0, 42)}`,
      `${body}.${mac}A`,
      `${body}.${mac}=`,
      ` ${token}`,
      `${token}\n`,
      token.replace('.', ':'),
    ]
    for (const candidate of candidates) {
      const result = await verifyDecisionToken([current], candidate, { visitorId: VISITOR, now })
      expect(result.ok, candidate).toBe(false)
    }
  })

  it('rejects a correctly signed body that is not a decision token payload', async () => {
    const { current, payload } = await fixture()
    const bodies = [
      encodeBody({ ...payload, t: 'x' }),
      encodeBody({ ...payload, extra: true }),
      encodeBody({ ...payload, p: 0 }),
      encodeBody({ ...payload, x: `${EXPIRY_SECONDS}` }),
      encodeBody({ ...payload, x: undefined }),
      encodeBody({ ...payload, s: undefined }),
      encodeBody([payload]),
      encodeBody('null'),
      encodeBody('not json'),
      encodeBody(`{"__proto__":${JSON.stringify(payload)}}`),
      base64UrlEncode(new Uint8Array([0xff, 0xfe])),
    ]
    for (const body of bodies) {
      const result = await verifyDecisionToken([current], signRaw(body), { visitorId: VISITOR, now })
      expect(result, body).toEqual({ ok: false, reason: 'malformed' })
    }
  })

  it('accepts a correctly signed payload produced by an independent implementation', async () => {
    const { current, payload } = await fixture()
    const result = await verifyDecisionToken([current], signRaw(encodeBody(payload)), {
      visitorId: VISITOR,
      now,
    })
    expect(result.ok).toBe(true)
  })

  it.each([
    undefined,
    null,
    7,
    {},
    [],
    '',
    '.',
    'a.b',
    'x'.repeat(1025),
    `${'A'.repeat(600)}.${'A'.repeat(600)}`,
  ])('returns a failure for the input %j without throwing', async (token) => {
    const { current } = await fixture()
    expect(await verifyDecisionToken([current], token, { visitorId: VISITOR, now })).toEqual({
      ok: false,
      reason: 'malformed',
    })
  })
})
