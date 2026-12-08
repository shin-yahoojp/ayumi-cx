import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { MAX_PASSWORD_UNITS } from '../model/limits.js'

export const SCRYPT_LOG2_N = 17
export const SCRYPT_R = 8
export const SCRYPT_P = 1
export const SCRYPT_SALT_BYTES = 16
export const SCRYPT_HASH_BYTES = 32
export const SCRYPT_MAX_MEMORY_BYTES = 268_435_456
const MAX_HASH_UNITS = 128
const SALT_UNITS = 22
const HASH_UNITS = 43
const PREFIX = `scrypt.${SCRYPT_LOG2_N}.${SCRYPT_R}.${SCRYPT_P}.`

export class PasswordHashError extends Error {
  constructor() {
    super('a password must be text of 1 to 128 UTF-16 code units')
    this.name = 'PasswordHashError'
  }
}

function isHashablePassword(password: unknown): password is string {
  return typeof password === 'string' && password.length >= 1 && password.length <= MAX_PASSWORD_UNITS
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  const options = { N: 2 ** SCRYPT_LOG2_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAX_MEMORY_BYTES }
  return new Promise((resolve, reject) => {
    scrypt(Buffer.from(password, 'utf8'), salt, SCRYPT_HASH_BYTES, options, (error, key) => {
      if (error === null) resolve(key)
      else reject(error)
    })
  })
}

function decodePart(text: string, units: number, bytes: number): Buffer | null {
  if (text.length !== units || !/^[A-Za-z0-9_-]+$/.test(text)) return null
  const decoded = Buffer.from(text, 'base64url')
  return decoded.length === bytes && decoded.toString('base64url') === text ? decoded : null
}

function parseHash(hash: unknown): { salt: Buffer; expected: Buffer } | null {
  if (typeof hash !== 'string' || hash.length > MAX_HASH_UNITS || !hash.startsWith(PREFIX)) return null
  const parts = hash.slice(PREFIX.length).split('.')
  if (parts.length !== 2) return null
  const salt = decodePart(parts[0] ?? '', SALT_UNITS, SCRYPT_SALT_BYTES)
  const expected = decodePart(parts[1] ?? '', HASH_UNITS, SCRYPT_HASH_BYTES)
  return salt === null || expected === null ? null : { salt, expected }
}

export async function hashPassword(password: string): Promise<string> {
  if (!isHashablePassword(password)) throw new PasswordHashError()
  const salt = randomBytes(SCRYPT_SALT_BYTES)
  const key = await derive(password, salt)
  return `${PREFIX}${salt.toString('base64url')}.${key.toString('base64url')}`
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const parsed = parseHash(hash)
  if (parsed === null || !isHashablePassword(password)) return false
  try {
    return timingSafeEqual(await derive(password, parsed.salt), parsed.expected)
  } catch {
    return false
  }
}

export function isPasswordHash(hash: unknown): hash is string {
  return parseHash(hash) !== null
}

const DUMMY_HASH = `${PREFIX}${Buffer.alloc(SCRYPT_SALT_BYTES).toString('base64url')}.${Buffer.alloc(SCRYPT_HASH_BYTES).toString('base64url')}`

export async function verifyDummyPassword(password: string): Promise<false> {
  await verifyPassword(isHashablePassword(password) ? password : 'x', DUMMY_HASH)
  return false
}
