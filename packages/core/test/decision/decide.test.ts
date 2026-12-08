import { describe, expect, it } from 'vitest'
import {
  type DecideInput,
  type DecideResult,
  type LiveCampaign,
  type Profile,
  type RuleGroup,
  assignArm,
  decide,
} from '../../src/index.js'
import { deepFreeze } from '../support/apply.js'
import {
  DAY,
  HOUR,
  MINUTE,
  NOW,
  OTHER_SESSION_ID,
  SESSION_ID,
  TIMEZONE,
  USER_PROFILE_ID,
  campaignId,
  iso,
  liveCampaign,
  makeCounter,
  makeProfile,
  makeState,
  makeVariant,
  safeMap,
  segmentId,
  variantId,
} from '../support/builders.js'
import { testKeys } from '../support/keys.js'
import { seededRandom } from '../support/random.js'

const CAMPAIGN = campaignId(1)
const page = { kind: 'page', page: { url: 'https://shop.example.com/products/shoes' } } as const
const baseTargeting = liveCampaign().definition.targeting

async function run(
  live: readonly LiveCampaign[],
  overrides: Partial<DecideInput> = {},
): Promise<DecideResult> {
  const keys = await testKeys()
  const input: DecideInput = {
    profile: makeProfile(),
    live,
    platform: 'web',
    deviceType: 'desktop',
    location: page,
    sessionId: SESSION_ID,
    now: NOW,
    timezone: TIMEZONE,
    assignKey: keys.derived.assign,
    ...overrides,
  }
  deepFreeze(input.profile)
  deepFreeze(input.live)
  return decide(input)
}

function single(result: DecideResult): DecideResult['skipped'][number] {
  expect(result.selected).toEqual([])
  expect(result.skipped).toHaveLength(1)
  return result.skipped[0] as DecideResult['skipped'][number]
}

function oneArm(overrides: Parameters<typeof liveCampaign>[0] = {}): LiveCampaign {
  return liveCampaign({
    ...overrides,
    definition: { variants: [makeVariant(1, { allocation: 10_000 })], ...overrides.definition },
  })
}

