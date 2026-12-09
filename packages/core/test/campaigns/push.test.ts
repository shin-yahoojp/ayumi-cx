import { describe, expect, it } from 'vitest'
import {
  type PushAction,
  type PushTransitionContext,
  type PushTransitionResult,
  frequencyCapped,
  needsProfile,
  normalizedPushContent,
  pushAudienceMatches,
  pushContentProblems,
  pushDefinitionHash,
  pushTransition,
  sendAtProblem,
} from '../../src/campaigns/index.js'
import type { PushCampaign, PushContent, PushDefinition, RuleGroup } from '../../src/model/index.js'
import { PERMISSIONS } from '../../src/access/index.js'
import { TOKYO, group, makeProfile, safeMap } from '../rules/helpers.js'
import { ALICE, BOB, CAROL, HASH_ONE, HASH_TWO, SEGMENT_A, SEGMENT_B, at } from './helpers.js'

const SCRIPT_SCHEME = ['java', 'script:'].join('')
const PUSH_ID = 'psh_01jd0000000000000000000001'
const COPY_ID = 'psh_01jd0000000000000000000002'
const NOW = at('2026-03-10T03:00:00.000Z')
const POLICY = { linkSchemes: ['exampleapp'], allowHttpLinks: false }
const goldRule: RuleGroup = group('and', [{ kind: 'profile', key: 'tier', operator: 'eq', value: 'gold' }])
const newRule: RuleGroup = group('and', [{ kind: 'session_count', operator: 'lte', value: 1 }])
const RULES = safeMap<RuleGroup | null>({ [SEGMENT_A]: goldRule, [SEGMENT_B]: newRule })

function content(overrides: Partial<PushContent> = {}): PushContent {
  return { title: 'Spring sale', body: 'Up to half off this week.', ...overrides }
}

function definition(overrides: Partial<PushDefinition> = {}): PushDefinition {
  return {
    platforms: ['ios', 'android'],
    audience: 'all',
    segments: { include: [], includeMode: 'any', exclude: [] },
    content: content(),
    sendAt: null,
    frequency: { maxMessages: 1, windowHours: 24 },
    ...overrides,
  }
}

function pushCampaign(overrides: Partial<PushCampaign> = {}): PushCampaign {
  return {
    id: PUSH_ID,
    name: 'Spring push',
    status: 'draft',
    definition: definition(),
    definitionHash: HASH_ONE,
    editors: [ALICE],
    createdAt: '2026-03-01T00:00:00.000Z',
    updatedAt: '2026-03-01T00:00:00.000Z',
    createdBy: ALICE,
    updatedBy: ALICE,
    version: 2,
    ...overrides,
  }
}

function context(overrides: Partial<PushTransitionContext> = {}): PushTransitionContext {
  return {
    actor: { id: BOB, permissions: PERMISSIONS },
    approval: 'required',
    now: NOW,
    configured: true,
    definitionHash: HASH_ONE,
    problems: [],
    segmentRules: RULES,
    activeApprovers: 3,
    recentlyAuthenticated: false,
    ...overrides,
  }
}

function inReview(overrides: Partial<PushCampaign> = {}): PushCampaign {
  return pushCampaign({
    status: 'in_review',
    review: { submittedBy: ALICE, submittedAt: '2026-03-09T00:00:00.000Z', definitionHash: HASH_ONE },
    ...overrides,
  })
}

function succeeded(result: PushTransitionResult): Extract<PushTransitionResult, { ok: true }> {
  if (!result.ok) throw new Error(`expected success, got ${result.code}`)
  return result
}

function failedWith(result: PushTransitionResult): string {
  if (result.ok) throw new Error('expected a failure')
  return result.code
}

