import { createDecipheriv, createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  base64Encode,
  base64UrlEncode,
  hexDecode,
  hexEncode,
  utf8Encode,
} from '../../src/conventions/index.js'
import {
  CryptoInputError,
  type DerivedKeys,
  SecretFormatError,
  aesGcmOpen,
  aesGcmSeal,
  decodeSecret,
  deriveKeys,
  deriveTokenKey,
  hkdfSha256,
  hmacSha256,
  importAesKey,
  importHmacKey,
  importSecretKey,
  isEnvironmentName,
  keyedHash,
  sha256,
  sha256Hex,
  verifyKeyedHash,
} from '../../src/crypto/index.js'

const MASTER = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
const OTHER = base64Encode(new Uint8Array(32).fill(7))
const masterBytes = Uint8Array.from({ length: 32 }, (_, index) => index)

const hex = (text: string): Uint8Array => {
  const bytes = hexDecode(text)
  if (bytes === null) throw new Error('bad hex in a test')
  return bytes
}

function referenceKey(purpose: string, environment: string, secret: Uint8Array = masterBytes): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, environment, `ayumi/${purpose}/v1`, 32))
}

function referenceMac(key: Buffer, text: string): string {
  return createHmac('sha256', key).update(text, 'utf8').digest('base64url')
}

describe('hash primitives', () => {
  it('computes SHA-256 (FIPS 180 example)', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(hexEncode(await sha256(utf8Encode('abc')))).toBe(await sha256Hex('abc'))
    expect(await sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  })

  it('computes HMAC-SHA-256 (RFC 4231 test case 2)', async () => {
    const key = await importHmacKey(utf8Encode('Jefe'))
    expect(hexEncode(await hmacSha256(key, 'what do ya want for nothing?'))).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    )
  })

  it('derives the output keying material of RFC 5869 test cases 1 and 3', async () => {
    const first = await hkdfSha256(
      hex('0b'.repeat(22)),
      hex('000102030405060708090a0b0c'),
      hex('f0f1f2f3f4f5f6f7f8f9'),
      42,
    )
    expect(hexEncode(first)).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
    )
    const third = await hkdfSha256(hex('0b'.repeat(22)), new Uint8Array(0), new Uint8Array(0), 42)
    expect(hexEncode(third)).toBe(
      '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8',
    )
  })

  it('rejects an impossible output length', async () => {
    for (const length of [0, -1, 1.5, 255 * 32 + 1]) {
      await expect(hkdfSha256(masterBytes, new Uint8Array(0), new Uint8Array(0), length)).rejects.toThrow(
        CryptoInputError,
      )
    }
  })

  it('keyedHash is the unpadded base64url MAC and verifies in both directions', async () => {
    const key = await importHmacKey(masterBytes)
    const expected = referenceMac(Buffer.from(masterBytes), 'ses_01')
    expect(await keyedHash(key, 'ses_01')).toBe(expected)
    expect(await verifyKeyedHash(key, 'ses_01', expected)).toBe(true)
    expect(await verifyKeyedHash(key, 'ses_02', expected)).toBe(false)
    expect(await verifyKeyedHash(key, 'ses_01', `${expected}A`)).toBe(false)
    expect(await verifyKeyedHash(key, 'ses_01', '')).toBe(false)
  })
})

describe('secrets', () => {
  it('decodes standard base64 with padding to at least 32 bytes', () => {
    expect(decodeSecret(MASTER)).toEqual(masterBytes)
    expect(decodeSecret(base64Encode(new Uint8Array(48)))).toHaveLength(48)
  })

  it.each([
    ['empty', ''],
    ['31 bytes', base64Encode(new Uint8Array(31))],
    ['unpadded', MASTER.replace('=', '')],
    ['base64url alphabet', base64UrlEncode(new Uint8Array(32).fill(0xfb))],
    ['surrounding white space', ` ${MASTER}`],
    ['a trailing line break', `${MASTER}\n`],
    ['two secrets in one value', `${MASTER},${MASTER}`],
    ['oversized', base64Encode(new Uint8Array(900))],
  ])('rejects a secret that is %s', async (_name, secret) => {
    expect(() => decodeSecret(secret)).toThrow(SecretFormatError)
    await expect(deriveKeys(secret, 'prod')).rejects.toThrow(SecretFormatError)
    await expect(deriveTokenKey(secret, 'prod')).rejects.toThrow(SecretFormatError)
    await expect(importSecretKey(secret)).rejects.toThrow(SecretFormatError)
  })

  it('rejects a secret that is not text', () => {
    expect(() => decodeSecret(masterBytes as unknown as string)).toThrow(SecretFormatError)
    expect(() => decodeSecret(undefined as unknown as string)).toThrow(SecretFormatError)
  })

  it('never puts the secret into the error', () => {
    const secret = base64Encode(new Uint8Array(31).fill(9))
    try {
      decodeSecret(secret)
      expect.unreachable()
    } catch (error) {
      expect(String(error)).not.toContain(secret)
      expect(JSON.stringify(error)).not.toContain(secret)
    }
  })
})