describe('decide: one campaign', () => {
  it('selects the assigned arm of a published campaign with its variant', async () => {
    const campaign = oneArm()
    const result = await run([campaign])
    expect(result).toEqual({
      selected: [
        { campaignId: CAMPAIGN, revision: 1, arm: variantId(1), variant: campaign.definition.variants[0] },
      ],
      skipped: [],
    })
  })

  it.each(['paused', 'in_review'] as const)('never delivers a %s campaign', async (status) => {
    expect(single(await run([oneArm({ status })]))).toEqual({ campaignId: CAMPAIGN, reason: 'not_published' })
  })

  it('skips a campaign outside its schedule', async () => {
    const before = oneArm({ definition: { schedule: { startAt: iso(NOW + 1) } } })
    expect(single(await run([before]))).toEqual({ campaignId: CAMPAIGN, reason: 'schedule' })
    const after = oneArm({ definition: { schedule: { endAt: iso(NOW) } } })
    expect(single(await run([after]))).toEqual({ campaignId: CAMPAIGN, reason: 'schedule' })
    const inside = oneArm({ definition: { schedule: { startAt: iso(NOW), endAt: iso(NOW + 1) } } })
    expect((await run([inside])).selected).toHaveLength(1)
    const weekly = { timezone: TIMEZONE, windows: [{ days: [2], start: '12:00', end: '12:01' }] }
    expect((await run([oneArm({ definition: { schedule: { weekly } } })])).selected).toHaveLength(1)
    const closed = { timezone: TIMEZONE, windows: [{ days: [2], start: '12:01', end: '13:00' }] }
    expect(single(await run([oneArm({ definition: { schedule: { weekly: closed } } })])).reason).toBe(
      'schedule',
    )
  })

  it('names the targeting clause that did not match', async () => {
    const targeted = (targeting: Partial<typeof baseTargeting>): LiveCampaign =>
      oneArm({ definition: { targeting: { ...baseTargeting, ...targeting } } })
    expect(single(await run([targeted({ platforms: ['ios'] })])).reason).toBe('platform')
    expect(single(await run([targeted({ audience: 'identified' })])).reason).toBe('audience')
    expect(single(await run([targeted({ deviceTypes: ['mobile'] })])).reason).toBe('device_type')
    expect(
      single(await run([targeted({ deviceTypes: ['desktop'] })], { deviceType: undefined })).reason,
    ).toBe('device_type')
    const never: RuleGroup = { kind: 'group', op: 'or', children: [] }
    expect(single(await run([targeted({ rule: never })])).reason).toBe('rule')
    const cart = { field: 'path', operator: 'starts_with', value: '/cart' } as const
    expect(single(await run([targeted({ pages: { include: [cart], exclude: [] } })])).reason).toBe('location')
    const products = { field: 'url', operator: 'glob', value: 'https://shop.example.com/products/*' } as const
    expect((await run([targeted({ pages: { include: [products], exclude: [] } })])).selected).toHaveLength(1)
    expect(single(await run([targeted({ pages: { include: [], exclude: [products] } })])).reason).toBe(
      'location',
    )
  })

  it('evaluates segments with the frozen rules of the live snapshot', async () => {
    const buyers: RuleGroup = {
      kind: 'group',
      op: 'and',
      children: [
        {
          kind: 'event_count',
          event: { type: 'custom', name: 'order_completed' },
          operator: 'gte',
          value: 2,
          withinDays: 7,
        },
      ],
    }
    const campaign = oneArm({
      definition: {
        targeting: {
          ...baseTargeting,
          segments: { include: [segmentId(1)], includeMode: 'all', exclude: [] },
        },
      },
      segments: safeMap({ [segmentId(1)]: buyers }),
    })
    const skippedResult = single(await run([campaign]))
    expect(skippedResult.reason).toBe('segment')
    expect(typeof skippedResult.detail).toBe('string')
    const buyer = makeProfile({
      counters: { 'custom:order_completed': makeCounter({ '20261130': 1, '20261201': 1 }) },
    })
    expect((await run([campaign], { profile: buyer })).selected).toHaveLength(1)
    const lapsed = makeProfile({ counters: { 'custom:order_completed': makeCounter({ '20261101': 5 }) } })
    expect(single(await run([campaign], { profile: lapsed })).reason).toBe('segment')
    const missing = { ...campaign, segments: safeMap({ [segmentId(1)]: null }) }
    expect(single(await run([missing], { profile: buyer })).reason).toBe('segment')
    const excluded = oneArm({
      definition: {
        targeting: {
          ...baseTargeting,
          segments: { include: [], includeMode: 'any', exclude: [segmentId(1)] },
        },
      },
      segments: safeMap({ [segmentId(1)]: buyers }),
    })
    expect(single(await run([excluded], { profile: buyer })).reason).toBe('segment')
    expect((await run([excluded])).selected).toHaveLength(1)
    expect(single(await run([{ ...excluded, segments: safeMap() }])).reason).toBe('segment')
  })

  it('uses the screen of an app request', async () => {
    const checkout = { field: 'screen', operator: 'equals', value: 'Checkout' } as const
    const campaign = oneArm({
      definition: {
        targeting: { ...baseTargeting, platforms: ['ios'], screens: { include: [checkout], exclude: [] } },
      },
    })
    const screen = (name: string) => ({ kind: 'screen', screen: { name } }) as const
    expect((await run([campaign], { platform: 'ios', location: screen('Checkout') })).selected).toHaveLength(
      1,
    )
    expect(single(await run([campaign], { platform: 'ios', location: screen('Home') })).reason).toBe(
      'location',
    )
    expect(single(await run([campaign], { platform: 'ios', location: page })).reason).toBe('location')
  })

  it('skips on a missing variable before an arm is chosen, for every arm alike', async () => {
    const campaign = liveCampaign({
      requiredVariables: ['plan', 'first_name'],
      definition: { variants: [makeVariant(1, { allocation: 0 })] },
    })
    expect(single(await run([campaign]))).toEqual({
      campaignId: CAMPAIGN,
      reason: 'missing_variable',
      detail: 'first_name',
    })
    const partly = makeProfile({ properties: { first_name: 'Jane' } })
    expect(single(await run([campaign], { profile: partly })).detail).toBe('plan')
    const hashed = makeProfile({
      properties: { first_name: { hashed: `k1.${'a'.repeat(43)}` }, plan: 'pro' },
    })
    expect(single(await run([campaign], { profile: hashed })).detail).toBe('first_name')
    const complete = makeProfile({ properties: { first_name: 'Jane', plan: 0 } })
    expect((await run([campaign], { profile: complete })).selected).toEqual([
      { campaignId: CAMPAIGN, revision: 1, arm: 'holdout', variant: null },
    ])
    const hostile = { ...campaign, requiredVariables: ['constructor'] }
    expect(single(await run([hostile], { profile: complete })).reason).toBe('missing_variable')
  })
})

