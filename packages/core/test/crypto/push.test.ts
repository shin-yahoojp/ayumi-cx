import { createDecipheriv, createHash, createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { base64Encode, base64UrlDecode, base64UrlEncode, utf8Encode } from '../../src/conventions/index.js'
import {
  CryptoInputError,
  PUSH_OPEN_TOKEN_TTL_SECONDS,
  buildPushOpenTokenPayload,
  deriveKeys,
  deriveTokenKey,
  openPushToken,
  pushReceiptHash,
  pushTokenIndex,
  sealPushToken,
  signPushOpenToken,
  verifyPushOpenToken,
} from '../../src/crypto/index.js'

const MASTER = base64Encode(new Uint8Array(32).map((_, index) => index + 1))
const CURRENT = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
const PREVIOUS = base64Encode(new Uint8Array(32).fill(0x5a))
const VISITOR = '3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60'
const OTHER_VISITOR = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'
const PUSH_ID = 'psh_01jd0000000000000000000001'
const ISSUED_AT = 1_796_117_400_123
const EXPIRES_MS = (Math.floor(ISSUED_AT / 1000) + PUSH_OPEN_TOKEN_TTL_SECONDS) * 1000
const FCM_TOKEN = `fExample-token_1:APA91b${'Q'.repeat(140)}`

function rawTokenKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'base64'), 'prod', 'ayumi/token/v1', 32))
}

function signRaw(payload: unknown): string {
  const body = base64UrlEncode(utf8Encode(JSON.stringify(payload)))
  return `${body}.${createHmac('sha256', rawTokenKey(CURRENT)).update(body, 'utf8').digest('base64url')}`
}

function rawMasterKey(purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(MASTER, 'base64'), 'prod', `ayumi/${purpose}/v1`, 32))
}

async function tokenFixture() {
  const current = await deriveTokenKey(CURRENT, 'prod')
  const previous = await deriveTokenKey(PREVIOUS, 'prod')
  const payload = await buildPushOpenTokenPayload({
    pushCampaignId: PUSH_ID,
    visitorId: VISITOR,
    issuedAt: ISSUED_AT,
  })
  return { current, previous, payload, token: await signPushOpenToken(current, payload) }
}

describe('the push open token', () => {
  it('carries the fields of §7.15 with an expiry 30 days after issue', async () => {
    const { payload } = await tokenFixture()
    const digest = createHash('sha256').update(VISITOR).digest('hex').slice(0, 16)
    expect(payload).toEqual({ t: 'p', c: PUSH_ID, s: digest, i: ISSUED_AT, x: EXPIRES_MS / 1000 })
  })

  it('is the canonical JSON signed with HMAC-SHA-256 under K_token', async () => {
    const { payload, token } = await tokenFixture()
    const canonical = `{"c":"${PUSH_ID}","i":${ISSUED_AT},"s":"${payload.s}","t":"p","x":${payload.x}}`
    const body = base64UrlEncode(utf8Encode(canonical))
    const mac = createHmac('sha256', rawTokenKey(CURRENT)).update(body, 'utf8').digest('base64url')
    expect(token).toBe(`${body}.${mac}`)
  })

  it('verifies under the current and the previous key', async () => {
    const { current, previous, payload, token } = await tokenFixture()
    const context = { visitorId: VISITOR, now: ISSUED_AT }
    expect(await verifyPushOpenToken([current], token, context)).toEqual({ ok: true, payload })
    const fromPrevious = await signPushOpenToken(previous, payload)
    expect(await verifyPushOpenToken([current, previous], fromPrevious, context)).toEqual({
      ok: true,
      payload,
    })
  })

  it('refuses a token of another key, visitor or time', async () => {
    const { current, previous, payload, token } = await tokenFixture()
    const fromPrevious = await signPushOpenToken(previous, payload)
    expect(
      await verifyPushOpenToken([current], fromPrevious, { visitorId: VISITOR, now: ISSUED_AT }),
    ).toEqual({
      ok: false,
      reason: 'signature',
    })
    expect(await verifyPushOpenToken([current], token, { visitorId: OTHER_VISITOR, now: ISSUED_AT })).toEqual(
      {
        ok: false,
        reason: 'visitor',
      },
    )
    expect(await verifyPushOpenToken([current], token, { visitorId: VISITOR, now: EXPIRES_MS })).toEqual({
      ok: false,
      reason: 'expired',
    })
    expect(await verifyPushOpenToken([current], token, { visitorId: VISITOR, now: EXPIRES_MS - 1 })).toEqual({
      ok: true,
      payload,
    })
    expect(await verifyPushOpenToken([current], token, { visitorId: VISITOR, now: Number.NaN })).toEqual({
      ok: false,
      reason: 'expired',
    })
  })

  it('refuses a signed payload that is a decision token, has another field or misses one', async () => {
    const { current, payload } = await tokenFixture()
    const context = { visitorId: VISITOR, now: ISSUED_AT }
    for (const forged of [
      { ...payload, t: 'd' },
      { ...payload, p: 1 },
      { ...payload, c: 'cmp_01jd0000000000000000000001' },
      { t: 'p', c: PUSH_ID, s: payload.s, i: ISSUED_AT },
      { ...payload, s: payload.s.toUpperCase() },
    ]) {
      expect(await verifyPushOpenToken([current], signRaw(forged), context)).toEqual({
        ok: false,
        reason: 'malformed',
      })
    }
  })

  it('refuses tokens that are not two base64url parts', async () => {
    const { current, token } = await tokenFixture()
    const context = { visitorId: VISITOR, now: ISSUED_AT }
    for (const malformed of [undefined, 42, '', 'a', `${token}.x`, `${token}=`, 'a'.repeat(2000)]) {
      expect((await verifyPushOpenToken([current], malformed, context)).ok).toBe(false)
    }
    const [body, mac] = token.split('.')
    const flipped = `${body}.${(mac ?? '').startsWith('A') ? 'B' : 'A'}${(mac ?? '').slice(1)}`
    expect(await verifyPushOpenToken([current], flipped, context)).toEqual({ ok: false, reason: 'signature' })
  })

  it('refuses to build a payload for input that is not valid', async () => {
    await expect(
      buildPushOpenTokenPayload({
        pushCampaignId: 'cmp_01jd0000000000000000000001',
        visitorId: VISITOR,
        issuedAt: 1,
      }),
    ).rejects.toThrow(CryptoInputError)
    await expect(
      buildPushOpenTokenPayload({ pushCampaignId: PUSH_ID, visitorId: 'not a visitor', issuedAt: 1 }),
    ).rejects.toThrow(CryptoInputError)
    await expect(
      buildPushOpenTokenPayload({ pushCampaignId: PUSH_ID, visitorId: VISITOR, issuedAt: -1 }),
    ).rejects.toThrow(CryptoInputError)
  })
})

