import { describe, expect, it } from 'vitest'
import type { Permission, Role } from '../src/access/index.js'
import { canManageOperator } from '../src/access/index.js'
import { campaignTransition } from '../src/campaigns/index.js'
import type { CampaignAction, TransitionContext } from '../src/campaigns/index.js'
import { deriveKeys } from '../src/crypto/index.js'
import type { Rule, RuleGroup } from '../src/model/index.js'
import {
  MAX_RULE_GROUPS,
  countGroups,
  hashedValueSchema,
  operandSchema,
  profilePropertiesSchema,
  ruleGroupSchema,
} from '../src/model/index.js'
import { hashedValue, userKey } from '../src/privacy/index.js'
import { ALICE, BOB, HASH_ONE, makeCampaign } from './campaigns/helpers.js'
import { MASTER_SECRET } from './support/keys.js'

const NOW = Date.parse('2026-03-10T03:00:00.000Z')

function context(permissions: unknown): TransitionContext {
  return {
    actor: { id: ALICE, permissions: permissions as Permission[] },
    approval: 'required',
    now: NOW,
    definitionHash: HASH_ONE,
    validation: { problems: [], requiredVariables: [] },
    missingSegments: [],
    activeApprovers: 2,
    recentlyAuthenticated: false,
    previousSignature: null,
    liveEventKeys: 0,
  }
}

function group(children: Rule[]): RuleGroup {
  return { kind: 'group', op: 'and', children }
}

function hundredGroups(extra: number): RuleGroup {
  const branches = Array.from({ length: 9 }, () => group(Array.from({ length: 10 }, () => group([]))))
  return group([...branches, ...Array.from({ length: extra }, () => group([]))])
}

describe('pseudonymized values', () => {
  it('have exactly the form that pseudonymization produces', async () => {
    const keys = await deriveKeys(MASTER_SECRET, 'prod')
    const hashed = await hashedValue(keys, 'email', 'aki@example.com')
    expect(hashedValueSchema.safeParse(hashed).success).toBe(true)
    expect(hashedValueSchema.safeParse({ hashed: await userKey(keys, 'user-1') }).success).toBe(true)
  })

  it.each([
    'x',
    'k1.abc',
    `k1.${'A'.repeat(42)}`,
    `k1.${'A'.repeat(44)}`,
    `k2.${'A'.repeat(43)}`,
    `K1.${'A'.repeat(43)}`,
    `k1.${'A'.repeat(42)}=`,
    `k1.${'A'.repeat(42)}+`,
    `k1.${'A'.repeat(43)}\n`,
    '<img src=x onerror=alert(1)>',
    'aki@example.com',
  ])('are not accepted in any other form (%j)', (text) => {
    expect(hashedValueSchema.safeParse({ hashed: text }).success).toBe(false)
    expect(operandSchema.safeParse({ hashed: text }).success).toBe(false)
    expect(profilePropertiesSchema.safeParse({ email: { hashed: text } }).success).toBe(false)
  })
})

describe('campaignTransition and the permissions of the actor', () => {
  const campaign = makeCampaign({ status: 'draft', editors: [BOB] })
  const submit: CampaignAction = { type: 'submit', version: campaign.version }

  it('accepts the permission from a list', () => {
    expect(campaignTransition(campaign, submit, context(['campaign:submit'])).ok).toBe(true)
    expect(campaignTransition(campaign, submit, context(['campaign:read']))).toMatchObject({
      ok: false,
      code: 'forbidden',
    })
  })

  it.each([
    ['text that contains the permission', 'campaign:read,campaign:submit'],
    ['a set', new Set(['campaign:submit'])],
    ['an object with includes', { includes: () => true }],
    ['nothing', undefined],
  ])('refuses permissions given as %s', (_name, permissions) => {
    expect(() => campaignTransition(campaign, submit, context(permissions))).toThrow(TypeError)
  })

  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'])(
    'answers forbidden for the unknown action %s, whatever the actor holds',
    (type) => {
      const action = { type, version: campaign.version } as unknown as CampaignAction
      const everything = context([
        'campaign:write',
        'campaign:submit',
        'campaign:approve',
        'campaign:publish',
      ])
      expect(campaignTransition(campaign, action, everything)).toMatchObject({ ok: false, code: 'forbidden' })
      const tricky = context([Object, Object.prototype, undefined])
      expect(campaignTransition(campaign, action, tricky)).toMatchObject({ ok: false, code: 'forbidden' })
    },
  )
})

describe('canManageOperator and role names', () => {
  const owner = { id: ALICE, role: 'owner' as Role }
  const target = { id: BOB, role: 'editor' as Role, status: 'active' as const }

  it('lets an owner use every role of the catalogue', () => {
    expect(canManageOperator(owner, null, { action: 'invite', role: 'publisher' })).toEqual({ allowed: true })
    expect(
      canManageOperator(owner, target, { action: 'change_role', role: 'admin', activeOwners: 1 }),
    ).toEqual({ allowed: true })
  })

  it.each(['superuser', 'Owner', '', 'constructor', '__proto__'])(
    'refuses the unknown role %j even for an owner',
    (name) => {
      const role = name as Role
      const refused = { allowed: false, code: 'forbidden' }
      expect(canManageOperator(owner, null, { action: 'invite', role })).toEqual(refused)
      expect(canManageOperator(owner, target, { action: 'change_role', role, activeOwners: 2 })).toEqual(
        refused,
      )
      expect(canManageOperator(owner, { ...target, role }, { action: 'disable', activeOwners: 2 })).toEqual(
        refused,
      )
      expect(canManageOperator({ id: ALICE, role }, target, { action: 'enable' })).toEqual(refused)
    },
  )
})

describe('the number of groups in a rule', () => {
  it('counts every group, the root included', () => {
    expect(countGroups(group([]))).toBe(1)
    expect(countGroups(group([group([group([])]), { kind: 'identity', value: 'anonymous' }]))).toBe(3)
    expect(countGroups({ kind: 'identity', value: 'anonymous' })).toBe(0)
  })

  it('is bounded, so that empty groups cannot make every decision walk a huge tree', () => {
    expect(MAX_RULE_GROUPS).toBe(100)
    expect(countGroups(hundredGroups(0))).toBe(MAX_RULE_GROUPS)
    expect(ruleGroupSchema.safeParse(hundredGroups(0)).success).toBe(true)
    expect(countGroups(hundredGroups(1))).toBe(MAX_RULE_GROUPS + 1)
    expect(ruleGroupSchema.safeParse(hundredGroups(1)).success).toBe(false)
    const bushy = group(Array.from({ length: 50 }, () => group(Array.from({ length: 50 }, () => group([])))))
    expect(countGroups(bushy)).toBe(2551)
    expect(ruleGroupSchema.safeParse(bushy).success).toBe(false)
  })

  it('still accepts fifty conditions that each sit in a group of their own', () => {
    const rule = group(
      Array.from({ length: 50 }, () => group([{ kind: 'identity', value: 'identified' } as const])),
    )
    expect(ruleGroupSchema.safeParse(rule).success).toBe(true)
  })
})
