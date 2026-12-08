import { describe, expect, it } from 'vitest'
import {
  base32Decode,
  base32Encode,
  base64Decode,
  base64Encode,
  base64UrlDecode,
  base64UrlEncode,
  concatBytes,
  hexDecode,
  hexEncode,
  utf8Decode,
  utf8Encode,
} from '../../src/conventions/index.js'

const ascii = (text: string): Uint8Array => utf8Encode(text)

describe('base64', () => {
  const vectors: [string, string][] = [
    ['', ''],
    ['f', 'Zg=='],
    ['fo', 'Zm8='],
    ['foo', 'Zm9v'],
    ['foob', 'Zm9vYg=='],
    ['fooba', 'Zm9vYmE='],
    ['foobar', 'Zm9vYmFy'],
  ]

  it.each(vectors)('encodes %j as %j (RFC 4648)', (plain, encoded) => {
    expect(base64Encode(ascii(plain))).toBe(encoded)
    expect(base64Decode(encoded)).toEqual(ascii(plain))
  })

  it('uses + and / in the standard alphabet and - and _ in the url alphabet', () => {
    const bytes = new Uint8Array([0xfb, 0xff, 0xfe])
    expect(base64Encode(bytes)).toBe('+//+')
    expect(base64UrlEncode(bytes)).toBe('-__-')
    expect(base64Decode('+//+')).toEqual(bytes)
    expect(base64UrlDecode('-__-')).toEqual(bytes)
  })

  it.each([
    'Zg',
    'Zg=',
    'Zg===',
    'Z===',
    '====',
    'Zm9v=',
    'Zm=v',
    '=m9v',
    'Zh==',
    'Zm9=',
    'Zm 9v',
    'Zm9v\n',
    '-__-',
    'Zm9vé===',
  ])('rejects the malformed standard text %j', (text) => {
    expect(base64Decode(text)).toBeNull()
  })

  it('writes base64url without padding and rejects padding, stray bits and other alphabets', () => {
    expect(base64UrlEncode(ascii('f'))).toBe('Zg')
    expect(base64UrlEncode(ascii('fo'))).toBe('Zm8')
    expect(base64UrlDecode('Zg')).toEqual(ascii('f'))
    expect(base64UrlDecode('Zm8')).toEqual(ascii('fo'))
    expect(base64UrlDecode('')).toEqual(new Uint8Array(0))
    for (const text of ['Zg==', 'Z', 'Zh', 'Zm9', '+//+', 'Zm8 ', 'Zm9vY']) {
      expect(base64UrlDecode(text)).toBeNull()
    }
  })

  it('round-trips every byte value at every length up to 64', () => {
    for (let length = 0; length <= 64; length += 1) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + length * 11) & 0xff)
      expect(base64Decode(base64Encode(bytes))).toEqual(bytes)
      expect(base64UrlDecode(base64UrlEncode(bytes))).toEqual(bytes)
      expect(base32Decode(base32Encode(bytes))).toEqual(bytes)
      expect(hexDecode(hexEncode(bytes))).toEqual(bytes)
    }
  })
})

describe('hex', () => {
  it('writes lower-case digits', () => {
    expect(hexEncode(new Uint8Array([0, 1, 0xab, 0xff]))).toBe('0001abff')
  })

  it.each(['0', '0g', 'AB', '0x', ' 00', '00 '])('rejects %j', (text) => {
    expect(hexDecode(text)).toBeNull()
  })
})

describe('base32', () => {
  const vectors: [string, string][] = [
    ['', ''],
    ['f', 'MY'],
    ['fo', 'MZXQ'],
    ['foo', 'MZXW6'],
    ['foob', 'MZXW6YQ'],
    ['fooba', 'MZXW6YTB'],
    ['foobar', 'MZXW6YTBOI'],
  ]

  it.each(vectors)('encodes %j as %j (RFC 4648 without padding)', (plain, encoded) => {
    expect(base32Encode(ascii(plain))).toBe(encoded)
    expect(base32Decode(encoded)).toEqual(ascii(plain))
  })

  it.each(['M', 'MZX', 'MZXW6Y', 'MZ', 'my', 'MY======', 'M1', 'MZXW6YTBO'])('rejects %j', (text) => {
    expect(base32Decode(text)).toBeNull()
  })
})

describe('utf-8', () => {
  it('encodes and decodes text', () => {
    expect(utf8Encode('aé歩')).toEqual(new Uint8Array([0x61, 0xc3, 0xa9, 0xe6, 0xad, 0xa9]))
    expect(utf8Decode(new Uint8Array([0x61, 0xc3, 0xa9]))).toBe('aé')
  })

  it('returns null for bytes that are not UTF-8 and keeps a byte order mark', () => {
    expect(utf8Decode(new Uint8Array([0xff]))).toBeNull()
    expect(utf8Decode(new Uint8Array([0xc3]))).toBeNull()
    expect(utf8Decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe('﻿a')
  })

  it('concatenates byte arrays', () => {
    expect(concatBytes(new Uint8Array([1]), new Uint8Array(0), new Uint8Array([2, 3]))).toEqual(
      new Uint8Array([1, 2, 3]),
    )
    expect(concatBytes()).toEqual(new Uint8Array(0))
  })
})