describe('the sealed push token', () => {
  it('is t1. and AES-256-GCM under K_push_field with the visitor in the associated data', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    const nonce = new Uint8Array(12).fill(7)
    const sealed = await sealPushToken(keys.pushField, FCM_TOKEN, VISITOR, nonce)
    expect(sealed.startsWith('t1.')).toBe(true)
    const bytes = base64UrlDecode(sealed.slice(3)) ?? new Uint8Array()
    expect([...bytes.slice(0, 12)]).toEqual([...nonce])
    const decipher = createDecipheriv('aes-256-gcm', rawMasterKey('push-field'), nonce)
    decipher.setAAD(Buffer.from(`ayumi:push-token:v1\n${VISITOR}`, 'utf8'))
    decipher.setAuthTag(bytes.slice(-16))
    const opened = Buffer.concat([decipher.update(bytes.slice(12, -16)), decipher.final()])
    expect(opened.toString('utf8')).toBe(FCM_TOKEN)
    expect(await openPushToken(keys.pushField, sealed, VISITOR)).toBe(FCM_TOKEN)
  })

  it('uses a fresh nonce for every seal', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    const first = await sealPushToken(keys.pushField, FCM_TOKEN, VISITOR)
    const second = await sealPushToken(keys.pushField, FCM_TOKEN, VISITOR)
    expect(first).not.toBe(second)
  })

  it('opens to nothing for another visitor, another key, a changed byte or another shape', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    const other = await deriveKeys(MASTER, 'stage')
    const sealed = await sealPushToken(keys.pushField, FCM_TOKEN, VISITOR)
    expect(await openPushToken(keys.pushField, sealed, OTHER_VISITOR)).toBeNull()
    expect(await openPushToken(other.pushField, sealed, VISITOR)).toBeNull()
    const bytes = base64UrlDecode(sealed.slice(3)) ?? new Uint8Array()
    bytes[20] = (bytes[20] ?? 0) ^ 1
    expect(await openPushToken(keys.pushField, `t1.${base64UrlEncode(bytes)}`, VISITOR)).toBeNull()
    for (const shape of [
      undefined,
      7,
      '',
      't2.' + sealed.slice(3),
      sealed.slice(3),
      't1.!!',
      `t1.${'A'.repeat(9000)}`,
    ]) {
      expect(await openPushToken(keys.pushField, shape, VISITOR)).toBeNull()
    }
    expect(await openPushToken(keys.pushField, sealed, 'not a visitor')).toBeNull()
  })

  it('refuses to seal a token outside the FCM token pattern or for an invalid visitor', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    for (const token of ['a'.repeat(31), 'a'.repeat(4097), `${'a'.repeat(40)} `, `${'a'.repeat(40)}/`]) {
      await expect(sealPushToken(keys.pushField, token, VISITOR)).rejects.toThrow(CryptoInputError)
    }
    await expect(sealPushToken(keys.pushField, FCM_TOKEN, 'x')).rejects.toThrow(CryptoInputError)
  })
})

describe('the push token index and the receipt hash', () => {
  it('indexes a token by HMAC-SHA-256 under K_push_index in lower-case hexadecimal', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    const expected = createHmac('sha256', rawMasterKey('push-index')).update(FCM_TOKEN).digest('hex')
    expect(await pushTokenIndex(keys.pushIndex, FCM_TOKEN)).toBe(expected)
    await expect(pushTokenIndex(keys.pushIndex, 'short')).rejects.toThrow(CryptoInputError)
  })

  it('hashes a visitor into the first 8 bytes of HMAC-SHA-256 under K_push_receipt', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    const expected = createHmac('sha256', rawMasterKey('push-receipt'))
      .update(VISITOR)
      .digest()
      .subarray(0, 8)
    expect([...(await pushReceiptHash(keys.pushReceipt, VISITOR))]).toEqual([...expected])
    await expect(pushReceiptHash(keys.pushReceipt, '')).rejects.toThrow(CryptoInputError)
  })
})
