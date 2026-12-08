import { base64UrlEncode, utf8Encode } from '../conventions/index.js'
import { sha256 } from '../crypto/index.js'
import { RING_KEY_UNITS } from '../model/limits.js'

export async function ringKey(eventId: string): Promise<string> {
  if (typeof eventId !== 'string' || eventId.length === 0) {
    throw new TypeError('eventId must be a non-empty string')
  }
  return base64UrlEncode(await sha256(utf8Encode(eventId))).slice(0, RING_KEY_UNITS)
}
