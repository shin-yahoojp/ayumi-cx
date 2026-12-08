import { ULID_RANDOM_BYTES, encodeSecretToken, ulid } from '@ayumi-cx/core'
import type { Bytes, IdPrefix } from '@ayumi-cx/core'
import type { Clock } from './clock.js'

export const MAX_RANDOM_BYTES = 65_536
export const SECRET_TOKEN_BYTES = 32

export interface Random {
  bytes(length: number): Bytes
}

export function requireRandomLength(length: number): number {
  if (!Number.isInteger(length) || length < 1 || length > MAX_RANDOM_BYTES) {
    throw new RangeError('the number of random bytes must be an integer from 1 to 65536')
  }
  return length
}

export const systemRandom: Random = Object.freeze({
  bytes(length: number): Bytes {
    const bytes = new Uint8Array(requireRandomLength(length))
    crypto.getRandomValues(bytes)
    return bytes
  },
})

export function createUlid(clock: Clock, random: Random): string {
  return ulid(clock.now(), random.bytes(ULID_RANDOM_BYTES))
}

export function createId(prefix: IdPrefix, clock: Clock, random: Random): string {
  return `${prefix}_${createUlid(clock, random)}`
}

export function createRequestId(clock: Clock, random: Random): string {
  return `req_${createUlid(clock, random)}`
}

export function createSecretToken(random: Random): string {
  return encodeSecretToken(random.bytes(SECRET_TOKEN_BYTES))
}
