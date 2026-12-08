import { utf8Encode } from './bytes.js'

const OFFSET_BASIS = 0x811c9dc5
const PRIME = 0x01000193

export function fnv1a32(text: string): number {
  let hash = OFFSET_BASIS
  for (const byte of utf8Encode(text)) {
    hash = Math.imul(hash ^ byte, PRIME) >>> 0
  }
  return hash
}