describe('environment names', () => {
  it.each(['dev', 'prod', 'qa', 'stg-2', 'a1', 'a'.repeat(16), 'uat-eu-west-1'])('accepts %j', (name) => {
    expect(isEnvironmentName(name)).toBe(true)
  })

  it.each([
    '',
    'a',
    'Prod',
    '1prod',
    'prod-',
    '-prod',
    'pro d',
    'prod\n',
    'a'.repeat(17),
    'pród',
    7,
    null,
    undefined,
  ])('rejects %j', async (name) => {
    expect(isEnvironmentName(name)).toBe(false)
    await expect(deriveKeys(MASTER, name as string)).rejects.toThrow(CryptoInputError)
    await expect(deriveTokenKey(MASTER, name as string)).rejects.toThrow(CryptoInputError)
  })
})

describe('deriveKeys', () => {
  const macPurposes = ['user', 'property', 'assign', 'csrf', 'throttle', 'audit', 'meta', 'sso'] as const
  const aesPurposes = ['field', 'handle'] as const
  const pushPurposes = [
    ['pushField', 'push-field', 'AES-GCM'],
    ['pushIndex', 'push-index', 'HMAC'],
    ['pushReceipt', 'push-receipt', 'HMAC'],
    ['export', 'export', 'HMAC'],
  ] as const

  it('returns exactly the fifteen keys of the key table, none of them extractable', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    const pushFields = pushPurposes.map(([field]) => field)
    expect(Object.keys(keys).sort()).toEqual(
      [...macPurposes, 'auditTarget', ...aesPurposes, ...pushFields].sort(),
    )
    for (const key of Object.values(keys) as CryptoKey[]) {
      expect(key.extractable).toBe(false)
      await expect(globalThis.crypto.subtle.exportKey('raw', key)).rejects.toThrow()
    }
    for (const purpose of macPurposes) {
      expect(keys[purpose].algorithm.name).toBe('HMAC')
      expect(keys[purpose].usages).toEqual(['sign'])
    }
    for (const purpose of aesPurposes) {
      expect(keys[purpose].algorithm.name).toBe('AES-GCM')
      expect([...keys[purpose].usages].sort()).toEqual(['decrypt', 'encrypt'])
    }
  })

  it.each(macPurposes)(
    'derives K_%s with HKDF-SHA-256, salt = environment, info = ayumi/<purpose>/v1',
    async (purpose) => {
      const keys = await deriveKeys(MASTER, 'prod')
      expect(await keyedHash(keys[purpose], 'probe')).toBe(
        referenceMac(referenceKey(purpose, 'prod'), 'probe'),
      )
    },
  )

  it.each(pushPurposes)('derives %s with info ayumi/%s/v1 as %s', async (field, purpose, algorithm) => {
    const keys = await deriveKeys(MASTER, 'prod')
    const key = keys[field]
    expect(key.algorithm.name).toBe(algorithm)
    expect(key.extractable).toBe(false)
    if (algorithm === 'HMAC') {
      expect(await keyedHash(key, 'probe')).toBe(referenceMac(referenceKey(purpose, 'prod'), 'probe'))
      return
    }
    const nonce = new Uint8Array(12)
    const sealed = new Uint8Array(
      await globalThis.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: nonce },
        key,
        new TextEncoder().encode('probe'),
      ),
    )
    const reference = createDecipheriv('aes-256-gcm', referenceKey(purpose, 'prod'), nonce)
    reference.setAuthTag(sealed.slice(-16))
    const opened = Buffer.concat([reference.update(sealed.slice(0, -16)), reference.final()])
    expect(opened.toString('utf8')).toBe('probe')
  })

  it('derives K_audit_target with info ayumi/audit-target/v1, separate from K_audit', async () => {
    const keys = await deriveKeys(MASTER, 'prod')
    expect(keys.auditTarget.algorithm.name).toBe('HMAC')
    expect(keys.auditTarget.usages).toEqual(['sign'])
    expect(keys.auditTarget.extractable).toBe(false)
    const target = await keyedHash(keys.auditTarget, 'probe')
    expect(target).toBe(referenceMac(referenceKey('audit-target', 'prod'), 'probe'))
    expect(target).not.toBe(await keyedHash(keys.audit, 'probe'))
  })

  it.each(aesPurposes)('derives K_%s as a 256-bit AES-GCM key the same way', async (purpose) => {
    const keys = await deriveKeys(MASTER, 'prod')
    const nonce = Uint8Array.from({ length: 12 }, (_, index) => index + 1)
    const sealed = await aesGcmSeal(keys[purpose], nonce, utf8Encode('secret text'), utf8Encode('aad'))
    const decipher = createDecipheriv('aes-256-gcm', referenceKey(purpose, 'prod'), nonce)
    decipher.setAAD(Buffer.from('aad'))
    decipher.setAuthTag(sealed.subarray(sealed.length - 16))
    const opened = Buffer.concat([decipher.update(sealed.subarray(12, sealed.length - 16)), decipher.final()])
    expect(opened.toString('utf8')).toBe('secret text')
  })

  it('gives every purpose, every environment and every secret its own key', async () => {
    const outputs = new Set<string>()
    const sets: DerivedKeys[] = [
      await deriveKeys(MASTER, 'prod'),
      await deriveKeys(MASTER, 'dev'),
      await deriveKeys(OTHER, 'prod'),
    ]
    for (const keys of sets) {
      for (const purpose of macPurposes) outputs.add(await keyedHash(keys[purpose], 'probe'))
      outputs.add(await keyedHash(keys.auditTarget, 'probe'))
    }
    outputs.add(await keyedHash(await deriveTokenKey(MASTER, 'prod'), 'probe'))
    outputs.add(await keyedHash(await deriveTokenKey(MASTER, 'dev'), 'probe'))
    expect(outputs.size).toBe(3 * (macPurposes.length + 1) + 2)
  })

  it('is deterministic', async () => {
    const first = await deriveKeys(MASTER, 'prod')
    const second = await deriveKeys(MASTER, 'prod')
    expect(await keyedHash(first.audit, 'x')).toBe(await keyedHash(second.audit, 'x'))
  })

  it('derives the token key from the token secret with purpose token', async () => {
    const key = await deriveTokenKey(MASTER, 'prod')
    expect(key.extractable).toBe(false)
    expect(await keyedHash(key, 'probe')).toBe(referenceMac(referenceKey('token', 'prod'), 'probe'))
  })
})