describe('decide: the arm', () => {
  const campaign = liveCampaign({ revision: 3 })

  it('assigns a fresh profile with the keyed assignment', async () => {
    const keys = await testKeys()
    const seen = new Set<string>()
    for (let index = 0; index < 60; index += 1) {
      const profile = makeProfile({ id: `v:00000000-0000-4000-8000-${String(index).padStart(12, '0')}` })
      const expected = await assignArm(
        keys.derived.assign,
        CAMPAIGN,
        3,
        profile.id,
        campaign.definition.variants,
      )
      const result = await run([campaign], { profile })
      expect(result.selected[0]?.arm).toBe(expected)
      expect(result.selected[0]?.revision).toBe(3)
      expect(result.selected[0]?.variant?.id ?? 'holdout').toBe(expected)
      seen.add(expected ?? 'none')
    }
    expect([...seen].sort()).toEqual(['holdout', variantId(1), variantId(2)].sort())
  })

  it('returns the recorded arm of the live revision instead of assigning again', async () => {
    const keys = await testKeys()
    const frequency = { stopAfterConversion: false }
    const free = liveCampaign({ revision: 3, definition: { frequency } })
    const assigned = await assignArm(
      keys.derived.assign,
      CAMPAIGN,
      3,
      makeProfile().id,
      free.definition.variants,
    )
    for (const arm of [variantId(1), variantId(2), 'holdout'].filter((candidate) => candidate !== assigned)) {
      const profile = makeProfile({ campaigns: { [CAMPAIGN]: makeState({ revision: 3, arm }) } })
      const result = await run([free], { profile, sessionId: OTHER_SESSION_ID })
      expect(result.selected[0]?.arm).toBe(arm)
      expect(result.selected[0]?.variant?.id ?? 'holdout').toBe(arm)
    }
  })

  it('assigns again when the recorded state belongs to another revision', async () => {
    const keys = await testKeys()
    const free = liveCampaign({ revision: 3, definition: { frequency: { stopAfterConversion: false } } })
    const assigned = await assignArm(
      keys.derived.assign,
      CAMPAIGN,
      3,
      makeProfile().id,
      free.definition.variants,
    )
    const other = [variantId(1), variantId(2), 'holdout'].find(
      (candidate) => candidate !== assigned,
    ) as string
    const profile = makeProfile({ campaigns: { [CAMPAIGN]: makeState({ revision: 2, arm: other }) } })
    expect((await run([free], { profile, sessionId: OTHER_SESSION_ID })).selected[0]?.arm).toBe(assigned)
  })

  it('skips a profile whose bucket belongs to a disabled variant', async () => {
    const disabled = liveCampaign({
      definition: { variants: [makeVariant(1, { allocation: 10_000, enabled: false })] },
    })
    expect(single(await run([disabled]))).toEqual({ campaignId: CAMPAIGN, reason: 'no_arm' })
  })

  it('skips a recorded arm that the live definition cannot deliver', async () => {
    const unknown = makeProfile({ campaigns: { [CAMPAIGN]: makeState({ arm: variantId(9) }) } })
    expect(single(await run([liveCampaign()], { profile: unknown })).reason).toBe('no_arm')
    const off = liveCampaign({
      definition: { variants: [makeVariant(1, { enabled: false }), makeVariant(2)] },
    })
    const recorded = makeProfile({ campaigns: { [CAMPAIGN]: makeState({ arm: variantId(1) }) } })
    expect(single(await run([off], { profile: recorded })).reason).toBe('no_arm')
  })

  it('assigns an identified profile by its own id', async () => {
    const keys = await testKeys()
    const profile = makeProfile({ id: USER_PROFILE_ID })
    const expected = await assignArm(
      keys.derived.assign,
      CAMPAIGN,
      3,
      USER_PROFILE_ID,
      campaign.definition.variants,
    )
    expect((await run([campaign], { profile })).selected[0]?.arm).toBe(expected)
  })
})

