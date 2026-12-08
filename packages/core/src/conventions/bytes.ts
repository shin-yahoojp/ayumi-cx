export type Bytes = Uint8Array<ArrayBuffer>

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const HEX_ALPHABET = '0123456789abcdef'

function reverseTable(alphabet: string): Int8Array {
  const table = new Int8Array(128).fill(-1)
  for (let index = 0; index < alphabet.length; index += 1) {
    table[alphabet.charCodeAt(index)] = index
  }
  return table
}

const BASE64_REVERSE = reverseTable(BASE64_ALPHABET)
const BASE64URL_REVERSE = reverseTable(BASE64URL_ALPHABET)
const BASE32_REVERSE = reverseTable(BASE32_ALPHABET)
const HEX_REVERSE = reverseTable(HEX_ALPHABET)

const encoder = new TextEncoder()
const strictDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function utf8Encode(text: string): Bytes {
  return encoder.encode(text)
}

export function utf8Decode(bytes: Uint8Array): string | null {
  try {
    return strictDecoder.decode(bytes)
  } catch {
    return null
  }
}

export function concatBytes(...parts: readonly Uint8Array[]): Bytes {
  let total = 0
  for (const part of parts) total += part.length
  const result = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

function symbolValue(table: Int8Array, text: string, index: number): number {
  const code = text.charCodeAt(index)
  return code < 128 ? (table[code] ?? -1) : -1
}

function encodeSextets(bytes: Uint8Array, alphabet: string, padded: boolean): string {
  let result = ''
  for (let index = 0; index < bytes.length; index += 3) {
    const remaining = bytes.length - index
    const group = ((bytes[index] ?? 0) << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0)
    result += alphabet.charAt((group >>> 18) & 63) + alphabet.charAt((group >>> 12) & 63)
    if (remaining > 1) result += alphabet.charAt((group >>> 6) & 63)
    else if (padded) result += '='
    if (remaining > 2) result += alphabet.charAt(group & 63)
    else if (padded) result += '='
  }
  return result
}

function decodeSextets(text: string, length: number, table: Int8Array): Bytes | null {
  const tail = length % 4
  if (tail === 1) return null
  const result = new Uint8Array(Math.floor((length * 3) / 4))
  let buffer = 0
  let bits = 0
  let offset = 0
  for (let index = 0; index < length; index += 1) {
    const value = symbolValue(table, text, index)
    if (value < 0) return null
    buffer = ((buffer << 6) | value) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      result[offset] = (buffer >>> bits) & 0xff
      offset += 1
    }
  }
  if ((buffer & ((1 << bits) - 1)) !== 0) return null
  return result
}

export function base64Encode(bytes: Uint8Array): string {
  return encodeSextets(bytes, BASE64_ALPHABET, true)
}

export function base64Decode(text: string): Bytes | null {
  if (text.length % 4 !== 0) return null
  let length = text.length
  if (length > 0 && text.charCodeAt(length - 1) === 0x3d) length -= 1
  if (length > 0 && length < text.length && text.charCodeAt(length - 1) === 0x3d) length -= 1
  return decodeSextets(text, length, BASE64_REVERSE)
}

export function base64UrlEncode(bytes: Uint8Array): string {
  return encodeSextets(bytes, BASE64URL_ALPHABET, false)
}

export function base64UrlDecode(text: string): Bytes | null {
  return decodeSextets(text, text.length, BASE64URL_REVERSE)
}

export function hexEncode(bytes: Uint8Array): string {
  let result = ''
  for (const byte of bytes) {
    result += HEX_ALPHABET.charAt(byte >>> 4) + HEX_ALPHABET.charAt(byte & 15)
  }
  return result
}

export function hexDecode(text: string): Bytes | null {
  if (text.length % 2 !== 0) return null
  const result = new Uint8Array(text.length / 2)
  for (let index = 0; index < result.length; index += 1) {
    const high = symbolValue(HEX_REVERSE, text, index * 2)
    const low = symbolValue(HEX_REVERSE, text, index * 2 + 1)
    if (high < 0 || low < 0) return null
    result[index] = (high << 4) | low
  }
  return result
}

export function base32Encode(bytes: Uint8Array): string {
  let result = ''
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = ((buffer << 8) | byte) & 0xffff
    bits += 8
    while (bits >= 5) {
      bits -= 5
      result += BASE32_ALPHABET.charAt((buffer >>> bits) & 31)
    }
  }
  if (bits > 0) result += BASE32_ALPHABET.charAt((buffer << (5 - bits)) & 31)
  return result
}

export function base32Decode(text: string): Bytes | null {
  const tail = text.length % 8
  if (tail === 1 || tail === 3 || tail === 6) return null
  const result = new Uint8Array(Math.floor((text.length * 5) / 8))
  let buffer = 0
  let bits = 0
  let offset = 0
  for (let index = 0; index < text.length; index += 1) {
    const value = symbolValue(BASE32_REVERSE, text, index)
    if (value < 0) return null
    buffer = ((buffer << 5) | value) & 0xfff
    bits += 5
    if (bits >= 8) {
      bits -= 8
      result[offset] = (buffer >>> bits) & 0xff
      offset += 1
    }
  }
  if ((buffer & ((1 << bits) - 1)) !== 0) return null
  return result
}
