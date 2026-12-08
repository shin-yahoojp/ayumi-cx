import { canonicalJson } from '../conventions/index.js'
import { type DerivedKeys, keyedHash } from '../crypto/index.js'
import { PSEUDONYM_PREFIX } from '../model/limits.js'
import type { HashedValue, Scalar } from '../model/primitives.js'
import { isPropertyKey, validateUserId } from '../validation/index.js'

export type PrivacyErrorCode = 'invalid_user_id' | 'invalid_property_key' | 'invalid_property_value'

export class PrivacyError extends Error {
  readonly code: PrivacyErrorCode

  constructor(code: PrivacyErrorCode) {
    super(`invalid input: ${code}`)
    this.name = 'PrivacyError'
    this.code = code
  }
}

export async function userKey(keys: Pick<DerivedKeys, 'user'>, userId: string): Promise<string> {
  const user = validateUserId(userId)
  if (!user.valid) throw new PrivacyError('invalid_user_id')
  return PSEUDONYM_PREFIX + (await keyedHash(keys.user, user.value))
}

function valueText(value: Scalar): string {
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return canonicalJson(value)
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new PrivacyError('invalid_property_value')
  return canonicalJson(value)
}

export async function hashedValue(
  keys: Pick<DerivedKeys, 'property'>,
  key: string,
  value: Scalar,
): Promise<HashedValue> {
  if (typeof key !== 'string' || !isPropertyKey(key)) throw new PrivacyError('invalid_property_key')
  return { hashed: PSEUDONYM_PREFIX + (await keyedHash(keys.property, `${key}\n${valueText(value)}`)) }
}
