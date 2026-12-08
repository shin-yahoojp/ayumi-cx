import type {
  Campaign,
  CampaignState,
  Content,
  Definition,
  RuleGroup,
  Targeting,
  Variant,
} from '../../src/model/index.js'

export const CAMPAIGN_ID = 'cmp_01jd0000000000000000000001'
export const OTHER_CAMPAIGN_ID = 'cmp_01jd0000000000000000000002'
export const VARIANT_A = 'var_01jd000000000000000000000a'
export const VARIANT_B = 'var_01jd000000000000000000000b'
export const VARIANT_C = 'var_01jd000000000000000000000c'
export const SEGMENT_A = 'seg_01jd000000000000000000000a'
export const SEGMENT_B = 'seg_01jd000000000000000000000b'
export const ALICE = 'opr_01jd000000000000000000000a'
export const BOB = 'opr_01jd000000000000000000000b'
export const CAROL = 'opr_01jd000000000000000000000c'
export const HASH_ONE = '1'.repeat(64)
export const HASH_TWO = '2'.repeat(64)
export const HASH_THREE = '3'.repeat(64)

export function at(text: string): number {
  const epochMs = Date.parse(text)
  if (!Number.isFinite(epochMs)) throw new Error('invalid test timestamp')
  return epochMs
}

export function makeContent(overrides: Partial<Content> = {}): Content {
  return {
    html: '<p>Welcome back</p>',
    css: 'p{color:#123456}',
    layout: { position: 'bottom-right', backdrop: false, dismissOnBackdrop: false, closeButton: true },
    ...overrides,
  }
}

export function makeVariant(id: string, overrides: Partial<Variant> = {}): Variant {
  return { id, name: 'Variant', allocation: 4000, enabled: true, content: makeContent(), ...overrides }
}

export function makeTargeting(overrides: Partial<Targeting> = {}): Targeting {
  return {
    platforms: ['web'],
    audience: 'all',
    segments: { include: [], includeMode: 'any', exclude: [] },
    pages: { include: [], exclude: [] },
    screens: { include: [], exclude: [] },
    ...overrides,
  }
}

export function makeDefinition(overrides: Partial<Definition> = {}): Definition {
  return {
    priority: 500,
    coexistence: 'exclusive',
    targeting: makeTargeting(),
    schedule: {},
    trigger: { type: 'immediate' },
    frequency: { stopAfterConversion: true },
    variants: [makeVariant(VARIANT_A, { name: 'First' }), makeVariant(VARIANT_B, { name: 'Second' })],
    ...overrides,
  }
}

export function makeCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    id: CAMPAIGN_ID,
    name: 'Spring welcome',
    status: 'draft',
    definition: makeDefinition(),
    definitionHash: HASH_ONE,
    revisions: [],
    editors: [],
    sanitizer: { policyVersion: 1, configHash: 'c'.repeat(64) },
    warnings: [],
    createdAt: '2026-03-01T00:00:00.000Z',
    updatedAt: '2026-03-01T00:00:00.000Z',
    createdBy: ALICE,
    updatedBy: ALICE,
    version: 3,
    ...overrides,
  }
}

export function makeState(overrides: Partial<CampaignState> = {}): CampaignState {
  return {
    impressions: 0,
    clicks: 0,
    dismissals: 0,
    converted: false,
    sessionImpressions: 0,
    dayImpressions: 0,
    revision: 1,
    arm: VARIANT_A,
    exposedAt: '2026-03-01T00:00:00.000Z',
    lastExposureAt: '2026-03-01T00:00:00.000Z',
    lastTokenIat: 0,
    clicked: false,
    ...overrides,
  }
}

export function andGroup(...children: RuleGroup['children']): RuleGroup {
  return { kind: 'group', op: 'and', children }
}

export function reverseKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item: unknown) => reverseKeys(item)) as T
  if (typeof value !== 'object' || value === null) return value
  const reversed: Record<string, unknown> = {}
  for (const key of Object.keys(value).reverse())
    reversed[key] = reverseKeys((value as Record<string, unknown>)[key])
  return reversed as T
}