describe('decide: frequency', () => {
  function limited(frequency: Partial<LiveCampaign['definition']['frequency']>): LiveCampaign {
    return oneArm({ definition: { frequency: { stopAfterConversion: false, ...frequency } } })
  }

  function withState(state: Parameters<typeof makeState>[0]): Profile {
    return makeProfile({ campaigns: { [CAMPAIGN]: makeState(state) } })
  }

  it.each([
    ['stopAfterConversion', { stopAfterConversion: true }, { converted: true }],
    ['stopAfterClicks', { stopAfterClicks: 2 }, { clicks: 2 }],
    ['stopAfterDismissals', { stopAfterDismissals: 1 }, { dismissals: 1 }],
    ['maxImpressionsTotal', { maxImpressionsTotal: 3 }, { impressions: 3 }],
    ['maxImpressionsPerDay', { maxImpressionsPerDay: 2 }, { dayKey: '20261201', dayImpressions: 2 }],
    [
      'maxImpressionsPerSession',
      { maxImpressionsPerSession: 2 },
      { sessionId: SESSION_ID, sessionImpressions: 2 },
    ],
    ['minIntervalSeconds', { minIntervalSeconds: 3601 }, { lastCadenceAt: iso(NOW - HOUR) }],
  ] as const)('skips when %s is reached and names the limit', async (limit, frequency, state) => {
    const result = await run([limited(frequency)], { profile: withState(state) })
    expect(single(result)).toEqual({ campaignId: CAMPAIGN, reason: 'frequency', detail: limit })
  })

  it('delivers while every limit still has room', async () => {
    const campaign = limited({
      stopAfterConversion: true,
      stopAfterClicks: 2,
      stopAfterDismissals: 2,
      maxImpressionsTotal: 5,
      maxImpressionsPerDay: 2,
      maxImpressionsPerSession: 2,
      minIntervalSeconds: 3600,
    })
    const profile = withState({ clicks: 1, dismissals: 1, impressions: 4, lastCadenceAt: iso(NOW - HOUR) })
    expect((await run([campaign], { profile })).selected).toHaveLength(1)
    expect((await run([campaign])).selected).toHaveLength(1)
  })

  it('counts the session only for the session of the request and the day only for today', async () => {
    const session = limited({ maxImpressionsPerSession: 1 })
    const profile = withState({ sessionId: SESSION_ID, sessionImpressions: 1 })
    expect(single(await run([session], { profile })).detail).toBe('maxImpressionsPerSession')
    expect((await run([session], { profile, sessionId: OTHER_SESSION_ID })).selected).toHaveLength(1)
    expect((await run([session], { profile, sessionId: undefined })).selected).toHaveLength(1)
    const daily = limited({ maxImpressionsPerDay: 1 })
    const yesterday = withState({ dayKey: '20261130', dayImpressions: 5 })
    expect((await run([daily], { profile: yesterday })).selected).toHaveLength(1)
    expect(single(await run([daily], { profile: yesterday, now: NOW - 12 * HOUR - MINUTE })).detail).toBe(
      'maxImpressionsPerDay',
    )
  })

  it('applies the lifetime limits across experiment revisions', async () => {
    const campaign = oneArm({ revision: 2, definition: { frequency: { stopAfterConversion: true } } })
    const profile = withState({ revision: 1, converted: true })
    expect(single(await run([campaign], { profile })).detail).toBe('stopAfterConversion')
  })
})

