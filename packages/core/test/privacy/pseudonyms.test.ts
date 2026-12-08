import { createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { base64Encode } from '../../src/conventions/index.js'
import { deriveKeys } from '../../src/crypto/index.js'
import { PSEUDONYM_PREFIX } from '../../src/model/limits.js'
import {
  BUILT_IN_PII_KEYS,
  PrivacyError,
  hashedValue,
  isPiiKey,
  normalizePiiKey,
  userKey,
} from '../../src/privacy/index.js'

const MASTER = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
const OTHER = base64Encode(new Uint8Array(32).fill(0x33))

function reference(purpose: string, environment: string, message: string): string {
  const key = Buffer.from(
    hkdfSync('sha256', Buffer.from(MASTER, 'base64'), environment, `ayumi/${purpose}/v1`, 32),
  )
  return `k1.${createHmac('sha256', key).update(message, 'utf8').digest('base64url')}`
}

describe('userKey', () => {
  it('is "k1." + base64url(HMAC-SHA-256(K_user, trimmed user id))', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    const key = await userKey(keys, 'user-123')
    expect(key).toBe(reference('user', 'prod', 'user-123'))
    expect(key).toMatch(/^k1\.[A-Za-z0-9_-]{43}$/)
    expect(PSEUDONYM_PREFIX).toBe('k1.')
  })

  it('trims the user id', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    expect(await userKey(keys, '  user-123\n')).toBe(await userKey(keys, 'user-123'))
  })

  it('is stable, and differs per user, per environment and per master secret', async () => {
    const prod = await deriveKeys(MASTER, 'prod')
    const again = await deriveKeys(MASTER, 'prod')
    const dev = await deriveKeys(MASTER, 'dev')
    const other = await deriveKeys(OTHER, 'prod')
    const key = await userKey(prod, 'user-123')
    expect(await userKey(again, 'user-123')).toBe(key)
    expect(await userKey(prod, 'user-124')).not.toBe(key)
    expect(await userKey(prod, 'User-123')).not.toBe(key)
    expect(await userKey(dev, 'user-123')).not.toBe(key)
    expect(await userKey(other, 'user-123')).not.toBe(key)
  })

  it('does not use another purpose key', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    const key = await userKey(keys, 'user-123')
    expect(await userKey({ user: keys.property }, 'user-123')).not.toBe(key)
    expect(await userKey({ user: keys.csrf }, 'user-123')).not.toBe(key)
  })

  it('never contains the user id', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    for (const userId of ['user-123', 'mika@example.com', 'AbCdEf', '42']) {
      const key = await userKey(keys, userId)
      expect(key).not.toContain(userId)
      expect(key.toLowerCase()).not.toContain(userId.toLowerCase())
      expect(key).not.toContain(Buffer.from(userId).toString('base64url'))
    }
  })

  it.each(['', '   ', 'a\nb', 'u'.repeat(257)])('rejects the user id %j', async (userId) => {
    const keys = await deriveKeys(MASTER, 'prod')
    await expect(userKey(keys, userId)).rejects.toThrow(PrivacyError)
  })

  it('rejects a user id that is not text', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    await expect(userKey(keys, 42 as unknown as string)).rejects.toThrow(PrivacyError)
  })
})

