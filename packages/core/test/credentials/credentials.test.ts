import { createCipheriv, createHash, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { base32Decode, base32Encode, base64UrlDecode, utf8Encode } from '../../src/conventions/index.js'
import {
  CREDENTIAL_TOKEN_TTL_MS,
  CredentialError,
  encodeSecretToken,
  findRecoveryCode,
  formatRecoveryCode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  hashSecretToken,
  normalizeRecoveryCode,
  openTotpSecret,
  sealTotpSecret,
  totpCode,
  totpStep,
  totpUri,
  validatePassword,
  verifySecretToken,
  verifyTotp,
} from '../../src/credentials/index.js'
import { RECOVERY_CODE_COUNT } from '../../src/model/limits.js'
import { deriveKeys } from '../../src/crypto/index.js'

const MASTER = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
const RFC_SECRET = base32Encode(utf8Encode('12345678901234567890'))
const EMAIL = 'mika.sato@example.com'

describe('validatePassword', () => {
  it.each([
    'correct horse battery',
    'Tr0ub4dor&3-xyz!',
    'abcde1234567',
    'あいうえおかきくけこさし',
    'x'.repeat(123) + 'abcde',
  ])('accepts %j', (password) => {
    expect(validatePassword(password, EMAIL)).toEqual({ valid: true })
  })

  it('needs 12 to 128 UTF-16 code units', () => {
    expect(validatePassword('abcdefghijk', EMAIL)).toEqual({ valid: false, reason: 'too_short' })
    expect(validatePassword('abcdefghijkl', EMAIL)).toEqual({ valid: true })
    expect(validatePassword(`abcde${'x'.repeat(123)}`, EMAIL)).toEqual({ valid: true })
    expect(validatePassword(`abcde${'x'.repeat(124)}`, EMAIL)).toEqual({ valid: false, reason: 'too_long' })
    expect(validatePassword('', EMAIL)).toEqual({ valid: false, reason: 'too_short' })
    expect(validatePassword('x'.repeat(1_000_000), EMAIL)).toEqual({ valid: false, reason: 'too_long' })
  })

  it.each(['my-AYUMI-secret-1', 'xxAyUmIxx12345', 'long-Password-here', 'PASSWORD12345', 'p4ss-password-9'])(
    'rejects the reserved word in %j',
    (password) => {
      expect(validatePassword(password, EMAIL)).toEqual({ valid: false, reason: 'contains_reserved_word' })
    },
  )

  it('rejects a password that contains the local part of the e-mail address, ignoring ASCII case', () => {
    for (const password of ['mika.sato-2026-xyz', 'xx-MIKA.SATO-xx-12', '2026Mika.Sato!!']) {
      expect(validatePassword(password, EMAIL)).toEqual({ valid: false, reason: 'contains_email' })
    }
    expect(validatePassword('mika-sato-2026-xyz', EMAIL)).toEqual({ valid: true })
    expect(validatePassword('xx-mika.sato-xx-12', 'MIKA.SATO@example.com').valid).toBe(false)
    expect(validatePassword('xx-mika.sato-xx-12', '  mika.sato@example.com ').valid).toBe(false)
  })

  it('uses the text before the last at sign and skips an empty local part', () => {
    expect(validatePassword('odd@name-2026-xyz', 'odd@name@example.com')).toEqual({
      valid: false,
      reason: 'contains_email',
    })
    expect(validatePassword('correct horse battery', '@example.com')).toEqual({ valid: true })
    expect(validatePassword('correct horse battery', '')).toEqual({ valid: true })
    expect(validatePassword('correct horse battery', undefined as unknown as string)).toEqual({ valid: true })
    expect(validatePassword('no-at-sign-here-1', 'no-at-sign')).toEqual({
      valid: false,
      reason: 'contains_email',
    })
  })

  it('checks the local part only when it has at least 3 code points', () => {
    expect(validatePassword('alpha-bravo-2026', 'a@example.com')).toEqual({ valid: true })
    expect(validatePassword('alpha-bravo-2026', 'al@example.com')).toEqual({ valid: true })
    expect(validatePassword('alpha-bravo-2026', 'alp@example.com')).toEqual({
      valid: false,
      reason: 'contains_email',
    })
    expect(validatePassword('x-\u{1F600}\u{1F601}-2026-zz', '\u{1F600}\u{1F601}@example.com')).toEqual({
      valid: true,
    })
    expect(validatePassword('x-\u{1F600}\u{1F601}y-2026-zz', '\u{1F600}\u{1F601}y@example.com')).toEqual({
      valid: false,
      reason: 'contains_email',
    })
  })

  it('needs at least 5 distinct characters', () => {
    expect(validatePassword('aaaabbbbcccc', EMAIL)).toEqual({
      valid: false,
      reason: 'too_few_distinct_characters',
    })
    expect(validatePassword('abcdabcdabcd', EMAIL)).toEqual({
      valid: false,
      reason: 'too_few_distinct_characters',
    })
    expect(validatePassword('abcdeabcdeab', EMAIL)).toEqual({ valid: true })
    expect(validatePassword('😀😀😀😀😀😀', EMAIL)).toEqual({
      valid: false,
      reason: 'too_few_distinct_characters',
    })
    expect(validatePassword('😀😁😂😃😄😅', EMAIL)).toEqual({ valid: true })
  })

  it('rejects text with a lone surrogate and values that are not text', () => {
    expect(validatePassword(`abcdefghijkl${String.fromCharCode(0xd800)}`, EMAIL)).toEqual({
      valid: false,
      reason: 'not_well_formed',
    })
    for (const value of [undefined, null, 123_456_789_012, ['abcdefghijkl'], {}]) {
      expect(validatePassword(value as never, EMAIL).valid).toBe(false)
    }
  })
})

describe('TOTP', () => {
  it('encodes a 160-bit secret as 32 base32 characters', () => {
    const bytes = Uint8Array.from({ length: 20 }, (_, index) => index * 13)
    const secret = generateTotpSecret(bytes)
    expect(secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(base32Decode(secret)).toEqual(bytes)
    expect(RFC_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
  })

  it.each([0, 10, 19, 21, 32])('refuses %d random bytes', (length) => {
    expect(() => generateTotpSecret(new Uint8Array(length))).toThrow(CredentialError)
  })

  it.each([
    [0, '755224'],
    [1, '287082'],
    [2, '359152'],
    [3, '969429'],
    [4, '338314'],
    [5, '254676'],
    [6, '287922'],
    [7, '162583'],
    [8, '399871'],
    [9, '520489'],
  ])('counter %d gives %s (RFC 4226 appendix D)', async (step, code) => {
    expect(await totpCode(RFC_SECRET, step)).toBe(code)
  })

  it.each([
    [59, '287082'],
    [1_111_111_109, '081804'],
    [1_111_111_111, '050471'],
    [1_234_567_890, '005924'],
    [2_000_000_000, '279037'],
    [20_000_000_000, '353130'],
  ])('time %d s gives %s (RFC 6238 appendix B, SHA-1, last six digits)', async (seconds, code) => {
    expect(await totpCode(RFC_SECRET, totpStep(seconds * 1000))).toBe(code)
  })

  it('uses 30-second steps', () => {
    expect(totpStep(0)).toBe(0)
    expect(totpStep(29_999)).toBe(0)
    expect(totpStep(30_000)).toBe(1)
    expect(totpStep(59_000)).toBe(1)
    expect(() => totpStep(-1)).toThrow(CredentialError)
    expect(() => totpStep(Number.NaN)).toThrow(CredentialError)
  })

  it('rejects a malformed secret or step when a code is requested', async () => {
    for (const secret of [
      '',
      'short',
      RFC_SECRET.toLowerCase(),
      `${RFC_SECRET}A`,
      RFC_SECRET.replace('G', '1'),
    ]) {
      await expect(totpCode(secret, 1)).rejects.toThrow(CredentialError)
    }
    for (const step of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(totpCode(RFC_SECRET, step)).rejects.toThrow(CredentialError)
    }
  })

  describe('verifyTotp', () => {
    const step = 37_037_037
    const now = step * 30_000 + 12_345

    it('accepts the current step and one step either side', async () => {
      for (const candidate of [step - 1, step, step + 1]) {
        const code = await totpCode(RFC_SECRET, candidate)
        expect(await verifyTotp(RFC_SECRET, code, now, null)).toEqual({ ok: true, step: candidate })
      }
    })

    it('rejects two steps either side', async () => {
      for (const candidate of [step - 2, step + 2, step + 100]) {
        const code = await totpCode(RFC_SECRET, candidate)
        expect(await verifyTotp(RFC_SECRET, code, now, null)).toEqual({ ok: false })
      }
    })

    it('follows the edges of the window to the millisecond', async () => {
      const code = await totpCode(RFC_SECRET, step)
      expect((await verifyTotp(RFC_SECRET, code, (step - 1) * 30_000, null)).ok).toBe(true)
      expect((await verifyTotp(RFC_SECRET, code, (step - 1) * 30_000 - 1, null)).ok).toBe(false)
      expect((await verifyTotp(RFC_SECRET, code, (step + 2) * 30_000 - 1, null)).ok).toBe(true)
      expect((await verifyTotp(RFC_SECRET, code, (step + 2) * 30_000, null)).ok).toBe(false)
    })

    it('accepts a time step once', async () => {
      const code = await totpCode(RFC_SECRET, step)
      const first = await verifyTotp(RFC_SECRET, code, now, null)
      expect(first).toEqual({ ok: true, step })
      expect(await verifyTotp(RFC_SECRET, code, now, step)).toEqual({ ok: false })
      expect(await verifyTotp(RFC_SECRET, code, now, step + 1)).toEqual({ ok: false })
      expect(await verifyTotp(RFC_SECRET, code, now, step - 1)).toEqual({ ok: true, step })
      const next = await totpCode(RFC_SECRET, step + 1)
      expect(await verifyTotp(RFC_SECRET, next, now, step)).toEqual({ ok: true, step: step + 1 })
      const earlier = await totpCode(RFC_SECRET, step - 1)
      expect(await verifyTotp(RFC_SECRET, earlier, now, step)).toEqual({ ok: false })
    })

    it('rejects a wrong code and another secret', async () => {
      const code = await totpCode(RFC_SECRET, step)
      const wrong = code === '000000' ? '000001' : '000000'
      expect(await verifyTotp(RFC_SECRET, wrong, now, null)).toEqual({ ok: false })
      const other = generateTotpSecret(new Uint8Array(20).fill(9))
      expect(await verifyTotp(other, code, now, null)).toEqual({ ok: false })
    })

    it.each([
      undefined,
      null,
      123456,
      '',
      '12345',
      '1234567',
      '12345a',
      ' 123456',
      '123456 ',
      '१२३४५६',
      '12 345',
    ])('returns a failure for the code %j without throwing', async (code) => {
      expect(await verifyTotp(RFC_SECRET, code, now, null)).toEqual({ ok: false })
    })

    it('returns a failure for a malformed secret, time or last step without throwing', async () => {
      const code = await totpCode(RFC_SECRET, step)
      expect(await verifyTotp('not-a-secret', code, now, null)).toEqual({ ok: false })
      expect(await verifyTotp(undefined as unknown as string, code, now, null)).toEqual({ ok: false })
      expect(await verifyTotp(RFC_SECRET, code, Number.NaN, null)).toEqual({ ok: false })
      expect(await verifyTotp(RFC_SECRET, code, -5, null)).toEqual({ ok: false })
      expect(await verifyTotp(RFC_SECRET, code, now, -1)).toEqual({ ok: false })
      expect(await verifyTotp(RFC_SECRET, code, now, Number.NaN)).toEqual({ ok: false })
    })

    it('works at the very first steps', async () => {
      const code = await totpCode(RFC_SECRET, 0)
      expect(await verifyTotp(RFC_SECRET, code, 0, null)).toEqual({ ok: true, step: 0 })
      expect(await verifyTotp(RFC_SECRET, code, 30_000, null)).toEqual({ ok: true, step: 0 })
    })
  })

  describe('totpUri', () => {
    it('writes the provisioning address with escaped labels', () => {
      expect(totpUri(RFC_SECRET, { issuer: 'Ayumi (prod)', account: 'mika.sato@example.com' })).toBe(
        `otpauth://totp/Ayumi%20(prod):mika.sato%40example.com?secret=${RFC_SECRET}&issuer=Ayumi%20(prod)&algorithm=SHA1&digits=6&period=30`,
      )
    })

    it('escapes characters that would change the structure', () => {
      const uri = totpUri(RFC_SECRET, { issuer: 'A:B&C?D#E/F', account: 'x y&secret=AAAA' })
      expect(uri).toContain('otpauth://totp/A%3AB%26C%3FD%23E%2FF:x%20y%26secret%3DAAAA?secret=')
      expect(uri.match(/secret=/g)).toHaveLength(1)
      expect(new URL(uri).searchParams.get('secret')).toBe(RFC_SECRET)
      expect(new URL(uri).searchParams.get('issuer')).toBe('A:B&C?D#E/F')
    })

    it('rejects bad labels and secrets', () => {
      const labels = { issuer: 'Ayumi', account: 'mika@example.com' }
      expect(() => totpUri('bad', labels)).toThrow(CredentialError)
      expect(() => totpUri(RFC_SECRET, { ...labels, issuer: '' })).toThrow(CredentialError)
      expect(() => totpUri(RFC_SECRET, { ...labels, account: 'x'.repeat(256) })).toThrow(CredentialError)
      expect(() => totpUri(RFC_SECRET, { ...labels, account: String.fromCharCode(0xdc00) })).toThrow(
        CredentialError,
      )
    })
  })

  describe('sealTotpSecret and openTotpSecret', () => {
    const nonce = Uint8Array.from({ length: 12 }, (_, index) => index + 0x10)
    const operatorId = 'opr_01jz0000000000000000000000'

    it('round-trips under K_field with the operator id as associated data', async () => {
      const { field } = await deriveKeys(MASTER, 'prod')
      const sealed = await sealTotpSecret(field, RFC_SECRET, operatorId, nonce)
      expect(sealed).toMatch(/^f1\.[A-Za-z0-9_-]{64}$/)
      expect(sealed).not.toContain(RFC_SECRET)
      expect(await openTotpSecret(field, sealed, operatorId)).toBe(RFC_SECRET)
    })

    it('is AES-256-GCM with a 96-bit nonce, readable by an independent implementation', async () => {
      const { field } = await deriveKeys(MASTER, 'prod')
      const sealed = await sealTotpSecret(field, RFC_SECRET, operatorId, nonce)
      const key = Buffer.from(hkdfSync('sha256', Buffer.from(MASTER, 'base64'), 'prod', 'ayumi/field/v1', 32))
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from(operatorId, 'utf8'))
      const body = Buffer.concat([cipher.update(Buffer.from('12345678901234567890')), cipher.final()])
      const expected = Buffer.concat([nonce, body, cipher.getAuthTag()])
      expect(Buffer.from(base64UrlDecode(sealed.slice(3))!)).toEqual(expected)
    })

    it('cannot be opened for another operator, with another key or after a change', async () => {
      const prod = await deriveKeys(MASTER, 'prod')
      const dev = await deriveKeys(MASTER, 'dev')
      const sealed = await sealTotpSecret(prod.field, RFC_SECRET, operatorId, nonce)
      expect(await openTotpSecret(prod.field, sealed, 'opr_01jz0000000000000000000001')).toBeNull()
      expect(await openTotpSecret(dev.field, sealed, operatorId)).toBeNull()
      expect(await openTotpSecret(prod.handle, sealed, operatorId)).toBeNull()
      for (let index = 0; index < sealed.length; index += 1) {
        const replacement = sealed[index] === 'A' ? 'B' : 'A'
        const tampered = sealed.slice(0, index) + replacement + sealed.slice(index + 1)
        expect(await openTotpSecret(prod.field, tampered, operatorId), `character ${index}`).toBeNull()
      }
    })

    it('returns null for malformed input without throwing', async () => {
      const { field } = await deriveKeys(MASTER, 'prod')
      for (const sealed of [undefined, null, 7, '', 'f1.', 'f1.AAAA', 'f2.AAAA', `f1.${'A'.repeat(200)}`]) {
        expect(await openTotpSecret(field, sealed, operatorId)).toBeNull()
      }
      const sealed = await sealTotpSecret(field, RFC_SECRET, operatorId, nonce)
      expect(await openTotpSecret(field, sealed, '')).toBeNull()
      expect(await openTotpSecret(field, sealed, undefined as unknown as string)).toBeNull()
    })

    it('refuses to seal a malformed secret, operator id or nonce', async () => {
      const { field } = await deriveKeys(MASTER, 'prod')
      await expect(sealTotpSecret(field, 'bad', operatorId, nonce)).rejects.toThrow(CredentialError)
      await expect(sealTotpSecret(field, RFC_SECRET, '', nonce)).rejects.toThrow(CredentialError)
      await expect(sealTotpSecret(field, RFC_SECRET, 'o'.repeat(65), nonce)).rejects.toThrow(CredentialError)
      await expect(sealTotpSecret(field, RFC_SECRET, operatorId, new Uint8Array(16))).rejects.toThrow()
    })
  })
})

describe('recovery codes', () => {
  const random = Uint8Array.from({ length: 100 }, (_, index) => (index * 89 + 7) & 0xff)

  it('makes ten codes of 16 base32 characters from 100 random bytes', () => {
    const codes = generateRecoveryCodes(random)
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT)
    expect(new Set(codes).size).toBe(10)
    codes.forEach((code, index) => {
      expect(code).toMatch(/^[A-Z2-7]{16}$/)
      expect(base32Decode(code)).toEqual(random.subarray(index * 10, index * 10 + 10))
    })
  })

  it('refuses the wrong amount of randomness and repeated codes', () => {
    for (const length of [0, 99, 101, 160]) {
      expect(() => generateRecoveryCodes(new Uint8Array(length))).toThrow(CredentialError)
    }
    expect(() => generateRecoveryCodes(new Uint8Array(100))).toThrow(CredentialError)
  })

  it('formats in groups of four and reads the formatted text back', () => {
    const [code] = generateRecoveryCodes(random) as [string]
    const formatted = formatRecoveryCode(code)
    expect(formatted).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/)
    expect(normalizeRecoveryCode(formatted)).toBe(code)
    expect(normalizeRecoveryCode(formatted.toLowerCase())).toBe(code)
    expect(normalizeRecoveryCode(` ${formatted.replaceAll('-', ' ')} `)).toBe(code)
    expect(normalizeRecoveryCode(code)).toBe(code)
    expect(() => formatRecoveryCode('nope')).toThrow(CredentialError)
  })

  it.each([
    undefined,
    null,
    7,
    '',
    'ABCD',
    'ABCD-EFGH-IJKL-MNO',
    'ABCD-EFGH-IJKL-MNOPQ',
    'ABCD-EFGH-IJKL-MNO1',
    'ABCD_EFGH_IJKL_MNOP',
    'A'.repeat(65),
  ])('does not accept %j as a recovery code', (input) => {
    expect(normalizeRecoveryCode(input)).toBeNull()
  })

  it('stores the SHA-256 of the normalized code', async () => {
    const [code] = generateRecoveryCodes(random) as [string]
    const expected = createHash('sha256').update(code, 'utf8').digest('hex')
    expect(await hashRecoveryCode(code)).toBe(expected)
    expect(await hashRecoveryCode(formatRecoveryCode(code).toLowerCase())).toBe(expected)
    await expect(hashRecoveryCode('nope')).rejects.toThrow(CredentialError)
  })

  it('finds a submitted code among the stored hashes', async () => {
    const codes = generateRecoveryCodes(random)
    const hashes = await Promise.all(codes.map(hashRecoveryCode))
    expect(await findRecoveryCode(hashes, codes[0])).toBe(0)
    expect(await findRecoveryCode(hashes, formatRecoveryCode(codes[7]!).toLowerCase())).toBe(7)
    expect(await findRecoveryCode(hashes.slice(1), codes[0])).toBe(-1)
    expect(await findRecoveryCode([], codes[0])).toBe(-1)
    expect(await findRecoveryCode(hashes, 'AAAAAAAAAAAAAAAA')).toBe(-1)
  })

  it('never matches malformed input, even against a stored hash made of zeros', async () => {
    const zeros = '0'.repeat(64)
    for (const input of [undefined, null, '', 'nope', 123456, zeros]) {
      expect(await findRecoveryCode([zeros], input)).toBe(-1)
    }
    expect(
      await findRecoveryCode([undefined as unknown as string, 7 as unknown as string], 'AAAAAAAAAAAAAAAA'),
    ).toBe(-1)
  })
})

