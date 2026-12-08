import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { base64Encode } from '../../src/conventions/index.js'
import {
  CryptoInputError,
  IDENTITY_PROOF_MAX_AHEAD_MS,
  SecretFormatError,
  createIdentityProof,
  importSecretKey,
  verifyIdentityProof,
} from '../../src/crypto/index.js'

const SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
const PREVIOUS = base64Encode(new Uint8Array(32).fill(0xa5))
const VISITOR = '3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60'
const OTHER_VISITOR = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'
const EXPIRY = 1_800_000_000
const UNBOUND = 'v1.1800000000.LinTWKhg-W81Mw4ka5FYGUzTS0mnd9IXqdVND0BO8Ro'
const BOUND = 'v1.1800000000.wo8eN52QWHUKOGtHk3wEC7HCPrtK3epXVa2LfzCfQho'

const base = { environment: 'prod', userId: 'user-123', expiry: EXPIRY }
const context = { environment: 'prod', userId: 'user-123', visitorId: VISITOR, now: EXPIRY * 1000 - 60_000 }

describe('createIdentityProof', () => {
  it('reproduces the specification vector with an empty binding', async () => {
    expect(await createIdentityProof(SECRET, base)).toBe(UNBOUND)
    expect(await createIdentityProof(SECRET, { ...base, binding: '' })).toBe(UNBOUND)
  })

  it('reproduces the specification vector with a visitor binding', async () => {
    expect(await createIdentityProof(SECRET, { ...base, binding: VISITOR })).toBe(BOUND)
  })

  it('agrees with a plain HMAC over the documented message', async () => {
    const message = `ayumi:identity:v1\nprod\nuser-123\n${EXPIRY}\n`
    const mac = createHmac('sha256', Buffer.from(SECRET, 'base64'))
      .update(message, 'utf8')
      .digest('base64url')
    expect(UNBOUND).toBe(`v1.${EXPIRY}.${mac}`)
  })

  it('uses the decoded bytes of the secret, never its text', async () => {
    const textKeyed = createHmac('sha256', SECRET)
      .update(`ayumi:identity:v1\nprod\nuser-123\n${EXPIRY}\n`)
      .digest()
    expect(UNBOUND.endsWith(textKeyed.toString('base64url'))).toBe(false)
  })

  it('accepts an imported key as well as the secret text', async () => {
    expect(await createIdentityProof(await importSecretKey(SECRET), base)).toBe(UNBOUND)
  })

  it('signs the trimmed user id', async () => {
    expect(await createIdentityProof(SECRET, { ...base, userId: '  user-123\n' })).toBe(UNBOUND)
  })

  it.each([
    ['an unknown environment form', { environment: 'Prod' }, 'invalid_environment'],
    ['an environment with a line break', { environment: 'prod\nx' }, 'invalid_environment'],
    ['an empty user id', { userId: '   ' }, 'invalid_user_id'],
    ['a user id with a line break', { userId: 'user\n123' }, 'invalid_user_id'],
    ['an over-long user id', { userId: 'u'.repeat(257) }, 'invalid_user_id'],
    ['a binding that is not a visitor id', { binding: 'short' }, 'invalid_binding'],
    ['a binding with a line break', { binding: `${VISITOR}\n` }, 'invalid_binding'],
    ['a zero expiry', { expiry: 0 }, 'invalid_expiry'],
    ['a negative expiry', { expiry: -5 }, 'invalid_expiry'],
    ['a fractional expiry', { expiry: 1.5 }, 'invalid_expiry'],
    ['an expiry in milliseconds', { expiry: EXPIRY * 1000 }, 'invalid_expiry'],
    ['an infinite expiry', { expiry: Number.POSITIVE_INFINITY }, 'invalid_expiry'],
  ])('rejects %s', async (_name, change, code) => {
    const attempt = createIdentityProof(SECRET, { ...base, ...change })
    await expect(attempt).rejects.toThrow(CryptoInputError)
    await expect(attempt).rejects.toMatchObject({ code })
  })

  it('rejects a secret in the wrong form', async () => {
    await expect(createIdentityProof('too-short', base)).rejects.toThrow(SecretFormatError)
    await expect(createIdentityProof(SECRET.replace('=', ''), base)).rejects.toThrow(SecretFormatError)
  })
})

