import { base64Encode, hexEncode, validatePassword } from '@ayumi-cx/core'
import type { Platform } from '@ayumi-cx/core'
import type { ClientKeys, LocalSecrets, StoredSecrets } from './model.js'

export type RandomSource = (length: number) => Uint8Array

const SECRET_BYTES = 32
const CLIENT_KEY_BYTES = 16
const PASSWORD_LENGTH = 24
const PASSWORD_ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const MAX_PASSWORD_ATTEMPTS = 32

export function generateClientKey(platform: Platform, random: RandomSource): string {
  return `ck_${platform}_${hexEncode(random(CLIENT_KEY_BYTES))}`
}

export function generateSecret(random: RandomSource): string {
  return base64Encode(random(SECRET_BYTES))
}

function unbiasedIndex(random: RandomSource, size: number): number {
  const limit = 256 - (256 % size)
  for (;;) {
    const byte = random(1)[0] ?? 255
    if (byte < limit) return byte % size
  }
}

export function generatePassword(random: RandomSource, email: string): string {
  for (let attempt = 0; attempt < MAX_PASSWORD_ATTEMPTS; attempt += 1) {
    let password = ''
    for (let index = 0; index < PASSWORD_LENGTH; index += 1) {
      password += PASSWORD_ALPHABET[unbiasedIndex(random, PASSWORD_ALPHABET.length)] ?? ''
    }
    if (validatePassword(password, email).valid) return password
  }
  throw new RangeError('no acceptable password could be generated')
}

export function resolveClientKeys(
  platforms: readonly Platform[],
  stored: ClientKeys,
  rotate: boolean,
  random: RandomSource,
): { keys: ClientKeys; generated: Platform[] } {
  const keys: Partial<Record<Platform, string>> = {}
  const generated: Platform[] = []
  for (const platform of platforms) {
    const existing = stored[platform]
    if (existing !== undefined && !rotate) {
      keys[platform] = existing
      continue
    }
    keys[platform] = generateClientKey(platform, random)
    generated.push(platform)
  }
  return { keys, generated }
}

export function resolveLocalSecrets(
  stored: StoredSecrets['local'],
  random: RandomSource,
): { secrets: LocalSecrets; generated: (keyof LocalSecrets)[] } {
  const generated: (keyof LocalSecrets)[] = []
  const pick = (name: keyof LocalSecrets): string => {
    const value = stored[name]
    if (value !== undefined) return value
    generated.push(name)
    return generateSecret(random)
  }
  const secrets = { master: pick('master'), token: pick('token'), identity: pick('identity') }
  return { secrets, generated }
}