describe('pushContentProblems', () => {
  it('accepts plain text with up to 4 line feeds in the body and an allowed link', () => {
    expect(pushContentProblems(content(), POLICY)).toEqual([])
    expect(
      pushContentProblems(content({ body: 'a\nb\nc\nd\ne', link: 'https://shop.example.com/sale' }), POLICY),
    ).toEqual([])
    expect(pushContentProblems(content({ link: 'exampleapp://sale' }), POLICY)).toEqual([])
    expect(pushContentProblems(content({ link: 'mailto:help@example.com' }), POLICY)).toEqual([])
    expect(pushContentProblems(content({ title: ` ${'a'.repeat(80)} ` }), POLICY)).toEqual([])
  })

  it.each([
    ['an empty title', { title: '   ' }, 'definition.content.title', 'required'],
    ['an empty body', { body: '' }, 'definition.content.body', 'required'],
    ['a title of 81 units', { title: 'a'.repeat(81) }, 'definition.content.title', 'too_long'],
    ['a body of 481 units', { body: 'a'.repeat(481) }, 'definition.content.body', 'too_long'],
    ['a body with 5 line feeds', { body: 'a\nb\nc\nd\ne\nf' }, 'definition.content.body', 'line_break'],
    ['a line feed in the title', { title: 'a\nb' }, 'definition.content.title', 'control_character'],
    ['a carriage return in the body', { body: 'a\rb' }, 'definition.content.body', 'control_character'],
    ['a C1 control', { body: 'a\u0085b' }, 'definition.content.body', 'control_character'],
    ['a bidirectional override', { title: 'a‮b' }, 'definition.content.title', 'bidi_control'],
    ['a bidirectional isolate', { body: 'a⁦b' }, 'definition.content.body', 'bidi_control'],
    ['a lone surrogate', { body: 'a\ud800b' }, 'definition.content.body', 'malformed_text'],
    ['a template variable', { body: 'Hello {{name}}' }, 'definition.content.body', 'template'],
    [
      'an e-mail address',
      { title: 'Write to alice@example.com' },
      'definition.content.title',
      'personal_data',
    ],
    ['a card number', { body: 'Card 4111 1111 1111 1111' }, 'definition.content.body', 'personal_data'],
    ['a relative link', { link: '/sale' }, 'definition.content.link', 'link'],
    ['a script link', { link: `${SCRIPT_SCHEME}alert(1)` }, 'definition.content.link', 'link'],
    ['an http link', { link: 'http://shop.example.com/' }, 'definition.content.link', 'link'],
    ['an unlisted scheme', { link: 'otherapp://sale' }, 'definition.content.link', 'link'],
    [
      'a link over 512 units',
      { link: `https://shop.example.com/${'a'.repeat(500)}` },
      'definition.content.link',
      'link',
    ],
  ])('refuses %s', (_name, overrides, path, code) => {
    expect(pushContentProblems(content(overrides), POLICY)).toContainEqual(
      expect.objectContaining({ path, code }),
    )
  })

  it('allows an http link only when the policy does', () => {
    expect(
      pushContentProblems(content({ link: 'http://shop.example.com/' }), { ...POLICY, allowHttpLinks: true }),
    ).toEqual([])
  })
})

describe('normalizedPushContent', () => {
  it('trims the text and stores the serialized link', () => {
    expect(
      normalizedPushContent(
        content({ title: ' Sale ', body: ' Now\n', link: 'HTTPS://Shop.Example.com/a b' }),
        POLICY,
      ),
    ).toEqual({
      title: 'Sale',
      body: 'Now',
      link: 'https://shop.example.com/a%20b',
    })
    expect(normalizedPushContent(content(), POLICY)).toEqual(content())
  })

  it('throws for a link the policy refuses', () => {
    expect(() => normalizedPushContent(content({ link: '/sale' }), POLICY)).toThrow(TypeError)
  })
})

