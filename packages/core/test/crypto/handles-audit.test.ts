import { createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { base64UrlDecode, base64UrlEncode, canonicalJson, utf8Decode } from '../../src/conventions/index.js'
import {
  CryptoInputError,
  HANDLE_TTL_MS,
  auditHash,
  deriveKeys,
  isProfileId,
  openHandle,
  sealHandle,
  verifyAuditHash,
} from '../../src/crypto/index.js'
import { AUDIT_GENESIS_HASH } from '../../src/model/limits.js'

const MASTER = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
const NOW = 1_796_117_400_000
const VISITOR_PROFILE = 'v:3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60'
const USER_PROFILE = `u:k1.${'Ab0_-'.repeat(8)}xyz`
const nonce = Uint8Array.from({ length: 12 }, (_, index) => 0xa0 + index)

describe('profile ids', () => {
  it('recognises the two forms', () => {
    expect(isProfileId(VISITOR_PROFILE)).toBe(true)
    expect(isProfileId(USER_PROFILE)).toBe(true)
    for (const value of [
      '',
      'v:',
      'v:short',
      'u:user-123',
      'x:3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60',
      `${USER_PROFILE}A`,
      7,
      null,
    ]) {
      expect(isProfileId(value)).toBe(false)
    }
  })
})

describe('sealHandle and openHandle', () => {
  it('round-trips both kinds of profile id', async () => {
    const { handle: key } = await deriveKeys(MASTER, 'prod')
    for (const profileId of [VISITOR_PROFILE, USER_PROFILE]) {
      const handle = await sealHandle(key, profileId, NOW, nonce)
      expect(handle).toMatch(/^h1\.[A-Za-z0-9_-]+$/)
      expect(await openHandle(key, handle, NOW)).toEqual({
        ok: true,
        profileId,
        expiresAt: NOW + HANDLE_TTL_MS,
      })
    }
  })

  it('is valid for 15 minutes, to the millisecond', async () => {
    const { handle: key } = await deriveKeys(MASTER, 'prod')
    const handle = await sealHandle(key, VISITOR_PROFILE, NOW, nonce)
    expect(HANDLE_TTL_MS).toBe(15 * 60 * 1000)
    expect((await openHandle(key, handle, NOW + HANDLE_TTL_MS - 1)).ok).toBe(true)
    expect(await openHandle(key, handle, NOW + HANDLE_TTL_MS)).toEqual({ ok: false, reason: 'expired' })
    expect(await openHandle(key, handle, NOW + HANDLE_TTL_MS + 1)).toEqual({ ok: false, reason: 'expired' })
    expect((await openHandle(key, handle, Number.NaN)).ok).toBe(false)
  })

  it('hides the profile id', async () => {
    const { handle: key } = await deriveKeys(MASTER, 'prod')
    const handle = await sealHandle(key, VISITOR_PROFILE, NOW, nonce)
    const bytes = base64UrlDecode(handle.slice(3))!
    expect(handle).not.toContain('3f0e2a52')
    expect(Buffer.from(bytes).toString('latin1')).not.toContain('3f0e2a52')
    expect(bytes.subarray(0, 12)).toEqual(nonce)
  })

  it('draws a fresh nonce when none is supplied', async () => {
    const { handle: key } = await deriveKeys(MASTER, 'prod')
    const handles = new Set<string>()
    for (let count = 0; count < 20; count += 1) handles.add(await sealHandle(key, VISITOR_PROFILE, NOW))
    expect(handles.size).toBe(20)
    for (const handle of handles) expect((await openHandle(key, handle, NOW)).ok).toBe(true)
  })

  it('is deterministic for a given nonce', async () => {
    const { handle: key } = await deriveKeys(MASTER, 'prod')
    expect(await sealHandle(key, VISITOR_PROFILE, NOW, nonce)).toBe(
      await sealHandle(key, VISITOR_PROFILE, NOW, nonce),
    )
  })

  it('rejects a change to any single character', async () => {
    const { handle: key } = await deriveKeys(MASTER, 'prod')
    const handle = await sealHandle(key, VISITOR_PROFILE, NOW, nonce)
    for (let index = 0; index < handle.length; index += 1) {
      const replacement = handle[index] === 'A' ? 'B' : 'A'
      const tampered = handle.slice(0, index) + replacement + handle.slice(index + 1)
      expect((await openHandle(key, tampered, NOW)).ok, `character ${index}`).toBe(false)
    }
  })

  it('rejects the handle of another environment or another purpose key', async () => {
    const prod = await deriveKeys(MASTER, 'prod')
    const dev = await deriveKeys(MASTER, 'dev')
    const handle = await sealHandle(prod.handle, VISITOR_PROFILE, NOW, nonce)
    expect(await openHandle(dev.handle, handle, NOW)).toEqual({ ok: false, reason: 'invalid' })
    expect(await openHandle(prod.field, handle, NOW)).toEqual({ ok: false, reason: 'invalid' })
    expect(await openHandle(prod.audit, handle, NOW)).toEqual({ ok: false, reason: 'invalid' })
  })

  it.each([undefined, null, 7, {}, '', 'h1.', 'h1.AAAA', 'h2.AAAA', 'h1.****', `h1.${'A'.repeat(600)}`])(
    'returns a failure for %j without throwing',
    async (handle) => {
      const { handle: key } = await deriveKeys(MASTER, 'prod')
      const result = await openHandle(key, handle, NOW)
      expect(result.ok).toBe(false)
    },
  )

  it('truncated and extended handles fail', async () => {
    const { handle: key } = await deriveKeys(MASTER, 'prod')
    const handle = await sealHandle(key, VISITOR_PROFILE, NOW, nonce)
    for (const candidate of [
      handle.slice(0, -1),
      handle.slice(0, -4),
      `${handle}AAAA`,
      `${handle}=`,
      ` ${handle}`,
    ]) {
      expect((await openHandle(key, candidate, NOW)).ok).toBe(false)
    }
  })

  it('refuses to seal anything that is not a profile id, a valid time or a 96-bit nonce', async () => {
    const { handle: key } = await deriveKeys(MASTER, 'prod')
    await expect(sealHandle(key, 'user-123', NOW, nonce)).rejects.toThrow(CryptoInputError)
    await expect(sealHandle(key, '', NOW, nonce)).rejects.toThrow(CryptoInputError)
    await expect(sealHandle(key, VISITOR_PROFILE, Number.NaN, nonce)).rejects.toThrow(CryptoInputError)
    await expect(sealHandle(key, VISITOR_PROFILE, -1, nonce)).rejects.toThrow(CryptoInputError)
    await expect(sealHandle(key, VISITOR_PROFILE, NOW, new Uint8Array(8))).rejects.toThrow(CryptoInputError)
  })
})

describe('auditHash', () => {
  const entry = {
    id: 'aud_01jz0000000000000000000000',
    seq: 1,
    at: '2026-12-01T09:30:00.000Z',
    actor: { type: 'operator', id: 'opr_01jz0000000000000000000000', label: 'Owner' },
    action: 'campaign.publish',
    target: { type: 'campaign', id: 'cmp_01jz0000000000000000000000' },
    outcome: 'success',
    requestId: 'req-1',
    details: { revision: 2, note: 'spring' },
    prevHash: AUDIT_GENESIS_HASH,
  }

  function reference(prevHash: string, body: Record<string, unknown>): string {
    const key = Buffer.from(hkdfSync('sha256', Buffer.from(MASTER, 'base64'), 'prod', 'ayumi/audit/v1', 32))
    return createHmac('sha256', key)
      .update(`${prevHash}\n${canonicalJson(body)}`, 'utf8')
      .digest('hex')
  }

  it('starts the chain from 64 zeros', () => {
    expect(AUDIT_GENESIS_HASH).toBe('0'.repeat(64))
  })

  it('is hex(HMAC-SHA-256(K_audit, prevHash + "\\n" + canonicalJson(entry without hash)))', async () => {
    const { audit } = await deriveKeys(MASTER, 'prod')
    const hash = await auditHash(audit, AUDIT_GENESIS_HASH, entry)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(hash).toBe(reference(AUDIT_GENESIS_HASH, entry))
  })

  it('ignores a hash field and the order of the properties', async () => {
    const { audit } = await deriveKeys(MASTER, 'prod')
    const hash = await auditHash(audit, AUDIT_GENESIS_HASH, entry)
    expect(await auditHash(audit, AUDIT_GENESIS_HASH, { ...entry, hash: 'f'.repeat(64) })).toBe(hash)
    const reordered = Object.fromEntries(Object.entries(entry).reverse())
    expect(await auditHash(audit, AUDIT_GENESIS_HASH, reordered)).toBe(hash)
  })

  it('changes with every field, with the previous hash and with the key', async () => {
    const prod = await deriveKeys(MASTER, 'prod')
    const dev = await deriveKeys(MASTER, 'dev')
    const hash = await auditHash(prod.audit, AUDIT_GENESIS_HASH, entry)
    const variants: Record<string, unknown>[] = [
      { ...entry, seq: 2 },
      { ...entry, action: 'campaign.pause' },
      { ...entry, outcome: 'denied' },
      { ...entry, actor: { ...entry.actor, label: 'Other' } },
      { ...entry, details: { ...entry.details, revision: 3 } },
      { ...entry, target: undefined },
      { ...entry, extra: null },
    ]
    for (const variant of variants) {
      expect(await auditHash(prod.audit, AUDIT_GENESIS_HASH, variant)).not.toBe(hash)
    }
    const next = { ...entry, prevHash: hash }
    expect(await auditHash(prod.audit, hash, next)).not.toBe(hash)
    expect(await auditHash(dev.audit, AUDIT_GENESIS_HASH, entry)).not.toBe(hash)
    expect(await auditHash(prod.csrf, AUDIT_GENESIS_HASH, entry)).not.toBe(hash)
  })

  it('links a chain that verifies and breaks when an entry is altered', async () => {
    const { audit } = await deriveKeys(MASTER, 'prod')
    const chain: (typeof entry & { hash: string })[] = []
    let prevHash = AUDIT_GENESIS_HASH
    for (let seq = 1; seq <= 4; seq += 1) {
      const body = { ...entry, seq, prevHash }
      const hash = await auditHash(audit, prevHash, body)
      chain.push({ ...body, hash })
      prevHash = hash
    }
    let previous = AUDIT_GENESIS_HASH
    for (const link of chain) {
      expect(await verifyAuditHash(audit, previous, link)).toBe(true)
      previous = link.hash
    }
    const altered = { ...chain[1]!, action: 'campaign.archive' }
    expect(await verifyAuditHash(audit, chain[0]!.hash, altered)).toBe(false)
    expect(await verifyAuditHash(audit, chain[1]!.hash, chain[1]!)).toBe(false)
    expect(await verifyAuditHash(audit, AUDIT_GENESIS_HASH, chain[1]!)).toBe(false)
  })

  it('refuses a previous hash in the wrong form or one that contradicts the entry', async () => {
    const { audit } = await deriveKeys(MASTER, 'prod')
    for (const prevHash of [
      '',
      '0'.repeat(63),
      '0'.repeat(65),
      'G'.repeat(64),
      'A'.repeat(64),
      `${'0'.repeat(63)}\n`,
    ]) {
      await expect(auditHash(audit, prevHash, { ...entry, prevHash })).rejects.toThrow(CryptoInputError)
    }
    await expect(auditHash(audit, 'a'.repeat(64), entry)).rejects.toThrow(CryptoInputError)
  })

  it('verifyAuditHash never throws', async () => {
    const { audit } = await deriveKeys(MASTER, 'prod')
    const hash = await auditHash(audit, AUDIT_GENESIS_HASH, entry)
    expect(await verifyAuditHash(audit, AUDIT_GENESIS_HASH, { ...entry, hash })).toBe(true)
    expect(await verifyAuditHash(audit, AUDIT_GENESIS_HASH, entry)).toBe(false)
    expect(await verifyAuditHash(audit, AUDIT_GENESIS_HASH, { ...entry, hash: 7 })).toBe(false)
    expect(await verifyAuditHash(audit, 'nonsense', { ...entry, hash })).toBe(false)
    expect(await verifyAuditHash(audit, 'a'.repeat(64), { ...entry, hash })).toBe(false)
    expect(
      await verifyAuditHash(audit, AUDIT_GENESIS_HASH, { ...entry, hash, details: { bad: Number.NaN } }),
    ).toBe(false)
  })

  it('keeps the plain text of a sealed value out of reach of the audit key', async () => {
    const { audit, handle } = await deriveKeys(MASTER, 'prod')
    const sealed = await sealHandle(handle, VISITOR_PROFILE, NOW, nonce)
    expect((await openHandle(audit, sealed, NOW)).ok).toBe(false)
    expect(utf8Decode(base64UrlDecode(base64UrlEncode(nonce))!)).toBeNull()
  })
})