describe('secret tokens', () => {
  const random = Uint8Array.from({ length: 32 }, (_, index) => 255 - index * 3)

  it('encodes 256 random bits as 43 base64url characters', () => {
    const token = encodeSecretToken(random)
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(base64UrlDecode(token)).toEqual(random)
    for (const length of [0, 16, 31, 33, 64]) {
      expect(() => encodeSecretToken(new Uint8Array(length))).toThrow(CredentialError)
    }
  })

  it('stores only the SHA-256 of the decoded token', async () => {
    const token = encodeSecretToken(random)
    const hash = await hashSecretToken(token)
    expect(hash).toBe(createHash('sha256').update(random).digest('hex'))
    expect(hash).not.toContain(token)
  })

  it('verifies a token against its stored hash only', async () => {
    const token = encodeSecretToken(random)
    const other = encodeSecretToken(new Uint8Array(32).fill(1))
    const hash = (await hashSecretToken(token))!
    expect(await verifySecretToken(token, hash)).toBe(true)
    expect(await verifySecretToken(other, hash)).toBe(false)
    expect(await verifySecretToken(token, hash.toUpperCase())).toBe(false)
    expect(await verifySecretToken(token, '')).toBe(false)
    expect(await verifySecretToken(token, undefined as unknown as string)).toBe(false)
  })

  it.each([
    undefined,
    null,
    7,
    '',
    'short',
    'A'.repeat(42),
    'A'.repeat(44),
    `${'A'.repeat(42)}=`,
    `${'A'.repeat(42)}+`,
    `${'A'.repeat(42)}B`,
  ])('treats %j as no token at all', async (token) => {
    expect(await hashSecretToken(token)).toBeNull()
    expect(await verifySecretToken(token, '0'.repeat(64))).toBe(false)
  })

  it('keeps credential tokens for 72 hours', () => {
    expect(CREDENTIAL_TOKEN_TTL_MS).toBe(72 * 60 * 60 * 1000)
  })
})