describe('hashedValue', () => {
  it('hashes key + "\\n" + text under K_property', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    expect(await hashedValue(keys, 'email', 'mika@example.com')).toEqual({
      hashed: reference('property', 'prod', 'email\nmika@example.com'),
    })
  })

  it('uses the canonical JSON of numbers and booleans', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    expect(await hashedValue(keys, 'phone', 1e21)).toEqual({
      hashed: reference('property', 'prod', 'phone\n1e+21'),
    })
    expect(await hashedValue(keys, 'phone', 815_550_100)).toEqual({
      hashed: reference('property', 'prod', 'phone\n815550100'),
    })
    expect(await hashedValue(keys, 'phone', -0)).toEqual({
      hashed: reference('property', 'prod', 'phone\n0'),
    })
    expect(await hashedValue(keys, 'name', true)).toEqual({
      hashed: reference('property', 'prod', 'name\ntrue'),
    })
    expect(await hashedValue(keys, 'name', 0.1)).toEqual({
      hashed: reference('property', 'prod', 'name\n0.1'),
    })
  })

  it('gives a number and its text the same pseudonym, as the formula says', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    expect(await hashedValue(keys, 'phone', 42)).toEqual(await hashedValue(keys, 'phone', '42'))
  })

  it('differs per key name, per value, per environment and per purpose key', async () => {
    const prod = await deriveKeys(MASTER, 'prod')
    const dev = await deriveKeys(MASTER, 'dev')
    const { hashed } = await hashedValue(prod, 'email', 'mika@example.com')
    expect((await hashedValue(prod, 'mail', 'mika@example.com')).hashed).not.toBe(hashed)
    expect((await hashedValue(prod, 'email', 'mika@example.org')).hashed).not.toBe(hashed)
    expect((await hashedValue(dev, 'email', 'mika@example.com')).hashed).not.toBe(hashed)
    expect((await hashedValue({ property: prod.user }, 'email', 'mika@example.com')).hashed).not.toBe(hashed)
    expect((await hashedValue(prod, 'email', 'mika@example.com')).hashed).toBe(hashed)
  })

  it('never contains the value and always has the fixed shape', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    for (const value of ['mika@example.com', 'Mika Sato', '', 'x'.repeat(256)]) {
      const result = await hashedValue(keys, 'name', value)
      expect(Object.keys(result)).toEqual(['hashed'])
      expect(result.hashed).toMatch(/^k1\.[A-Za-z0-9_-]{43}$/)
      if (value.length > 3) expect(result.hashed).not.toContain(value)
    }
  })

  it('cannot be confused by moving text between the key and the value', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    await expect(hashedValue(keys, 'a\nb', 'c')).rejects.toThrow(PrivacyError)
    expect(await hashedValue(keys, 'a', 'b\nc')).toEqual({ hashed: reference('property', 'prod', 'a\nb\nc') })
  })

  it.each(['', '1a', 'a-b', '__proto__', 'constructor', 'x'.repeat(65)])(
    'rejects the key %j',
    async (key) => {
      const keys = await deriveKeys(MASTER, 'prod')
      await expect(hashedValue(keys, key, 'v')).rejects.toThrow(PrivacyError)
    },
  )

  it('rejects values that are not scalars', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, null, undefined, {}, []]) {
      await expect(hashedValue(keys, 'name', value as never)).rejects.toThrow(PrivacyError)
    }
    await expect(hashedValue(keys, 'name', 'ok')).resolves.toBeDefined()
  })
})

describe('isPiiKey', () => {
  it('knows the built-in list', () => {
    expect(BUILT_IN_PII_KEYS).toHaveLength(26)
    for (const key of BUILT_IN_PII_KEYS) expect(isPiiKey(key)).toBe(true)
  })

  it.each([
    'email',
    'Email',
    'EMAIL',
    'e_mail',
    'e-mail',
    'E_Mail_Address',
    'emailAddress',
    'first_name',
    'firstName',
    'FIRST-NAME',
    'date_of_birth',
    'DOB',
    'ip_address',
    'zip_code',
    'phone_number',
    '__name__',
    'n_a_m_e',
  ])('treats %j as a direct identifier', (key) => {
    expect(isPiiKey(key)).toBe(true)
  })

  it.each([
    'plan',
    'emails',
    'email2',
    'nameplate',
    'company_name',
    'shipping_city',
    'ips',
    '',
    'ｅmail',
    'İp',
  ])('does not treat %j as a direct identifier', (key) => {
    expect(isPiiKey(key)).toBe(false)
  })

  it('folds ASCII letters only', () => {
    expect(normalizePiiKey('E-Mail_Address')).toBe('emailaddress')
    expect(normalizePiiKey('ÉMAIL')).toBe('Émail')
    expect(isPiiKey('NAME')).toBe(true)
  })

  it('adds operator keys with the same comparison', () => {
    const config = { piiKeys: ['member_no', 'LINE-ID'] }
    expect(isPiiKey('member_no', config)).toBe(true)
    expect(isPiiKey('MemberNo', config)).toBe(true)
    expect(isPiiKey('line_id', config)).toBe(true)
    expect(isPiiKey('member', config)).toBe(false)
    expect(isPiiKey('member_no')).toBe(false)
  })

  it('exempts only the exact key the operator named', () => {
    const config = { plainKeys: ['first_name'] }
    expect(isPiiKey('first_name', config)).toBe(false)
    expect(isPiiKey('firstName', config)).toBe(true)
    expect(isPiiKey('FIRST_NAME', config)).toBe(true)
    expect(isPiiKey('firstname', config)).toBe(true)
    expect(isPiiKey('email', config)).toBe(true)
  })

  it('lets an exemption win over an addition of the same key', () => {
    const config = { piiKeys: ['member_no'], plainKeys: ['member_no'] }
    expect(isPiiKey('member_no', config)).toBe(false)
    expect(isPiiKey('memberno', config)).toBe(true)
  })

  it('is not fooled by keys that exist on every object', () => {
    for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(isPiiKey(key)).toBe(false)
      expect(isPiiKey(key, { piiKeys: [], plainKeys: [] })).toBe(false)
    }
  })

  it('gives the same answer when one configuration object is reused', () => {
    const config = { piiKeys: ['member_no'] }
    expect(isPiiKey('member_no', config)).toBe(true)
    expect(isPiiKey('member_no', config)).toBe(true)
    expect(isPiiKey('plan', config)).toBe(false)
  })
})
