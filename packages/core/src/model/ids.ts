import { z } from 'zod'
import {
  CLIENT_ID_PATTERN,
  CLIENT_KEY_PATTERN,
  PROFILE_ID_PATTERN,
  ULID_SOURCE,
  PSEUDONYM_PATTERN,
} from './limits.js'

const ULID_PATTERN = new RegExp(`^${ULID_SOURCE}$`)

export const ID_PREFIXES = {
  campaign: 'cmp',
  variant: 'var',
  segment: 'seg',
  operator: 'opr',
  apiKey: 'key',
  operatorSession: 'ses',
  auditEntry: 'aud',
  passkey: 'pk',
  pushCampaign: 'psh',
  pushTest: 'tst',
} as const
export type IdPrefix = (typeof ID_PREFIXES)[keyof typeof ID_PREFIXES]

export function prefixedIdPattern(prefix: IdPrefix): RegExp {
  return new RegExp(`^${prefix}_${ULID_SOURCE}$`)
}

function prefixedIdSchema(prefix: IdPrefix) {
  return z.string().regex(prefixedIdPattern(prefix))
}

export const ulidSchema = z.string().regex(ULID_PATTERN)

export const clientIdSchema = z.string().regex(CLIENT_ID_PATTERN)
export const visitorIdSchema = clientIdSchema
export const sessionIdSchema = clientIdSchema
export const eventIdSchema = clientIdSchema

export const campaignIdSchema = prefixedIdSchema(ID_PREFIXES.campaign)
export const variantIdSchema = prefixedIdSchema(ID_PREFIXES.variant)
export const segmentIdSchema = prefixedIdSchema(ID_PREFIXES.segment)
export const operatorIdSchema = prefixedIdSchema(ID_PREFIXES.operator)
export const apiKeyIdSchema = prefixedIdSchema(ID_PREFIXES.apiKey)
export const operatorSessionIdSchema = prefixedIdSchema(ID_PREFIXES.operatorSession)
export const passkeyIdSchema = prefixedIdSchema(ID_PREFIXES.passkey)
export const auditEntryIdSchema = prefixedIdSchema(ID_PREFIXES.auditEntry)

export const userKeySchema = z.string().regex(PSEUDONYM_PATTERN)
export const profileIdSchema = z.string().regex(PROFILE_ID_PATTERN)

export const clientKeySchema = z.string().regex(CLIENT_KEY_PATTERN)

export const HOLDOUT_ARM = 'holdout'
export const armIdSchema = z.union([variantIdSchema, z.literal(HOLDOUT_ARM)])