describe('AES-GCM helpers', () => {
  const nonce = new Uint8Array(12).fill(3)

  it('round-trips and authenticates the associated data', async () => {
    const key = await importAesKey(masterBytes)
    const sealed = await aesGcmSeal(key, nonce, utf8Encode('payload'), utf8Encode('opr_1'))
    expect(sealed).toHaveLength(12 + 7 + 16)
    expect(sealed.subarray(0, 12)).toEqual(nonce)
    expect(await aesGcmOpen(key, sealed, utf8Encode('opr_1'))).toEqual(utf8Encode('payload'))
    expect(await aesGcmOpen(key, sealed, utf8Encode('opr_2'))).toBeNull()
  })

  it('returns null for any modified byte, a truncated value and another key', async () => {
    const key = await importAesKey(masterBytes)
    const aad = utf8Encode('aad')
    const sealed = await aesGcmSeal(key, nonce, utf8Encode('payload'), aad)
    for (let index = 0; index < sealed.length; index += 1) {
      const copy = Uint8Array.from(sealed)
      copy[index] = (copy[index] ?? 0) ^ 1
      expect(await aesGcmOpen(key, copy, aad)).toBeNull()
    }
    expect(await aesGcmOpen(key, sealed.subarray(0, sealed.length - 1), aad)).toBeNull()
    expect(await aesGcmOpen(key, sealed.subarray(0, 27), aad)).toBeNull()
    expect(await aesGcmOpen(key, new Uint8Array(0), aad)).toBeNull()
    expect(await aesGcmOpen(await importAesKey(new Uint8Array(32).fill(1)), sealed, aad)).toBeNull()
  })

  it('insists on a 96-bit nonce', async () => {
    const key = await importAesKey(masterBytes)
    for (const length of [0, 8, 11, 13, 16]) {
      await expect(aesGcmSeal(key, new Uint8Array(length), utf8Encode('p'), utf8Encode('a'))).rejects.toThrow(
        CryptoInputError,
      )
    }
  })
})
