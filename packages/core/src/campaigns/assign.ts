import { utf8Encode } from '../conventions/index.js'
import { hmacSha256 } from '../crypto/index.js'
import { HOLDOUT_ARM, MAX_ALLOCATION, MAX_REVISION } from '../model/index.js'

export interface ArmSlot {
  readonly id: string
  readonly allocation: number
  readonly enabled: boolean
}

const LINE_FEED = '\n'

function requirePart(name: string, value: string): void {
  // The parts are joined with line feeds, so a part that contained one could imitate another campaign or profile.
  if (typeof value !== 'string' || value.length === 0 || value.includes(LINE_FEED)) {
    throw new TypeError(`${name} must be a non-empty string without line breaks`)
  }
}

export async function assignmentBucket(
  key: CryptoKey,
  campaignId: string,
  revision: number,
  profileId: string,
): Promise<number> {
  requirePart('campaignId', campaignId)
  requirePart('profileId', profileId)
  if (!Number.isInteger(revision) || revision < 1 || revision > MAX_REVISION) {
    throw new RangeError('revision must be an integer experiment revision')
  }
  const mac = await hmacSha256(key, utf8Encode(`${campaignId}\n${revision}\n${profileId}`))
  return new DataView(mac.buffer, mac.byteOffset, mac.byteLength).getUint32(0, false) % MAX_ALLOCATION
}

export function armForBucket(bucket: number, variants: readonly ArmSlot[]): string | null {
  if (!Number.isInteger(bucket) || bucket < 0 || bucket >= MAX_ALLOCATION) {
    throw new RangeError('bucket must be an integer from 0 to 9999')
  }
  let end = 0
  for (const variant of variants) {
    if (!Number.isInteger(variant.allocation) || variant.allocation < 0) {
      throw new RangeError('an allocation must be a non-negative integer of basis points')
    }
    end += variant.allocation
    if (end > MAX_ALLOCATION) throw new RangeError('the allocations exceed 10000 basis points')
    if (bucket < end) return variant.enabled ? variant.id : null
  }
  return HOLDOUT_ARM
}

export async function assignArm(
  key: CryptoKey,
  campaignId: string,
  revision: number,
  profileId: string,
  variants: readonly ArmSlot[],
): Promise<string | null> {
  return armForBucket(await assignmentBucket(key, campaignId, revision, profileId), variants)
}
