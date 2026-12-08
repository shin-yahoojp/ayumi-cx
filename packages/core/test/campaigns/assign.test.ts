import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { armForBucket, assignArm, assignmentBucket } from '../../src/campaigns/index.js'
import type { ArmSlot } from '../../src/campaigns/index.js'
import { deriveKeys, importHmacKey } from '../../src/crypto/index.js'
import { CAMPAIGN_ID, OTHER_CAMPAIGN_ID, VARIANT_A, VARIANT_B, VARIANT_C } from './helpers.js'

const RAW_KEY = new Uint8Array(32).map((_, index) => (index * 7 + 3) % 256)
const PROFILES = 100_000

const variants: ArmSlot[] = [
  { id: VARIANT_A, allocation: 5000, enabled: true },
  { id: VARIANT_B, allocation: 2500, enabled: true },
  { id: VARIANT_C, allocation: 1500, enabled: false },
]

function profileId(index: number): string {
  return `v:00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`
}

function referenceBucket(campaignId: string, revision: number, profile: string): number {
  const mac = createHmac('sha256', RAW_KEY).update(`${campaignId}\n${revision}\n${profile}`, 'utf8').digest()
  return mac.readUInt32BE(0) % 10_000
}

async function bucketsOf(key: CryptoKey, revision: number, count: number): Promise<number[]> {
  const buckets: number[] = []
  for (let start = 0; start < count; start += 5_000) {
    const batch = Array.from({ length: Math.min(5_000, count - start) }, (_, offset) =>
      assignmentBucket(key, CAMPAIGN_ID, revision, profileId(start + offset)),
    )
    buckets.push(...(await Promise.all(batch)))
  }
  return buckets
}

describe('armForBucket', () => {
  it('gives consecutive ranges in array order and the rest to the holdout', () => {
    expect(armForBucket(0, variants)).toBe(VARIANT_A)
    expect(armForBucket(4999, variants)).toBe(VARIANT_A)
    expect(armForBucket(5000, variants)).toBe(VARIANT_B)
    expect(armForBucket(7499, variants)).toBe(VARIANT_B)
    expect(armForBucket(9000, variants)).toBe('holdout')
    expect(armForBucket(9999, variants)).toBe('holdout')
  })

  it('puts a bucket inside a disabled variant in no arm', () => {
    expect(armForBucket(7500, variants)).toBeNull()
    expect(armForBucket(8999, variants)).toBeNull()
  })

  it('leaves no holdout when the variants take everything, and only a holdout when they take nothing', () => {
    const full: ArmSlot[] = [
      { id: VARIANT_A, allocation: 10_000, enabled: true },
      { id: VARIANT_B, allocation: 0, enabled: true },
    ]
    expect(armForBucket(9999, full)).toBe(VARIANT_A)
    const empty: ArmSlot[] = [{ id: VARIANT_A, allocation: 0, enabled: true }]
    expect(armForBucket(0, empty)).toBe('holdout')
    expect(armForBucket(1234, [])).toBe('holdout')
  })

  it('skips a variant without allocation', () => {
    const slots: ArmSlot[] = [
      { id: VARIANT_A, allocation: 0, enabled: true },
      { id: VARIANT_B, allocation: 1, enabled: true },
    ]
    expect(armForBucket(0, slots)).toBe(VARIANT_B)
    expect(armForBucket(1, slots)).toBe('holdout')
  })

  it('refuses buckets and allocations outside their ranges', () => {
    for (const bucket of [-1, 10_000, 1.5, Number.NaN]) {
      expect(() => armForBucket(bucket, variants)).toThrow(RangeError)
    }
    expect(() => armForBucket(9999, [{ id: VARIANT_A, allocation: -1, enabled: true }])).toThrow(RangeError)
    expect(() => armForBucket(9999, [{ id: VARIANT_A, allocation: 0.5, enabled: true }])).toThrow(RangeError)
    const tooMuch: ArmSlot[] = [
      { id: VARIANT_A, allocation: 6000, enabled: true },
      { id: VARIANT_B, allocation: 6000, enabled: true },
    ]
    expect(() => armForBucket(9999, tooMuch)).toThrow(RangeError)
  })
})