describe('sendAtProblem', () => {
  it('accepts null and whole minutes from 1 minute to 30 days ahead', () => {
    expect(sendAtProblem(null, NOW)).toBeNull()
    expect(sendAtProblem('2026-03-10T03:01:00.000Z', NOW)).toBeNull()
    expect(sendAtProblem('2026-04-09T03:00:00.000Z', NOW)).toBeNull()
  })

  it('refuses seconds, the past, less than a minute ahead and more than 30 days ahead', () => {
    expect(sendAtProblem('2026-03-10T04:00:30.000Z', NOW)).toBe('must be a whole minute')
    expect(sendAtProblem('2026-03-10T04:00:00.001Z', NOW)).toBe('must be a whole minute')
    expect(sendAtProblem('2026-03-10T03:00:00.000Z', NOW)).toBe('must be at least one minute from now')
    expect(sendAtProblem('2026-03-01T00:00:00.000Z', NOW)).toBe('must be at least one minute from now')
    expect(sendAtProblem('2026-04-09T03:01:00.000Z', NOW)).toBe('must be at most 30 days from now')
    expect(sendAtProblem('not a time', NOW)).toBe('must be a whole minute')
  })
})

describe('pushDefinitionHash', () => {
  it('covers the definition and the rules of the referenced segments', async () => {
    const segmented = definition({ segments: { include: [SEGMENT_A], includeMode: 'any', exclude: [] } })
    const first = await pushDefinitionHash(segmented, RULES)
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(await pushDefinitionHash(segmented, RULES)).toBe(first)
    expect(await pushDefinitionHash(segmented, safeMap({ [SEGMENT_A]: newRule }))).not.toBe(first)
    expect(await pushDefinitionHash(segmented, safeMap({}))).not.toBe(first)
    expect(await pushDefinitionHash(definition(), RULES)).toBe(
      await pushDefinitionHash(definition(), safeMap({})),
    )
  })

  it('throws for a definition that is not valid', async () => {
    await expect(pushDefinitionHash(definition({ platforms: [] }), RULES)).rejects.toThrow(TypeError)
    await expect(
      pushDefinitionHash({ ...definition(), extra: 1 } as unknown as PushDefinition, RULES),
    ).rejects.toThrow(TypeError)
  })
})

describe('pushAudienceMatches', () => {
  const gold = makeProfile({ properties: { tier: 'gold' }, sessionCount: 5 })
  const fresh = makeProfile({ properties: { tier: 'basic' }, sessionCount: 1 })
  const identified = makeProfile({ kind: 'identified', properties: { tier: 'gold' }, sessionCount: 5 })
  const ctx = { now: NOW, timezone: TOKYO }
  const segments = (include: string[], includeMode: 'any' | 'all', exclude: string[] = []) =>
    definition({ segments: { include, includeMode, exclude } })

  it('needs the platform of the device', () => {
    expect(pushAudienceMatches(definition({ platforms: ['ios'] }), RULES, gold, 'android', ctx)).toBe(false)
    expect(pushAudienceMatches(definition({ platforms: ['ios'] }), RULES, gold, 'ios', ctx)).toBe(true)
  })

  it('takes a device without a profile only when nobody is excluded or required', () => {
    expect(pushAudienceMatches(definition(), RULES, null, 'ios', ctx)).toBe(true)
    expect(needsProfile(definition())).toBe(false)
    for (const constrained of [
      definition({ audience: 'anonymous' }),
      segments([SEGMENT_A], 'any'),
      segments([], 'any', [SEGMENT_B]),
    ]) {
      expect(needsProfile(constrained)).toBe(true)
      expect(pushAudienceMatches(constrained, RULES, null, 'ios', ctx)).toBe(false)
    }
  })

  it('checks the kind of profile', () => {
    expect(pushAudienceMatches(definition({ audience: 'identified' }), RULES, gold, 'ios', ctx)).toBe(false)
    expect(pushAudienceMatches(definition({ audience: 'identified' }), RULES, identified, 'ios', ctx)).toBe(
      true,
    )
    expect(pushAudienceMatches(definition({ audience: 'anonymous' }), RULES, identified, 'ios', ctx)).toBe(
      false,
    )
  })

  it('applies the segment clause with any, all and exclude', () => {
    expect(pushAudienceMatches(segments([SEGMENT_A, SEGMENT_B], 'any'), RULES, gold, 'ios', ctx)).toBe(true)
    expect(pushAudienceMatches(segments([SEGMENT_A, SEGMENT_B], 'all'), RULES, gold, 'ios', ctx)).toBe(false)
    expect(pushAudienceMatches(segments([SEGMENT_A], 'any'), RULES, fresh, 'ios', ctx)).toBe(false)
    expect(pushAudienceMatches(segments([], 'any', [SEGMENT_A]), RULES, gold, 'ios', ctx)).toBe(false)
    expect(pushAudienceMatches(segments([], 'any', [SEGMENT_A]), RULES, fresh, 'ios', ctx)).toBe(true)
  })

  it('fails closed for an excluded segment without rules and keeps any-mode for a missing included one', () => {
    const partial = safeMap<RuleGroup | null>({ [SEGMENT_A]: goldRule })
    expect(pushAudienceMatches(segments([], 'any', [SEGMENT_B]), partial, fresh, 'ios', ctx)).toBe(false)
    expect(pushAudienceMatches(segments([SEGMENT_A, SEGMENT_B], 'any'), partial, gold, 'ios', ctx)).toBe(true)
    expect(pushAudienceMatches(segments([SEGMENT_A, SEGMENT_B], 'all'), partial, gold, 'ios', ctx)).toBe(
      false,
    )
  })
})

