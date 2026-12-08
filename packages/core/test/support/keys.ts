import {
  type DerivedKeys,
  type PrepareEventsInput,
  buildDecisionTokenPayload,
  createIdentityProof,
  deriveKeys,
  deriveTokenKey,
  signDecisionToken,
} from '../../src/index.js'
import { NOW, VISITOR_ID, campaignId, iso, variantId } from './builders.js'

export const ENVIRONMENT = 'prod'
export const MASTER_SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
export const TOKEN_SECRET = 'ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8='
export const PREVIOUS_TOKEN_SECRET = 'QEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaW1xdXl8='
export const IDENTITY_SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
export const PREVIOUS_IDENTITY_SECRET = 'YGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn8='
export const FOREIGN_SECRET = 'gIGCg4SFhoeIiYqLjI2Oj5CRkpOUlZaXmJmam5ydnp8='

export interface TestKeys {
  derived: DerivedKeys
  tokenKey: CryptoKey
  previousTokenKey: CryptoKey
  foreignTokenKey: CryptoKey
}

let cached: Promise<TestKeys> | undefined

async function createKeys(): Promise<TestKeys> {
  const [derived, tokenKey, previousTokenKey, foreignTokenKey] = await Promise.all([
    deriveKeys(MASTER_SECRET, ENVIRONMENT),
    deriveTokenKey(TOKEN_SECRET, ENVIRONMENT),
    deriveTokenKey(PREVIOUS_TOKEN_SECRET, ENVIRONMENT),
    deriveTokenKey(FOREIGN_SECRET, ENVIRONMENT),
  ])
  return { derived, tokenKey, previousTokenKey, foreignTokenKey }
}

export function testKeys(): Promise<TestKeys> {
  cached ??= createKeys()
  return cached
}

export interface TokenOptions {
  key?: CryptoKey
  campaignId?: string
  variantId?: string | null
  revision?: number
  visitorId?: string
  issuedAt?: number
  preview?: boolean
}

export async function token(options: TokenOptions = {}): Promise<string> {
  const keys = await testKeys()
  const payload = await buildDecisionTokenPayload({
    campaignId: options.campaignId ?? campaignId(1),
    variantId: options.variantId === undefined ? variantId(1) : options.variantId,
    revision: options.revision ?? 1,
    visitorId: options.visitorId ?? VISITOR_ID,
    issuedAt: options.issuedAt ?? NOW - 60_000,
    ...(options.preview === true ? { preview: true } : {}),
  })
  return signDecisionToken(options.key ?? keys.tokenKey, payload)
}

export interface ProofOptions {
  secret?: string
  environment?: string
  userId?: string
  expiry?: number
  binding?: string
}

export function proof(options: ProofOptions = {}): Promise<string> {
  return createIdentityProof(options.secret ?? IDENTITY_SECRET, {
    environment: options.environment ?? ENVIRONMENT,
    userId: options.userId ?? 'user-123',
    expiry: options.expiry ?? Math.floor(NOW / 1000) + 3600,
    ...(options.binding === undefined ? {} : { binding: options.binding }),
  })
}

export type ClientInputOverrides = Partial<Omit<PrepareEventsInput, 'origin'>> & {
  origin?: Partial<Extract<PrepareEventsInput['origin'], { kind: 'client' }>>
}

export async function clientInput(
  events: readonly unknown[],
  overrides: ClientInputOverrides = {},
): Promise<PrepareEventsInput> {
  const keys = await testKeys()
  const { origin, ...rest } = overrides
  return {
    events,
    now: NOW,
    keys: keys.derived,
    tokenKeys: [keys.tokenKey, keys.previousTokenKey],
    identity: {
      verification: 'required',
      environment: ENVIRONMENT,
      secrets: [IDENTITY_SECRET, PREVIOUS_IDENTITY_SECRET],
    },
    privacy: { pii: {}, pathPatterns: [] },
    ...rest,
    origin: { kind: 'client', visitorId: VISITOR_ID, platform: 'web', clientTime: iso(NOW), ...origin },
  }
}

export async function serverInput(
  events: readonly unknown[],
  overrides: Partial<Omit<PrepareEventsInput, 'origin'>> = {},
): Promise<PrepareEventsInput> {
  const keys = await testKeys()
  return {
    events,
    now: NOW,
    keys: keys.derived,
    tokenKeys: [keys.tokenKey, keys.previousTokenKey],
    identity: { verification: 'required', environment: ENVIRONMENT, secrets: [IDENTITY_SECRET] },
    privacy: { pii: {}, pathPatterns: [] },
    ...overrides,
    origin: { kind: 'server' },
  }
}
