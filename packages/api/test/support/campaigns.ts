import { applyEvents, formatTimestamp } from '@ayumi-cx/core'
import type { CampaignInput, Operator, Platform, Position, Profile, Role, RuleGroup } from '@ayumi-cx/core'
import { createId } from '../../src/kernel/ports/random.js'
import type { CredentialRequests, TestApplication, TestSession } from './test-application.js'

export type DefinitionInputOverrides = Partial<CampaignInput['definition']>

export interface VariantInputOptions {
  id?: string
  name?: string
  allocation?: number
  enabled?: boolean
  position?: Position
  html?: string
  css?: string
}

export function variantInput(
  options: VariantInputOptions = {},
): CampaignInput['definition']['variants'][number] {
  return {
    ...(options.id === undefined ? {} : { id: options.id }),
    name: options.name ?? 'Variant A',
    allocation: options.allocation ?? 5000,
    enabled: options.enabled ?? true,
    content: {
      html: options.html ?? '<p>Hello there</p>',
      css: options.css ?? 'p { color: red; }',
      layout: {
        position: options.position ?? 'center',
        backdrop: false,
        dismissOnBackdrop: false,
        closeButton: true,
      },
    },
  }
}

export function definitionInput(overrides: DefinitionInputOverrides = {}): CampaignInput['definition'] {
  const platforms: Platform[] = ['web']
  return {
    priority: 500,
    coexistence: 'exclusive',
    targeting: {
      platforms,
      audience: 'all',
      segments: { include: [], includeMode: 'any', exclude: [] },
      pages: { include: [], exclude: [] },
      screens: { include: [], exclude: [] },
    },
    schedule: {},
    trigger: { type: 'immediate' },
    frequency: { stopAfterConversion: true },
    variants: [variantInput()],
    ...overrides,
  }
}

export function campaignInput(
  overrides: Partial<Omit<CampaignInput, 'definition'>> & { definition?: DefinitionInputOverrides } = {},
): CampaignInput {
  const { definition, ...rest } = overrides
  return { name: 'Spring welcome', definition: definitionInput(definition), ...rest }
}

export function segmentRule(children: RuleGroup['children'] = []): RuleGroup {
  return {
    kind: 'group',
    op: 'and',
    children: children.length > 0 ? children : [{ kind: 'session_count', operator: 'gte', value: 2 }],
  }
}

export function segmentInput(
  name = 'Returning visitors',
  rule: RuleGroup = segmentRule(),
): {
  name: string
  rule: RuleGroup
} {
  return { name, rule }
}

export interface TestOperator {
  readonly session: TestSession
  readonly http: CredentialRequests
  readonly id: string
}

export async function addOperator(
  test: TestApplication,
  role: Role,
  options: {
    credentialsIssuedBy?: string
    authenticatedAt?: number | null
    status?: Operator['status']
  } = {},
): Promise<TestOperator> {
  const id = createId('opr', test.clock, test.random)
  const now = formatTimestamp(test.clock.now())
  const operator: Operator = {
    id,
    email: `${id.slice(-8).toLowerCase()}@example.com`,
    displayName: `Operator ${role}`,
    role,
    status: options.status ?? 'active',
    mfaEnrolled: false,
    ...(options.credentialsIssuedBy === undefined
      ? {}
      : { credentialsIssuedBy: options.credentialsIssuedBy }),
    createdAt: now,
    updatedAt: now,
    version: 1,
  }
  await test.deps.repositories.operators.create(operator, { recoveryCodeHashes: [], trustedDevices: [] })
  const session = await test.signIn({
    role,
    operatorId: id,
    ...(options.authenticatedAt === undefined ? {} : { authenticatedAt: options.authenticatedAt }),
  })
  return { session, http: test.operator(session), id }
}

export async function readJson<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T
}

export async function storeProfile(
  test: TestApplication,
  profileId: string,
  changes: Partial<Profile> = {},
): Promise<Profile> {
  const empty = applyEvents(null, [], {
    profileId,
    now: test.clock.now(),
    timezone: test.config.timezone,
    live: [],
    registeredEventNames: new Set<string>(),
  }).profile
  const profile: Profile = { ...empty, ...changes }
  await test.deps.repositories.profiles.commit(profile, { ifAbsent: true })
  return profile
}
