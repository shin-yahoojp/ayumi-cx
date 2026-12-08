import { scryptSync } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  PasswordHashError,
  hashPassword,
  isPasswordHash,
  verifyDummyPassword,
  verifyPassword,
} from '../../src/node/index.js'

const PASSWORD = 'correct horse battery staple'
const HASH_PATTERN = /^scrypt\.17\.8\.1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/

describe('password hashing', () => {
  let hash = ''
  let second = ''

  beforeAll(async () => {
    ;[hash, second] = await Promise.all([hashPassword(PASSWORD), hashPassword(PASSWORD)])
  }, 60_000)

  it('encodes the parameters, a 16-byte salt and a 32-byte hash', () => {
    expect(hash).toMatch(HASH_PATTERN)
    const [name, logN, r, p, salt, key] = hash.split('.')
    expect([name, logN, r, p]).toEqual(['scrypt', '17', '8', '1'])
    expect(Buffer.from(salt!, 'base64url')).toHaveLength(16)
    expect(Buffer.from(key!, 'base64url')).toHaveLength(32)
    expect(isPasswordHash(hash)).toBe(true)
  })

  it('is scrypt with N = 2^17, r = 8, p = 1 over the UTF-8 password', () => {
    const [, , , , salt, key] = hash.split('.')
    const expected = scryptSync(Buffer.from(PASSWORD, 'utf8'), Buffer.from(salt!, 'base64url'), 32, {
      N: 131_072,
      r: 8,
      p: 1,
      maxmem: 256 * 1024 * 1024,
    })
    expect(expected.toString('base64url')).toBe(key)
  }, 60_000)

  it('draws a new salt every time', () => {
    expect(second).toMatch(HASH_PATTERN)
    expect(second).not.toBe(hash)
    expect(second.split('.')[4]).not.toBe(hash.split('.')[4])
  })

  it('never contains the password', () => {
    expect(hash).not.toContain(PASSWORD)
    expect(hash).not.toContain(Buffer.from(PASSWORD).toString('base64url'))
  })

  it('accepts the right password', async () => {
    expect(await verifyPassword(PASSWORD, hash)).toBe(true)
    expect(await verifyPassword(PASSWORD, second)).toBe(true)
  }, 60_000)

  it('rejects a wrong password', async () => {
    expect(await verifyPassword(`${PASSWORD} `, hash)).toBe(false)
    expect(await verifyPassword(PASSWORD.toUpperCase(), hash)).toBe(false)
  }, 60_000)

  it('rejects a hash whose salt or key was changed', async () => {
    const parts = hash.split('.')
    const flip = (text: string): string => (text.startsWith('A') ? `B${text.slice(1)}` : `A${text.slice(1)}`)
    const otherSalt = [...parts.slice(0, 4), flip(parts[4]!), parts[5]].join('.')
    const otherKey = [...parts.slice(0, 5), flip(parts[5]!)].join('.')
    expect(await verifyPassword(PASSWORD, otherSalt)).toBe(false)
    expect(await verifyPassword(PASSWORD, otherKey)).toBe(false)
  }, 60_000)

  it('returns false for malformed hashes without throwing and without hashing', async () => {
    const [, , , , salt, key] = hash.split('.') as [string, string, string, string, string, string]
    const malformed: unknown[] = [
      undefined,
      null,
      7,
      {},
      '',
      'scrypt',
      PASSWORD,
      `scrypt.17.8.1.${salt}`,
      `scrypt.17.8.1.${salt}.`,
      `scrypt.17.8.1..${key}`,
      `scrypt.17.8.1.${salt}.${key}.extra`,
      `scrypt.17.8.1.${salt}.${key}=`,
      `scrypt.17.8.1.${salt}=.${key}`,
      `scrypt.17.8.1.${salt.slice(1)}.${key}`,
      `scrypt.17.8.1.${salt}.${key.slice(1)}`,
      `scrypt.17.8.1.${salt.replace(/.$/, '+')}.${key}`,
      `scrypt.17.8.1.${salt.slice(0, 21)}B.${key}`,
      `scrypt.14.8.1.${salt}.${key}`,
      `scrypt.1.8.1.${salt}.${key}`,
      `scrypt.30.8.1.${salt}.${key}`,
      `scrypt.17.1.1.${salt}.${key}`,
      `scrypt.17.8.2.${salt}.${key}`,
      `scrypt.017.8.1.${salt}.${key}`,
      `scrypt.17.8.1.${salt}.${key}\n`,
      ` scrypt.17.8.1.${salt}.${key}`,
      `SCRYPT.17.8.1.${salt}.${key}`,
      `argon.17.8.1.${salt}.${key}`,
      `scrypt.17.8.1.${'A'.repeat(4000)}.${key}`,
    ]
    const startedReal = performance.now()
    await verifyPassword(PASSWORD, hash)
    const oneDerivation = performance.now() - startedReal
    const started = performance.now()
    for (const candidate of malformed) {
      expect(isPasswordHash(candidate), String(candidate)).toBe(false)
      expect(await verifyPassword(PASSWORD, candidate as string), String(candidate)).toBe(false)
    }
    expect(performance.now() - started).toBeLessThan(oneDerivation / 2)
  }, 60_000)

  it('returns false for a password that is not hashable text', async () => {
    for (const candidate of [undefined, null, 7, '', 'x'.repeat(129), 'x'.repeat(1_000_000)]) {
      expect(await verifyPassword(candidate as string, hash)).toBe(false)
    }
  })

  it('refuses to hash an empty, over-long or non-text password', async () => {
    for (const candidate of [undefined, null, 7, '', 'x'.repeat(129)]) {
      await expect(hashPassword(candidate as string)).rejects.toThrow(PasswordHashError)
    }
  })

  it('runs a full dummy verification that never succeeds', async () => {
    const started = performance.now()
    expect(await verifyDummyPassword(PASSWORD)).toBe(false)
    const dummy = performance.now() - started
    const startedReal = performance.now()
    await verifyPassword(PASSWORD, hash)
    const real = performance.now() - startedReal
    expect(dummy).toBeGreaterThan(real / 4)
    expect(await verifyDummyPassword(undefined as unknown as string)).toBe(false)
  }, 60_000)
})