describe('decide: several campaigns', () => {
  it('orders by priority, then by id, and reports the others in the same order', async () => {
    const live = [
      oneArm({ campaignId: campaignId(5), definition: { priority: 100 } }),
      oneArm({ campaignId: campaignId(4), definition: { priority: 900 } }),
      oneArm({ campaignId: campaignId(3), status: 'paused', definition: { priority: 1000 } }),
      oneArm({ campaignId: campaignId(2), definition: { priority: 500 } }),
      oneArm({ campaignId: campaignId(1), definition: { priority: 500 } }),
      oneArm({ campaignId: campaignId(6), definition: { priority: 950, schedule: { endAt: iso(NOW) } } }),
    ]
    const result = await run(live)
    expect(result.selected.map((entry) => entry.campaignId)).toEqual([
      campaignId(4),
      campaignId(1),
      campaignId(2),
      campaignId(5),
    ])
    expect(result.skipped).toEqual([
      { campaignId: campaignId(3), reason: 'not_published' },
      { campaignId: campaignId(6), reason: 'schedule' },
    ])
  })

  it('stops at 10 selected campaigns and marks the rest', async () => {
    const live = Array.from({ length: 14 }, (_, index) =>
      oneArm({
        campaignId: campaignId(index + 1),
        status: index === 12 ? 'paused' : 'published',
        definition: {
          priority: 1000 - index,
          targeting: { ...baseTargeting, platforms: index === 1 ? ['ios'] : ['web'] },
        },
      }),
    )
    const result = await run(live)
    expect(result.selected.map((entry) => entry.campaignId)).toEqual(
      [1, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((index) => campaignId(index)),
    )
    expect(result.skipped).toEqual([
      { campaignId: campaignId(2), reason: 'platform' },
      { campaignId: campaignId(12), reason: 'frequency', detail: 'decision_limit' },
      { campaignId: campaignId(13), reason: 'not_published' },
      { campaignId: campaignId(14), reason: 'frequency', detail: 'decision_limit' },
    ])
  })

  it('skips only the campaign whose evaluation fails', async () => {
    let deep: RuleGroup = { kind: 'group', op: 'and', children: [] }
    for (let depth = 0; depth < 6; depth += 1) deep = { kind: 'group', op: 'and', children: [deep] }
    const counted: RuleGroup = {
      kind: 'group',
      op: 'and',
      children: [
        { kind: 'event_count', event: { type: 'page_view' }, operator: 'gte', value: 0, withinDays: 7 },
      ],
    }
    const live = [
      oneArm({ campaignId: campaignId(1), definition: { targeting: { ...baseTargeting, rule: deep } } }),
      oneArm({ campaignId: campaignId(2) }),
      oneArm({ campaignId: campaignId(4), definition: { variants: [makeVariant(1, { allocation: -5 })] } }),
    ]
    const result = await run(live)
    expect(result.selected.map((entry) => entry.campaignId)).toEqual([campaignId(2)])
    expect(result.skipped).toEqual([
      { campaignId: campaignId(1), reason: 'rule', detail: 'evaluation_error' },
      { campaignId: campaignId(4), reason: 'no_arm', detail: 'evaluation_error' },
    ])
    const unknownZone = await run(
      [
        oneArm({ campaignId: campaignId(1), definition: { targeting: { ...baseTargeting, rule: counted } } }),
        oneArm({ campaignId: campaignId(2), definition: { frequency: { stopAfterConversion: false } } }),
        oneArm({ campaignId: campaignId(3) }),
      ],
      {
        timezone: 'Mars/Olympus',
        profile: makeProfile({
          counters: { page_view: makeCounter({ '20261201': 3 }) },
          campaigns: { [campaignId(2)]: makeState({ dayKey: undefined }) },
        }),
      },
    )
    expect(unknownZone.selected.map((entry) => entry.campaignId)).toEqual([campaignId(3)])
    expect(unknownZone.skipped).toEqual([
      { campaignId: campaignId(1), reason: 'rule', detail: 'evaluation_error' },
      { campaignId: campaignId(2), reason: 'frequency', detail: 'evaluation_error' },
    ])
  })

  it('evaluates a campaign that is listed twice once', async () => {
    const result = await run([oneArm(), oneArm({ status: 'paused' })])
    expect(result.selected.length + result.skipped.length).toBe(1)
  })

  it('returns nothing for an empty live set', async () => {
    expect(await run([])).toEqual({ selected: [], skipped: [] })
  })
})

describe('decide: generated live sets', () => {
  it('never selects more than 10, never an unpublished campaign, and keeps the recorded arm', async () => {
    const random = seededRandom(9204)
    const keys = await testKeys()
    const statuses = ['published', 'published', 'published', 'paused', 'in_review'] as const
    for (let round = 0; round < 60; round += 1) {
      const count = random.int(0, 30)
      const live: LiveCampaign[] = []
      const states: Record<string, ReturnType<typeof makeState>> = {}
      for (let index = 1; index <= count; index += 1) {
        const revision = random.int(1, 3)
        const variants = [
          makeVariant(1, { allocation: random.pick([0, 2500, 5000]), enabled: random.chance(0.9) }),
          makeVariant(2, { allocation: random.pick([0, 2500, 5000]) }),
        ]
        live.push(
          liveCampaign({
            campaignId: campaignId(index),
            status: random.pick(statuses),
            revision,
            definition: {
              priority: random.int(0, 5) * 100,
              variants,
              frequency: random.chance(0.3)
                ? { stopAfterConversion: true, maxImpressionsTotal: 2 }
                : { stopAfterConversion: false },
              schedule: random.chance(0.15) ? { endAt: iso(NOW - DAY) } : {},
              targeting: { ...baseTargeting, platforms: random.chance(0.85) ? ['web', 'ios'] : ['android'] },
            },
          }),
        )
        if (random.chance(0.5)) {
          states[campaignId(index)] = makeState({
            revision: random.chance(0.7) ? revision : revision + 1,
            arm: random.pick([variantId(1), variantId(2), 'holdout']),
            impressions: random.int(0, 3),
            converted: random.chance(0.1),
          })
        }
      }
      const profile = makeProfile({ campaigns: states })
      const shuffled = random.shuffle(live)
      const result = await decide({
        profile,
        live: shuffled,
        platform: 'web',
        location: page,
        sessionId: SESSION_ID,
        now: NOW,
        timezone: TIMEZONE,
        assignKey: keys.derived.assign,
      })
      expect(result.selected.length).toBeLessThanOrEqual(10)
      const byId = new Map(live.map((campaign) => [campaign.campaignId, campaign]))
      const answered = [...result.selected, ...result.skipped].map((entry) => entry.campaignId)
      expect([...answered].sort()).toEqual([...byId.keys()].sort())
      let previous: LiveCampaign | undefined
      for (const entry of result.selected) {
        const campaign = byId.get(entry.campaignId) as LiveCampaign
        expect(campaign.status).toBe('published')
        expect(entry.revision).toBe(campaign.live.experimentRevision)
        const state = states[entry.campaignId]
        if (state?.revision === campaign.live.experimentRevision) expect(entry.arm).toBe(state.arm)
        else {
          const assigned = await assignArm(
            keys.derived.assign,
            entry.campaignId,
            entry.revision,
            profile.id,
            campaign.definition.variants,
          )
          expect(entry.arm).toBe(assigned)
        }
        expect(entry.variant?.id ?? 'holdout').toBe(entry.arm)
        if (entry.variant !== null) expect(entry.variant.enabled).toBe(true)
        if (previous !== undefined) {
          const higher = previous.definition.priority > campaign.definition.priority
          const same = previous.definition.priority === campaign.definition.priority
          expect(higher || (same && previous.campaignId < campaign.campaignId)).toBe(true)
        }
        previous = campaign
      }
      for (const entry of result.skipped) {
        const campaign = byId.get(entry.campaignId) as LiveCampaign
        if (campaign.status !== 'published') expect(entry.reason).toBe('not_published')
        else expect(entry.reason).not.toBe('not_published')
      }
    }
  })
})
