import { base64UrlEncode, utf8Encode } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import type { PublishedKey } from '../../src/kernel/ports/identity-issuer.js'
import { MAX_ID_TOKEN_UNITS, verifyIdToken } from '../../src/modules/auth/id-token.js'
import type { IdTokenExpectations } from '../../src/modules/auth/id-token.js'
import { TEST_CLIENT_ID, TEST_ISSUER, createSigningKey, idTokenClaims, signToken } from '../support/oidc.js'

const NOW_MS = Date.parse('2026-12-01T00:00:00.000Z')
const NONCE = 'nonce-value-0123456789'
const EXPECTED: IdTokenExpectations = {
  issuer: TEST_ISSUER,
  clientId: TEST_CLIENT_ID,
  nonce: NONCE,
  nowMs: NOW_MS,
}

const es256 = await createSigningKey('ES256', 'ec-1')
const rs256 = await createSigningKey('RS256', 'rsa-1')
const other = await createSigningKey('ES256', 'ec-1')

function keySource(keys: readonly PublishedKey[], refreshed: readonly PublishedKey[] = keys) {
  const requests: boolean[] = []
  return {
    requests,
    source: (refresh: boolean) => {
      requests.push(refresh)
      return Promise.resolve(refresh ? refreshed : keys)
    },
  }
}

function claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return idTokenClaims(NOW_MS, NONCE, overrides)
}

async function verify(token: string, keys: readonly PublishedKey[] = [es256.published, rs256.published]) {
  return verifyIdToken(token, EXPECTED, keySource(keys).source)
}

function unsigned(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  signature = 'AAAA',
): string {
  const encode = (value: unknown) => base64UrlEncode(utf8Encode(JSON.stringify(value)))
  return `${encode(header)}.${encode(payload)}.${signature}`
}

describe('verifyIdToken', () => {
  it('accepts ES256 and RS256 tokens and returns the lower-cased e-mail address', async () => {
    expect(await verify(await signToken(es256, claims({ email: 'Owner@Example.com' })))).toEqual({
      ok: true,
      email: 'owner@example.com',
    })
    expect(await verify(await signToken(rs256, claims()))).toEqual({ ok: true, email: 'owner@example.com' })
  })

  it('refuses a signature made by another key', async () => {
    expect(await verify(await signToken(other, claims()))).toEqual({ ok: false, reason: 'signature' })
  })

  it('refuses a token whose payload was changed after signing', async () => {
    const [header = '', , signature = ''] = (await signToken(es256, claims())).split('.')
    const forged = `${header}.${base64UrlEncode(utf8Encode(JSON.stringify(claims({ email: 'x@example.com' }))))}.${signature}`
    expect(await verify(forged)).toEqual({ ok: false, reason: 'signature' })
  })

  it.each([
    [{ alg: 'none' }, 'alg'],
    [{ alg: 'HS256' }, 'alg'],
    [{ alg: 'ES384' }, 'alg'],
    [{ alg: 'ES256', crit: ['exp'] }, 'alg'],
  ])('refuses the header %j', async (header, reason) => {
    expect(await verify(unsigned({ kid: 'ec-1', ...header }, claims()))).toEqual({ ok: false, reason })
  })

  it.each(['', 'a.b', 'a.b.c.d', 'a.b.c=', 'a+b.c.d', `${'a'.repeat(MAX_ID_TOKEN_UNITS)}.b.c`])(
    'refuses the malformed token %#',
    async (token) => {
      expect((await verify(token)).ok).toBe(false)
    },
  )

  it.each([
    [{ iss: 'https://id.example.com/other' }, 'iss'],
    [{ iss: `${TEST_ISSUER}/` }, 'iss'],
    [{ aud: 'another-client' }, 'aud'],
    [{ aud: ['another-client'] }, 'aud'],
    [{ aud: [TEST_CLIENT_ID, 'another-client'] }, 'aud'],
    [{ aud: [TEST_CLIENT_ID, 'another-client'], azp: 'another-client' }, 'aud'],
    [{ azp: 'another-client' }, 'aud'],
    [{ exp: Math.floor(NOW_MS / 1000) - 61 }, 'time'],
    [{ exp: '1999999999' }, 'time'],
    [{ iat: Math.floor(NOW_MS / 1000) + 61 }, 'time'],
    [{ iat: Math.floor(NOW_MS / 1000) - 601 }, 'time'],
    [{ nonce: 'another-nonce' }, 'nonce'],
    [{ nonce: undefined }, 'nonce'],
    [{ sub: '' }, 'sub'],
    [{ email_verified: false }, 'email_verified'],
    [{ email_verified: 'true' }, 'email_verified'],
    [{ email_verified: undefined }, 'email_verified'],
    [{ email: 'not an address' }, 'email'],
    [{ email: undefined }, 'email'],
  ])('refuses the claims %j', async (overrides, reason) => {
    expect(await verify(await signToken(es256, claims(overrides)))).toEqual({ ok: false, reason })
  })

  it('accepts several audiences when the authorized party is the client', async () => {
    const token = await signToken(es256, claims({ aud: [TEST_CLIENT_ID, 'api'], azp: TEST_CLIENT_ID }))
    expect((await verify(token)).ok).toBe(true)
  })

  it('accepts the clock skew of 60 seconds and ignores the methods the issuer reports', async () => {
    const now = Math.floor(NOW_MS / 1000)
    const token = await signToken(es256, claims({ exp: now - 59, iat: now + 59, amr: ['pwd'], acr: '0' }))
    expect((await verify(token)).ok).toBe(true)
  })

  it('fetches the key set again for an unknown key id', async () => {
    const rotated = await createSigningKey('ES256', 'ec-2')
    const keys = keySource([es256.published], [es256.published, rotated.published])
    expect((await verifyIdToken(await signToken(rotated, claims()), EXPECTED, keys.source)).ok).toBe(true)
    expect(keys.requests).toEqual([false, true])
  })

  it('refuses a key id that the key set does not contain even after fetching it again', async () => {
    const keys = keySource([es256.published])
    const token = await signToken(es256, claims(), { kid: 'missing' })
    expect(await verifyIdToken(token, EXPECTED, keys.source)).toEqual({ ok: false, reason: 'key' })
    expect(keys.requests).toEqual([false, true])
  })

  it('uses the only fitting key when the header has no key id', async () => {
    const token = await signToken(es256, claims(), { kid: undefined })
    expect((await verify(token, [es256.published, rs256.published])).ok).toBe(true)
    const second = await createSigningKey('ES256', 'ec-3')
    expect(await verify(token, [es256.published, second.published])).toEqual({ ok: false, reason: 'key' })
  })

  it('refuses keys of the wrong type, use, algorithm or size', async () => {
    const token = await signToken(es256, claims())
    expect(await verify(token, [{ ...es256.published, use: 'enc' }])).toEqual({ ok: false, reason: 'key' })
    expect(await verify(token, [{ ...es256.published, alg: 'RS256' }])).toEqual({ ok: false, reason: 'key' })
    expect(await verify(token, [{ ...es256.published, crv: 'P-384' }])).toEqual({ ok: false, reason: 'key' })
    const small = await createSigningKey('RS256', 'rsa-small', 1024)
    expect(await verify(await signToken(small, claims()), [small.published])).toEqual({
      ok: false,
      reason: 'key',
    })
  })

  it('refuses an RS256 header that points at an EC key', async () => {
    const token = unsigned({ alg: 'RS256', kid: 'ec-1' }, claims())
    expect(await verify(token, [es256.published])).toEqual({ ok: false, reason: 'key' })
  })
})