describe('verifyIdentityProof', () => {
  it('accepts the unbound vector for any visitor', async () => {
    expect(await verifyIdentityProof([SECRET], UNBOUND, context)).toEqual({
      ok: true,
      bound: false,
      expiry: EXPIRY,
    })
    const other = await verifyIdentityProof([SECRET], UNBOUND, { ...context, visitorId: OTHER_VISITOR })
    expect(other.ok).toBe(true)
  })

  it('accepts the bound vector only for its visitor', async () => {
    expect(await verifyIdentityProof([SECRET], BOUND, context)).toEqual({
      ok: true,
      bound: true,
      expiry: EXPIRY,
    })
    expect(await verifyIdentityProof([SECRET], BOUND, { ...context, visitorId: OTHER_VISITOR })).toEqual({
      ok: false,
      reason: 'signature',
    })
  })

  it('accepts the current and the previous secret, as text or as imported keys', async () => {
    const old = await createIdentityProof(PREVIOUS, base)
    expect((await verifyIdentityProof([SECRET, PREVIOUS], old, context)).ok).toBe(true)
    expect((await verifyIdentityProof([PREVIOUS, SECRET], UNBOUND, context)).ok).toBe(true)
    expect((await verifyIdentityProof([await importSecretKey(SECRET)], UNBOUND, context)).ok).toBe(true)
    expect(await verifyIdentityProof([SECRET], old, context)).toEqual({ ok: false, reason: 'signature' })
    expect(await verifyIdentityProof([], UNBOUND, context)).toEqual({ ok: false, reason: 'signature' })
  })

  it('rejects another user and another environment', async () => {
    expect(await verifyIdentityProof([SECRET], UNBOUND, { ...context, userId: 'user-124' })).toEqual({
      ok: false,
      reason: 'signature',
    })
    expect(await verifyIdentityProof([SECRET], UNBOUND, { ...context, environment: 'dev' })).toEqual({
      ok: false,
      reason: 'signature',
    })
  })

  it('trims the user id before it compares', async () => {
    expect((await verifyIdentityProof([SECRET], UNBOUND, { ...context, userId: ' user-123 ' })).ok).toBe(true)
  })

  it('needs an expiry in the future', async () => {
    const at = (now: number) => verifyIdentityProof([SECRET], UNBOUND, { ...context, now })
    expect((await at(EXPIRY * 1000 - 1)).ok).toBe(true)
    expect(await at(EXPIRY * 1000)).toEqual({ ok: false, reason: 'expired' })
    expect(await at(EXPIRY * 1000 + 1)).toEqual({ ok: false, reason: 'expired' })
    expect((await at(Number.NaN)).ok).toBe(false)
  })

  it('accepts an expiry at most 24 hours 5 minutes ahead', async () => {
    expect(IDENTITY_PROOF_MAX_AHEAD_MS).toBe((24 * 60 + 5) * 60 * 1000)
    const at = (now: number) => verifyIdentityProof([SECRET], UNBOUND, { ...context, now })
    const limit = EXPIRY * 1000 - IDENTITY_PROOF_MAX_AHEAD_MS
    expect((await at(limit + 1)).ok).toBe(true)
    expect((await at(limit)).ok).toBe(true)
    expect(await at(limit - 1)).toEqual({ ok: false, reason: 'too_far_ahead' })
  })

  it('rejects a change to any single character', async () => {
    for (const proof of [UNBOUND, BOUND]) {
      for (let index = 0; index < proof.length; index += 1) {
        const replacement = proof[index] === '1' ? '2' : '1'
        const tampered = proof.slice(0, index) + replacement + proof.slice(index + 1)
        const result = await verifyIdentityProof([SECRET], tampered, context)
        expect(result.ok, `character ${index} of ${proof}`).toBe(false)
      }
    }
  })

  it('rejects a proof whose expiry was moved, even with the original MAC', async () => {
    const mac = UNBOUND.split('.')[2]!
    const result = await verifyIdentityProof([SECRET], `v1.${EXPIRY + 1}.${mac}`, context)
    expect(result).toEqual({ ok: false, reason: 'signature' })
  })

  it.each([
    undefined,
    null,
    7,
    {},
    '',
    'v1',
    'v1..',
    'v1.1800000000',
    'v1.1800000000.',
    `v2.1800000000.${UNBOUND.split('.')[2]!}`,
    `V1.1800000000.${UNBOUND.split('.')[2]!}`,
    `v1.01800000000.${UNBOUND.split('.')[2]!}`,
    `v1.+1800000000.${UNBOUND.split('.')[2]!}`,
    `v1.1800000000.0.${UNBOUND.split('.')[2]!}`,
    `v1.1.8e9.${UNBOUND.split('.')[2]!}`,
    `v1.1800000000000.${UNBOUND.split('.')[2]!}`,
    `v1.१८००००००००.${UNBOUND.split('.')[2]!}`,
    `${UNBOUND}=`,
    `${UNBOUND}A`,
    UNBOUND.slice(0, -1),
    ` ${UNBOUND}`,
    `${UNBOUND}\n`,
    `${UNBOUND}.x`,
    'v1.1800000000.'.padEnd(200, 'A'),
  ])('returns malformed for %j without throwing', async (proof) => {
    expect(await verifyIdentityProof([SECRET], proof, context)).toEqual({ ok: false, reason: 'malformed' })
  })

  it.each([
    ['an invalid user id', { userId: '' }],
    ['a user id with a control character', { userId: 'user\n123' }],
    ['an invalid environment', { environment: 'PROD' }],
    ['an invalid visitor id', { visitorId: 'short' }],
    ['a visitor id with a line break', { visitorId: `${VISITOR}\n` }],
  ])('fails closed for %s', async (_name, change) => {
    expect(await verifyIdentityProof([SECRET], UNBOUND, { ...context, ...change })).toEqual({
      ok: false,
      reason: 'malformed',
    })
  })

  it('cannot be confused by moving text between the user id and the binding', async () => {
    const proof = await createIdentityProof(SECRET, { ...base, userId: 'user', binding: VISITOR })
    const shifted = { ...context, userId: `user\n${EXPIRY}\n${VISITOR}` }
    expect((await verifyIdentityProof([SECRET], proof, shifted)).ok).toBe(false)
  })
})
