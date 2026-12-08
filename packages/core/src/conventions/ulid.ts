import { ConventionError } from './errors.js'

const CROCKFORD_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'
const MAX_TIME = 281_474_976_710_655
const TIME_SYMBOLS = 10
export const ULID_RANDOM_BYTES = 10

function encodeTime(nowMs: number): string {
  let remaining = nowMs
  let result = ''
  for (let index = 0; index < TIME_SYMBOLS; index += 1) {
    result = CROCKFORD_ALPHABET.charAt(remaining % 32) + result
    remaining = Math.floor(remaining / 32)
  }
  return result
}

function encodeRandom(randomBytes: Uint8Array): string {
  let result = ''
  let buffer = 0
  let bits = 0
  for (const byte of randomBytes) {
    buffer = ((buffer << 8) | byte) & 0xffff
    bits += 8
    while (bits >= 5) {
      bits -= 5
      result += CROCKFORD_ALPHABET.charAt((buffer >>> bits) & 31)
    }
  }
  return result
}

export function ulid(nowMs: number, randomBytes: Uint8Array): string {
  if (!Number.isInteger(nowMs) || nowMs < 0 || nowMs > MAX_TIME) {
    throw new ConventionError('invalid_argument', 'nowMs must be an integer of at most 48 bits')
  }
  if (!(randomBytes instanceof Uint8Array) || randomBytes.length !== ULID_RANDOM_BYTES) {
    throw new ConventionError('invalid_argument', 'randomBytes must hold exactly 10 bytes')
  }
  return encodeTime(nowMs) + encodeRandom(randomBytes)
}