describe('assignArm', () => {
  it('computes the bucket from the first four bytes of the keyed hash, big-endian', async () => {
    const key = await importHmacKey(RAW_KEY)
    for (const [revision, index] of [
      [1, 0],
      [1, 1],
      [2, 1],
      [999_999, 77],
    ] as const) {
      const bucket = await assignmentBucket(key, CAMPAIGN_ID, revision, profileId(index))
      expect(bucket).toBe(referenceBucket(CAMPAIGN_ID, revision, profileId(index)))
      expect(await assignArm(key, CAMPAIGN_ID, revision, profileId(index), variants)).toBe(
        armForBucket(bucket, variants),
      )
    }
  })

  it('is deterministic', async () => {
    const key = await importHmacKey(RAW_KEY)
    const first = await assignArm(key, CAMPAIGN_ID, 3, profileId(42), variants)
    for (let round = 0; round < 5; round += 1) {
      expect(await assignArm(key, CAMPAIGN_ID, 3, profileId(42), variants)).toBe(first)
    }
  })

  it('depends on the key, the campaign, the revision and the profile', async () => {
    const key = await importHmacKey(RAW_KEY)
    const other = await importHmacKey(RAW_KEY.map((byte) => byte ^ 0xff))
    const sample = Array.from({ length: 200 }, (_, index) => profileId(index))
    const buckets = async (useKey: CryptoKey, campaignId: string, revision: number): Promise<number[]> =>
      Promise.all(sample.map((profile) => assignmentBucket(useKey, campaignId, revision, profile)))
    const base = await buckets(key, CAMPAIGN_ID, 1)
    const same = (others: number[]): number => others.filter((bucket, index) => bucket === base[index]).length
    expect(new Set(base).size).toBeGreaterThan(190)
    expect(same(await buckets(other, CAMPAIGN_ID, 1))).toBeLessThan(5)
    expect(same(await buckets(key, OTHER_CAMPAIGN_ID, 1))).toBeLessThan(5)
    expect(same(await buckets(key, CAMPAIGN_ID, 2))).toBeLessThan(5)
  })

  it('works with the assignment key derived for an environment', async () => {
    const secret = Buffer.from(RAW_KEY).toString('base64')
    const keys = await deriveKeys(secret, 'test')
    const arm = await assignArm(keys.assign, CAMPAIGN_ID, 1, profileId(1), variants)
    expect([VARIANT_A, VARIANT_B, 'holdout', null]).toContain(arm)
    expect(await assignArm(keys.assign, CAMPAIGN_ID, 1, profileId(1), variants)).toBe(arm)
  })

  it('refuses parts that could imitate another campaign, revision or profile', async () => {
    const key = await importHmacKey(RAW_KEY)
    await expect(assignArm(key, `${CAMPAIGN_ID}\n1`, 1, profileId(1), variants)).rejects.toThrow(TypeError)
    await expect(assignArm(key, CAMPAIGN_ID, 1, `x\n${profileId(1)}`, variants)).rejects.toThrow(TypeError)
    await expect(assignArm(key, '', 1, profileId(1), variants)).rejects.toThrow(TypeError)
    await expect(assignArm(key, CAMPAIGN_ID, 1, '', variants)).rejects.toThrow(TypeError)
    for (const revision of [0, -1, 1.5, Number.NaN, 1_000_000]) {
      await expect(assignArm(key, CAMPAIGN_ID, revision, profileId(1), variants)).rejects.toThrow(RangeError)
    }
  })

  it(
    'distributes 100,000 profiles over the arms within tolerance of the allocations',
    { timeout: 120_000 },
    async () => {
      const key = await importHmacKey(RAW_KEY)
      const buckets = await bucketsOf(key, 1, PROFILES)
      const counts = new Map<string, number>()
      for (const bucket of buckets) {
        const arm = armForBucket(bucket, variants) ?? 'none'
        counts.set(arm, (counts.get(arm) ?? 0) + 1)
      }
      const share = (arm: string): number => (counts.get(arm) ?? 0) / PROFILES
      expect(share(VARIANT_A)).toBeGreaterThan(0.49)
      expect(share(VARIANT_A)).toBeLessThan(0.51)
      expect(share(VARIANT_B)).toBeGreaterThan(0.242)
      expect(share(VARIANT_B)).toBeLessThan(0.258)
      expect(share('none')).toBeGreaterThan(0.143)
      expect(share('none')).toBeLessThan(0.157)
      expect(share('holdout')).toBeGreaterThan(0.094)
      expect(share('holdout')).toBeLessThan(0.106)
      expect(counts.has(VARIANT_C)).toBe(false)
      const deciles = Array.from({ length: 10 }, () => 0)
      for (const bucket of buckets)
        deciles[Math.floor(bucket / 1000)] = (deciles[Math.floor(bucket / 1000)] ?? 0) + 1
      for (const count of deciles) {
        expect(count).toBeGreaterThan(9_500)
        expect(count).toBeLessThan(10_500)
      }
      expect(Math.min(...buckets)).toBeGreaterThanOrEqual(0)
      expect(Math.max(...buckets)).toBeLessThanOrEqual(9_999)
    },
  )

  it('reshuffles the profiles when the revision changes', { timeout: 120_000 }, async () => {
    const key = await importHmacKey(RAW_KEY)
    const sample = 20_000
    const first = await bucketsOf(key, 1, sample)
    const second = await bucketsOf(key, 2, sample)
    const armOf = (bucket: number): string => armForBucket(bucket, variants) ?? 'none'
    let sameArm = 0
    let keptFirstArm = 0
    let inFirstArm = 0
    for (let index = 0; index < sample; index += 1) {
      const before = armOf(first[index] ?? 0)
      const after = armOf(second[index] ?? 0)
      if (before === after) sameArm += 1
      if (before === VARIANT_A) {
        inFirstArm += 1
        if (after === VARIANT_A) keptFirstArm += 1
      }
    }
    const expectedSame = 0.5 ** 2 + 0.25 ** 2 + 0.15 ** 2 + 0.1 ** 2
    expect(sameArm / sample).toBeGreaterThan(expectedSame - 0.02)
    expect(sameArm / sample).toBeLessThan(expectedSame + 0.02)
    expect(keptFirstArm / inFirstArm).toBeGreaterThan(0.47)
    expect(keptFirstArm / inFirstArm).toBeLessThan(0.53)
  })
})