describe('frequencyCapped', () => {
  const frequency = { maxMessages: 2, windowHours: 24 }

  it('caps from maxMessages on and fails closed for a count that is not a whole number', () => {
    expect(frequencyCapped(0, frequency)).toBe(false)
    expect(frequencyCapped(1, frequency)).toBe(false)
    expect(frequencyCapped(2, frequency)).toBe(true)
    for (const count of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(frequencyCapped(count, frequency)).toBe(true)
  })
})

describe('pushTransition: permissions, versions and the context', () => {
  const save: PushAction = { type: 'save', version: 2, name: 'Renamed', definition: definition() }

  it('refuses an action without its permission', () => {
    const reader = context({ actor: { id: BOB, permissions: ['campaign:read'] } })
    for (const action of [
      save,
      { type: 'submit', version: 2 },
      { type: 'publish', version: 2 },
      { type: 'archive', version: 2 },
      { type: 'duplicate', id: COPY_ID },
    ] as PushAction[]) {
      expect(failedWith(pushTransition(pushCampaign(), action, reader))).toBe('forbidden')
    }
    expect(failedWith(pushTransition(inReview(), { type: 'approve', version: 2 }, reader))).toBe('forbidden')
  })

  it('lets the submitter withdraw without campaign:approve and nobody else', () => {
    const submitter = context({ actor: { id: ALICE, permissions: ['campaign:read'] } })
    const other = context({ actor: { id: CAROL, permissions: ['campaign:read'] } })
    expect(
      succeeded(pushTransition(inReview(), { type: 'withdraw', version: 2 }, submitter)).pushCampaign.status,
    ).toBe('draft')
    expect(failedWith(pushTransition(inReview(), { type: 'withdraw', version: 2 }, other))).toBe('forbidden')
  })

  it('refuses a stale version', () => {
    expect(failedWith(pushTransition(pushCampaign(), { ...save, version: 1 }, context()))).toBe(
      'version_conflict',
    )
  })

  it('throws for a context that is not valid', () => {
    expect(() => pushTransition(pushCampaign(), save, context({ definitionHash: 'x' }))).toThrow(TypeError)
    expect(() => pushTransition(pushCampaign(), save, context({ now: -1 }))).toThrow(TypeError)
    expect(() =>
      pushTransition(pushCampaign(), save, context({ actor: { id: '', permissions: [] } })),
    ).toThrow(TypeError)
    expect(() => pushTransition(pushCampaign(), save, context({ approval: 'maybe' as 'off' }))).toThrow(
      TypeError,
    )
  })
})

describe('pushTransition: save', () => {
  it('saves a draft, adds the editor and reports the content problems', () => {
    const changed = definition({ content: content({ title: 'New' }) })
    const result = succeeded(
      pushTransition(
        pushCampaign(),
        { type: 'save', version: 2, name: 'Spring', definition: changed },
        context({ definitionHash: HASH_TWO }),
      ),
    )
    expect(result.pushCampaign).toMatchObject({
      name: 'Spring',
      definition: changed,
      editors: [ALICE, BOB],
      definitionHash: HASH_TWO,
      updatedBy: BOB,
    })
    expect(result.audit.action).toBe('push.update')
    const problems = [{ path: 'definition.content.title', message: 'is required' }]
    expect(
      failedWith(
        pushTransition(
          pushCampaign(),
          { type: 'save', version: 2, name: 'Spring', definition: changed },
          context({ problems }),
        ),
      ),
    ).toBe('validation_failed')
    const seconds = definition({ sendAt: '2026-03-11T00:00:30.000Z' })
    expect(
      failedWith(
        pushTransition(
          pushCampaign(),
          { type: 'save', version: 2, name: 'Spring', definition: seconds },
          context(),
        ),
      ),
    ).toBe('validation_failed')
  })

  it('changes only the name and the description outside draft', () => {
    const sending = pushCampaign({ status: 'sending', description: 'Old' })
    const renamed = succeeded(
      pushTransition(
        sending,
        { type: 'save', version: 2, name: 'Renamed', definition: definition() },
        context({ definitionHash: HASH_TWO }),
      ),
    )
    expect(renamed.pushCampaign).toMatchObject({
      status: 'sending',
      name: 'Renamed',
      definitionHash: HASH_ONE,
    })
    expect(renamed.pushCampaign.description).toBeUndefined()
    const changed = definition({ platforms: ['ios'] })
    expect(
      failedWith(
        pushTransition(
          sending,
          { type: 'save', version: 2, name: 'Renamed', definition: changed },
          context(),
        ),
      ),
    ).toBe('invalid_state')
    expect(
      failedWith(
        pushTransition(
          pushCampaign({ status: 'archived' }),
          { type: 'save', version: 2, name: 'x', definition: definition() },
          context(),
        ),
      ),
    ).toBe('invalid_state')
  })
})

describe('pushTransition: submit, approve and reject', () => {
  it('submits a draft for review', () => {
    const result = succeeded(pushTransition(pushCampaign(), { type: 'submit', version: 2 }, context()))
    expect(result.pushCampaign.status).toBe('in_review')
    expect(result.pushCampaign.review).toEqual({
      submittedBy: BOB,
      submittedAt: '2026-03-10T03:00:00.000Z',
      definitionHash: HASH_ONE,
    })
  })

  it('refuses submit while approval is off, outside draft, unconfigured or with problems', () => {
    expect(
      failedWith(
        pushTransition(pushCampaign(), { type: 'submit', version: 2 }, context({ approval: 'off' })),
      ),
    ).toBe('invalid_state')
    expect(failedWith(pushTransition(inReview(), { type: 'submit', version: 2 }, context()))).toBe(
      'invalid_state',
    )
    expect(
      failedWith(
        pushTransition(pushCampaign(), { type: 'submit', version: 2 }, context({ configured: false })),
      ),
    ).toBe('validation_failed')
    expect(
      failedWith(
        pushTransition(
          pushCampaign(),
          { type: 'submit', version: 2 },
          context({ problems: [{ path: 'definition.content.body', message: 'is required' }] }),
        ),
      ),
    ).toBe('validation_failed')
    const missing = pushCampaign({
      definition: definition({
        segments: { include: ['seg_01jd00000000000000000000zz'], includeMode: 'any', exclude: [] },
      }),
    })
    const result = pushTransition(missing, { type: 'submit', version: 2 }, context())
    expect(result.ok ? null : result.details?.[0]?.path).toBe('definition.segments')
    const late = pushCampaign({ definition: definition({ sendAt: '2026-03-10T03:00:00.000Z' }) })
    const tooSoon = pushTransition(late, { type: 'submit', version: 2 }, context())
    expect(tooSoon.ok ? null : tooSoon.details?.[0]?.path).toBe('definition.sendAt')
  })

  it('approves into scheduled with the frozen definition, segments and due time', () => {
    const segmented = definition({ segments: { include: [SEGMENT_A], includeMode: 'any', exclude: [] } })
    const campaign = inReview({
      definition: segmented,
      lastRejection: { by: CAROL, at: '2026-03-08T00:00:00.000Z', note: 'No' },
    })
    const result = succeeded(pushTransition(campaign, { type: 'approve', version: 2 }, context()))
    expect(result.effects).toEqual(['write_due'])
    expect(result.audit.action).toBe('push.approve')
    expect(result.audit.credentialsRelated).toEqual({ approver: BOB, counterparts: [ALICE] })
    const next = result.pushCampaign
    expect(next.status).toBe('scheduled')
    expect(next.editors).toEqual([])
    expect(next.review).toBeUndefined()
    expect(next.lastRejection).toBeUndefined()
    expect(next.send).toEqual({ dueAt: '2026-03-10T03:00:00.000Z' })
    expect(next.approved).toEqual({
      definition: segmented,
      segments: { [SEGMENT_A]: goldRule },
      definitionHash: HASH_ONE,
      publishedAt: '2026-03-10T03:00:00.000Z',
      publishedBy: ALICE,
      approvedBy: BOB,
    })
    expect(Object.getPrototypeOf(next.approved?.segments)).toBeNull()
  })

  it('uses sendAt as the due time', () => {
    const timed = inReview({ definition: definition({ sendAt: '2026-03-11T00:00:00.000Z' }) })
    expect(
      succeeded(pushTransition(timed, { type: 'approve', version: 2 }, context())).pushCampaign.send,
    ).toEqual({ dueAt: '2026-03-11T00:00:00.000Z' })
  })

  it('applies the two-person rule, the single-approver rule and review_outdated', () => {
    const self = context({ actor: { id: ALICE, permissions: PERMISSIONS } })
    expect(failedWith(pushTransition(inReview(), { type: 'approve', version: 2 }, self))).toBe(
      'self_approval',
    )
    const editor = context({ actor: { id: CAROL, permissions: PERMISSIONS } })
    expect(
      failedWith(pushTransition(inReview({ editors: [CAROL] }), { type: 'approve', version: 2 }, editor)),
    ).toBe('self_approval')
    const solo = context({ actor: { id: ALICE, permissions: PERMISSIONS }, activeApprovers: 1 })
    expect(failedWith(pushTransition(inReview(), { type: 'approve', version: 2 }, solo))).toBe(
      'reauth_required',
    )
    const soloResult = succeeded(
      pushTransition(inReview(), { type: 'approve', version: 2 }, { ...solo, recentlyAuthenticated: true }),
    )
    expect(soloResult.pushCampaign.approved?.solo).toBe(true)
    expect(soloResult.audit.details.solo).toBe(true)
    expect(
      failedWith(
        pushTransition(inReview(), { type: 'approve', version: 2 }, context({ definitionHash: HASH_TWO })),
      ),
    ).toBe('review_outdated')
    expect(failedWith(pushTransition(pushCampaign(), { type: 'approve', version: 2 }, context()))).toBe(
      'invalid_state',
    )
  })

  it('rejects with a note only', () => {
    const result = succeeded(
      pushTransition(inReview(), { type: 'reject', version: 2, note: ' Too pushy ' }, context()),
    )
    expect(result.pushCampaign).toMatchObject({
      status: 'draft',
      lastRejection: { by: BOB, note: 'Too pushy' },
    })
    expect(result.pushCampaign.review).toBeUndefined()
    expect(
      failedWith(pushTransition(inReview(), { type: 'reject', version: 2, note: '  ' }, context())),
    ).toBe('validation_failed')
    expect(
      failedWith(pushTransition(pushCampaign(), { type: 'reject', version: 2, note: 'x' }, context())),
    ).toBe('invalid_state')
  })
})

describe('pushTransition: publish, cancel, stop, archive and duplicate', () => {
  it('publishes only while approval is off', () => {
    expect(failedWith(pushTransition(pushCampaign(), { type: 'publish', version: 2 }, context()))).toBe(
      'approval_required',
    )
    const result = succeeded(
      pushTransition(pushCampaign(), { type: 'publish', version: 2 }, context({ approval: 'off' })),
    )
    expect(result.pushCampaign.status).toBe('scheduled')
    expect(result.pushCampaign.approved?.publishedBy).toBe(BOB)
    expect(result.pushCampaign.approved?.approvedBy).toBeUndefined()
    expect(result.audit.action).toBe('push.publish')
    expect(
      failedWith(
        pushTransition(
          pushCampaign({ status: 'sent' }),
          { type: 'publish', version: 2 },
          context({ approval: 'off' }),
        ),
      ),
    ).toBe('invalid_state')
    expect(
      failedWith(
        pushTransition(
          pushCampaign(),
          { type: 'publish', version: 2 },
          context({ approval: 'off', configured: false }),
        ),
      ),
    ).toBe('validation_failed')
  })

  it('cancels a scheduled send back to draft and removes the due entry', () => {
    const scheduled = pushCampaign({ status: 'scheduled', send: { dueAt: '2026-03-11T00:00:00.000Z' } })
    const result = succeeded(pushTransition(scheduled, { type: 'cancel', version: 2 }, context()))
    expect(result.effects).toEqual(['remove_due'])
    expect(result.pushCampaign.status).toBe('draft')
    expect(result.pushCampaign.send).toBeUndefined()
    expect(
      failedWith(
        pushTransition(pushCampaign({ status: 'sending' }), { type: 'cancel', version: 2 }, context()),
      ),
    ).toBe('invalid_state')
  })

  it('stops only a send in progress', () => {
    expect(
      succeeded(pushTransition(pushCampaign({ status: 'sending' }), { type: 'stop', version: 2 }, context()))
        .pushCampaign.status,
    ).toBe('stopped')
    expect(
      failedWith(
        pushTransition(pushCampaign({ status: 'scheduled' }), { type: 'stop', version: 2 }, context()),
      ),
    ).toBe('invalid_state')
  })

  it.each(['draft', 'sent', 'stopped', 'failed'] as const)('archives a %s push campaign', (status) => {
    const result = succeeded(
      pushTransition(pushCampaign({ status }), { type: 'archive', version: 2 }, context()),
    )
    expect(result.pushCampaign.status).toBe('archived')
    expect(result.effects).toEqual(['move_to_archive'])
  })

  it.each(['in_review', 'scheduled', 'sending', 'archived'] as const)(
    'does not archive a %s push campaign',
    (status) => {
      expect(
        failedWith(pushTransition(pushCampaign({ status }), { type: 'archive', version: 2 }, context())),
      ).toBe('invalid_state')
    },
  )

  it('duplicates into a new draft named as a copy', () => {
    const source = pushCampaign({ status: 'sent', name: 'n'.repeat(120), description: 'About spring' })
    const result = succeeded(
      pushTransition(source, { type: 'duplicate', id: COPY_ID }, context({ definitionHash: HASH_TWO })),
    )
    expect(result.effects).toEqual(['create'])
    expect(result.pushCampaign).toMatchObject({
      id: COPY_ID,
      status: 'draft',
      version: 1,
      editors: [BOB],
      createdBy: BOB,
      description: 'About spring',
      definitionHash: HASH_TWO,
    })
    expect(result.pushCampaign.name).toBe(`${'n'.repeat(113)} (copy)`)
    expect(result.pushCampaign.approved).toBeUndefined()
    expect(() => pushTransition(source, { type: 'duplicate', id: PUSH_ID }, context())).toThrow(TypeError)
    expect(() =>
      pushTransition(source, { type: 'duplicate', id: 'cmp_01jd0000000000000000000001' }, context()),
    ).toThrow(TypeError)
  })
})
