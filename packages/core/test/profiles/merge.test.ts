import { describe, expect, it } from 'vitest'
import { type CampaignState, type Profile, mergeProfiles, profileSchema } from '../../src/index.js'
import { apply, deepFreeze } from '../support/apply.js'
import {
  DAY,
  HOUR,
  NOW,
  OTHER_SESSION_ID,
  OTHER_VISITOR_ID,
  SESSION_ID,
  USER_PROFILE_ID,
  VISITOR_ID,
  VISITOR_PROFILE_ID,
  campaignId,
  iso,
  liveCampaign,
  makeCounter,
  makeProfile,
  makeState,
  prepared,
  safeMap,
  variantId,
} from '../support/builders.js'
import { seededRandom } from '../support/random.js'

const ctx = { profileId: USER_PROFILE_ID, visitorId: VISITOR_ID, now: NOW, live: [] }
const CAMPAIGN = campaignId(1)

function identifiedProfile(overrides: Parameters<typeof makeProfile>[0] = {}): Profile {
  return makeProfile({ id: USER_PROFILE_ID, ...overrides })
}

function merge(
  identified: Profile | null,
  anonymous: Profile,
  context: Parameters<typeof mergeProfiles>[2] = ctx,
): Profile {
  if (identified !== null) deepFreeze(identified)
  deepFreeze(anonymous)
  const merged = mergeProfiles(identified, anonymous, context)
  const parsed = profileSchema.safeParse(merged)
  if (!parsed.success) throw new Error(`the merged profile is not storable: ${parsed.error.message}`)
  return merged
}

function mergeStates(identified: Partial<CampaignState>, anonymous: Partial<CampaignState>): CampaignState {
  const merged = merge(
    identifiedProfile({ campaigns: { [CAMPAIGN]: makeState(identified) } }),
    makeProfile({ campaigns: { [CAMPAIGN]: makeState(anonymous) } }),
  )
  return merged.campaigns[CAMPAIGN] as CampaignState
}

describe('mergeProfiles: the rows of the merge table', () => {
  it('lets the identified values win and fills missing keys from the anonymous profile', () => {
    const merged = merge(
      identifiedProfile({ properties: { plan: 'gold', email: { hashed: `k1.${'a'.repeat(43)}` } } }),
      makeProfile({ properties: { plan: 'free', color: 'blue', phone: { hashed: `k1.${'b'.repeat(43)}` } } }),
    )
    expect(merged.properties).toEqual({
      plan: 'gold',
      email: { hashed: `k1.${'a'.repeat(43)}` },
      color: 'blue',
      phone: { hashed: `k1.${'b'.repeat(43)}` },
    })
    expect(Object.getPrototypeOf(merged.properties)).toBeNull()
  })

  it('keeps the server keys and the previous activity of the identified profile', () => {
    const merged = merge(
      identifiedProfile({
        properties: { tier: 1 },
        serverKeys: ['tier'],
        previousSeenAt: iso(NOW - 9 * DAY),
      }),
      makeProfile({
        properties: { score: 5, tier: 2, color: 'red' },
        serverKeys: ['score', 'tier', 'gone'],
        previousSeenAt: iso(NOW - 3 * DAY),
      }),
    )
    expect(merged.properties).toEqual({ tier: 1, score: 5, color: 'red' })
    expect(merged.serverKeys).toEqual(['tier', 'score'])
    expect(merged.previousSeenAt).toBe(iso(NOW - 9 * DAY))
    const withoutPrevious = merge(identifiedProfile(), makeProfile({ previousSeenAt: iso(NOW - 3 * DAY) }))
    expect(withoutPrevious).not.toHaveProperty('previousSeenAt')
  })

  it('takes the earliest first and the latest last activity', () => {
    const merged = merge(
      identifiedProfile({ firstSeenAt: iso(NOW - 20 * DAY), lastSeenAt: iso(NOW - 5 * DAY) }),
      makeProfile({ firstSeenAt: iso(NOW - 30 * DAY), lastSeenAt: iso(NOW - HOUR) }),
    )
    expect(merged.firstSeenAt).toBe(iso(NOW - 30 * DAY))
    expect(merged.lastSeenAt).toBe(iso(NOW - HOUR))
    const reversed = merge(
      identifiedProfile({ firstSeenAt: iso(NOW - 30 * DAY), lastSeenAt: iso(NOW - HOUR) }),
      makeProfile({ firstSeenAt: iso(NOW - 20 * DAY), lastSeenAt: iso(NOW - 5 * DAY) }),
    )
    expect(reversed.firstSeenAt).toBe(iso(NOW - 30 * DAY))
    expect(reversed.lastSeenAt).toBe(iso(NOW - HOUR))
  })

  it('adds the session counts and unites the platforms', () => {
    const merged = merge(
      identifiedProfile({ sessionCount: 7, platforms: ['ios', 'web'] }),
      makeProfile({ sessionCount: 3, platforms: ['web', 'android'] }),
    )
    expect(merged.sessionCount).toBe(10)
    expect(merged.platforms).toEqual(['ios', 'web', 'android'])
  })

  it('adds counters per key: totals and day buckets summed, lastDay the later one', () => {
    const merged = merge(
      identifiedProfile({
        counters: {
          page_view: makeCounter({ '20261129': 2, '20261130': 1 }, 40),
          'custom:order_completed': makeCounter({ '20261120': 1 }),
        },
      }),
      makeProfile({
        counters: {
          page_view: makeCounter({ '20261130': 4, '20261201': 5 }, 9),
          session_start: makeCounter({ '20261201': 1 }),
        },
      }),
    )
    expect(merged.counters).toEqual({
      page_view: { total: 49, days: { '20261129': 2, '20261130': 5, '20261201': 5 }, lastDay: '20261201' },
      'custom:order_completed': { total: 1, days: { '20261120': 1 }, lastDay: '20261120' },
      session_start: { total: 1, days: { '20261201': 1 }, lastDay: '20261201' },
    })
  })

  it('adds the lifetime fields of a campaign state and takes the cadence of the later side', () => {
    const state = mergeStates(
      {
        impressions: 5,
        clicks: 2,
        dismissals: 1,
        converted: false,
        lastCadenceAt: iso(NOW - 2 * DAY),
        sessionId: SESSION_ID,
        sessionImpressions: 4,
        dayKey: '20261129',
        dayImpressions: 3,
      },
      {
        impressions: 3,
        clicks: 1,
        dismissals: 2,
        converted: true,
        lastCadenceAt: iso(NOW - HOUR),
        sessionId: OTHER_SESSION_ID,
        sessionImpressions: 2,
        dayKey: '20261201',
        dayImpressions: 1,
      },
    )
    expect(state).toMatchObject({
      impressions: 8,
      clicks: 3,
      dismissals: 3,
      converted: true,
      lastCadenceAt: iso(NOW - HOUR),
      sessionId: OTHER_SESSION_ID,
      sessionImpressions: 2,
      dayKey: '20261201',
      dayImpressions: 1,
    })
    const reversed = mergeStates(
      {
        lastCadenceAt: iso(NOW - HOUR),
        sessionId: SESSION_ID,
        sessionImpressions: 4,
        dayKey: '20261201',
        dayImpressions: 3,
      },
      {
        lastCadenceAt: iso(NOW - 2 * DAY),
        sessionId: OTHER_SESSION_ID,
        sessionImpressions: 2,
        dayKey: '20261129',
        dayImpressions: 1,
      },
    )
    expect(reversed).toMatchObject({
      lastCadenceAt: iso(NOW - HOUR),
      sessionId: SESSION_ID,
      sessionImpressions: 4,
      dayKey: '20261201',
      dayImpressions: 3,
    })
  })

  it('takes the cadence of the only side that has one', () => {
    const none = {
      lastCadenceAt: undefined,
      sessionId: undefined,
      sessionImpressions: 0,
      dayKey: undefined,
      dayImpressions: 0,
      impressions: 0,
    }
    const fromAnonymous = mergeStates(none, { sessionImpressions: 2, dayImpressions: 2, impressions: 2 })
    expect(fromAnonymous).toMatchObject({
      sessionId: SESSION_ID,
      sessionImpressions: 2,
      dayKey: '20261201',
      impressions: 2,
    })
    const fromIdentified = mergeStates({ sessionImpressions: 2, dayImpressions: 2, impressions: 2 }, none)
    expect(fromIdentified).toMatchObject({
      sessionId: SESSION_ID,
      sessionImpressions: 2,
      dayKey: '20261201',
      impressions: 2,
    })
    const neither = mergeStates(none, none)
    expect(neither).not.toHaveProperty('lastCadenceAt')
    expect(neither).not.toHaveProperty('sessionId')
    expect(neither).not.toHaveProperty('dayKey')
  })

  it('lets the higher revision win the revision fields', () => {
    const older = {
      revision: 1,
      arm: variantId(1),
      exposedAt: iso(NOW - 9 * DAY),
      lastExposureAt: iso(NOW - 8 * DAY),
      lastExposureSessionId: SESSION_ID,
      lastTokenIat: NOW - 8 * DAY,
      clicked: true,
      convertedAt: iso(NOW - 8 * DAY),
      converted: true,
    }
    const newer = {
      revision: 2,
      arm: 'holdout',
      exposedAt: iso(NOW - 2 * DAY),
      lastExposureAt: iso(NOW - DAY),
      lastExposureSessionId: OTHER_SESSION_ID,
      lastTokenIat: NOW - DAY,
      clicked: false,
    }
    const expected = {
      revision: 2,
      arm: 'holdout',
      exposedAt: iso(NOW - 2 * DAY),
      lastExposureAt: iso(NOW - DAY),
      lastExposureSessionId: OTHER_SESSION_ID,
      lastTokenIat: NOW - DAY,
      clicked: false,
      converted: true,
    }
    for (const state of [mergeStates(older, newer), mergeStates(newer, older)]) {
      expect(state).toMatchObject(expected)
      expect(state).not.toHaveProperty('convertedAt')
    }
  })

  it('combines the revision fields of equal revisions', () => {
    const state = mergeStates(
      {
        arm: variantId(1),
        exposedAt: iso(NOW - 3 * DAY),
        lastExposureAt: iso(NOW - 2 * DAY),
        lastExposureSessionId: SESSION_ID,
        lastTokenIat: 500,
        clicked: false,
        convertedAt: iso(NOW - DAY),
        converted: true,
      },
      {
        arm: variantId(2),
        exposedAt: iso(NOW - 5 * DAY),
        lastExposureAt: iso(NOW - HOUR),
        lastExposureSessionId: OTHER_SESSION_ID,
        lastTokenIat: 900,
        clicked: true,
        convertedAt: iso(NOW - 2 * DAY),
        converted: true,
      },
    )
    expect(state).toMatchObject({
      revision: 1,
      arm: variantId(1),
      exposedAt: iso(NOW - 5 * DAY),
      lastExposureAt: iso(NOW - HOUR),
      lastExposureSessionId: OTHER_SESSION_ID,
      lastTokenIat: 900,
      clicked: true,
      convertedAt: iso(NOW - 2 * DAY),
      converted: true,
    })
    const oneConversion = mergeStates(
      { convertedAt: undefined },
      { convertedAt: iso(NOW - DAY), converted: true },
    )
    expect(oneConversion.convertedAt).toBe(iso(NOW - DAY))
    const identifiedNewer = mergeStates(
      { lastExposureAt: iso(NOW - HOUR), lastTokenIat: 900, exposedAt: iso(NOW - 5 * DAY) },
      {
        lastExposureAt: iso(NOW - DAY),
        lastTokenIat: 500,
        exposedAt: iso(NOW - 3 * DAY),
        lastExposureSessionId: OTHER_SESSION_ID,
      },
    )
    expect(identifiedNewer).toMatchObject({
      lastExposureAt: iso(NOW - HOUR),
      lastExposureSessionId: SESSION_ID,
      lastTokenIat: 900,
      exposedAt: iso(NOW - 5 * DAY),
    })
  })

  it('copies a campaign state that only one side has', () => {
    const merged = merge(
      identifiedProfile({ campaigns: { [campaignId(1)]: makeState({ clicks: 4 }) } }),
      makeProfile({ campaigns: { [campaignId(2)]: makeState({ arm: 'holdout' }) } }),
    )
    expect(merged.campaigns).toEqual({
      [campaignId(1)]: makeState({ clicks: 4 }),
      [campaignId(2)]: makeState({ arm: 'holdout' }),
    })
  })

  it('unites the idempotency rings and keeps the newest entries of both', () => {
    const ring = (prefix: string, count: number): string[] =>
      Array.from({ length: count }, (_, index) => `${prefix}${String(index).padStart(11, '0')}`)
    const small = merge(
      identifiedProfile({ recentEventIds: ['i00000000001', 'shared000001'] }),
      makeProfile({ recentEventIds: ['shared000001', 'a00000000001'] }),
    )
    expect([...small.recentEventIds].sort()).toEqual(['a00000000001', 'i00000000001', 'shared000001'])
    const merged = merge(
      identifiedProfile({ recentEventIds: ring('i', 64) }),
      makeProfile({ recentEventIds: ring('a', 64) }),
    )
    expect(merged.recentEventIds).toHaveLength(64)
    expect(new Set(merged.recentEventIds).size).toBe(64)
    for (const key of [...ring('i', 64).slice(32), ...ring('a', 64).slice(32)]) {
      expect(merged.recentEventIds).toContain(key)
    }
    expect(merged.recentEventIds.at(-1)).toBe('a00000000063')
    const uneven = merge(
      identifiedProfile({ recentEventIds: ring('i', 64) }),
      makeProfile({ recentEventIds: ring('a', 3) }),
    )
    expect(uneven.recentEventIds).toHaveLength(64)
    for (const key of [...ring('a', 3), ...ring('i', 64).slice(3)])
      expect(uneven.recentEventIds).toContain(key)
  })

  it('adds the visitor to the last 8 merged visitors', () => {
    const merged = merge(identifiedProfile({ mergedVisitors: [OTHER_VISITOR_ID] }), makeProfile())
    expect(merged.mergedVisitors).toEqual([OTHER_VISITOR_ID, VISITOR_ID])
    const earlier = Array.from({ length: 8 }, (_, index) => `00000000-0000-4000-8000-00000000000${index}`)
    const full = merge(identifiedProfile({ mergedVisitors: earlier }), makeProfile())
    expect(full.mergedVisitors).toEqual([...earlier.slice(1), VISITOR_ID])
  })
})

describe('mergeProfiles: server ownership', () => {
  it('keeps a copied server-owned property out of client control', () => {
    const merged = merge(
      identifiedProfile({ properties: { color: 'blue' } }),
      makeProfile({ properties: { plan: 'gold' }, serverKeys: ['plan'] }),
    )
    expect(merged.serverKeys).toEqual(['plan'])
    const event = prepared({ type: 'profile_set', profile: safeMap({ plan: 'free' }) })
    const result = apply(merged, [event], { profileId: USER_PROFILE_ID })
    expect(result.profile.properties).toMatchObject({ plan: 'gold' })
    expect(result.warnings).toEqual([{ id: event.id, reason: 'server_owned_property' }])
  })

  it('does not copy a server-owned property whose ownership cannot be recorded', () => {
    const stale = Array.from({ length: 50 }, (_, index) => `stale_${index}`)
    const merged = merge(
      identifiedProfile({ properties: { color: 'blue' }, serverKeys: stale }),
      makeProfile({ properties: { plan: 'gold', size: 'm' }, serverKeys: ['plan'] }),
    )
    expect(merged.properties).toEqual({ color: 'blue', size: 'm' })
    expect(merged.serverKeys).toEqual(stale)
  })
})

describe('mergeProfiles: a new identified profile', () => {
  it('takes everything from the anonymous profile, including its server keys and previous activity', () => {
    const anonymous = makeProfile({
      properties: { plan: 'free', tier: 2 },
      serverKeys: ['tier'],
      previousSeenAt: iso(NOW - 3 * DAY),
      sessionCount: 4,
      platforms: ['android'],
      counters: { page_view: makeCounter({ '20261201': 3 }) },
      campaigns: { [CAMPAIGN]: makeState() },
      recentEventIds: ['a00000000001'],
    })
    const merged = merge(null, anonymous)
    expect(merged).toEqual({
      ...anonymous,
      id: USER_PROFILE_ID,
      kind: 'identified',
      mergedVisitors: [VISITOR_ID],
    })
    expect(merged.counters).not.toBe(anonymous.counters)
  })

  it('does not carry the merged visitors of an anonymous profile', () => {
    const merged = merge(null, makeProfile({ mergedVisitors: [OTHER_VISITOR_ID] }))
    expect(merged.mergedVisitors).toEqual([VISITOR_ID])
  })
})

describe('mergeProfiles: guarantees', () => {
  it('returns the identified profile unchanged for a visitor that was already merged', () => {
    const identified = identifiedProfile({
      sessionCount: 5,
      mergedVisitors: [VISITOR_ID],
      counters: { page_view: makeCounter({ '20261201': 3 }) },
    })
    const anonymous = makeProfile({
      sessionCount: 3,
      counters: { page_view: makeCounter({ '20261201': 9 }) },
    })
    expect(merge(identified, anonymous)).toBe(identified)
    const once = merge(identifiedProfile({ sessionCount: 5 }), anonymous)
    const twice = merge(once, anonymous)
    expect(twice).toBe(once)
    expect(twice.sessionCount).toBe(8)
  })

  it('does not change its inputs', () => {
    const identified = identifiedProfile({ counters: { page_view: makeCounter({ '20261201': 3 }) } })
    const anonymous = makeProfile({ counters: { page_view: makeCounter({ '20261201': 9 }) } })
    const copies = [structuredClone(identified), structuredClone(anonymous)]
    merge(identified, anonymous)
    expect([identified, anonymous]).toEqual(copies)
  })

  it('refuses profiles that do not belong to the merge', () => {
    const anonymous = makeProfile()
    const identified = identifiedProfile()
    const other = makeProfile({ id: `v:${OTHER_VISITOR_ID}` })
    expect(() => mergeProfiles(identified, other, ctx)).toThrow(TypeError)
    expect(() => mergeProfiles(identified, identified, ctx)).toThrow(TypeError)
    expect(() => mergeProfiles(anonymous, anonymous, ctx)).toThrow(TypeError)
    expect(() => mergeProfiles(null, anonymous, { ...ctx, profileId: VISITOR_PROFILE_ID })).toThrow(TypeError)
    expect(() => mergeProfiles(null, anonymous, { ...ctx, profileId: `u:k1.${'Z'.repeat(43)}x` })).toThrow(
      TypeError,
    )
    expect(() => mergeProfiles(identifiedProfile({ id: `u:k1.${'Z'.repeat(43)}` }), anonymous, ctx)).toThrow(
      TypeError,
    )
    expect(() => mergeProfiles(null, anonymous, { ...ctx, visitorId: '' })).toThrow(TypeError)
    expect(() => mergeProfiles(null, anonymous, { ...ctx, now: Number.POSITIVE_INFINITY })).toThrow(TypeError)
    const withoutLive = { profileId: ctx.profileId, visitorId: ctx.visitorId, now: ctx.now }
    expect(() => mergeProfiles(null, anonymous, withoutLive as unknown as typeof ctx)).toThrow(TypeError)
  })
})

describe('mergeProfiles: the bounds of a profile', () => {
  function counters(
    prefix: string,
    count: number,
    day: (index: number) => string,
  ): Record<string, ReturnType<typeof makeCounter>> {
    const result: Record<string, ReturnType<typeof makeCounter>> = {}
    for (let index = 0; index < count; index += 1) {
      result[`custom:${prefix}_${String(index).padStart(2, '0')}`] = makeCounter({ [day(index)]: 1 })
    }
    return result
  }

  it('keeps at most 50 properties, the identified ones first', () => {
    const many = (prefix: string, count: number): Record<string, number> =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [`${prefix}_${index}`, index]))
    const merged = merge(
      identifiedProfile({ properties: many('own', 45) }),
      makeProfile({ properties: many('extra', 20) }),
    )
    const keys = Object.keys(merged.properties)
    expect(keys).toHaveLength(50)
    expect(keys.filter((key) => key.startsWith('own_'))).toHaveLength(45)
    expect(keys.filter((key) => key.startsWith('extra_'))).toEqual([
      'extra_0',
      'extra_1',
      'extra_2',
      'extra_3',
      'extra_4',
    ])
  })

  it('keeps at most 50 counters and evicts the oldest lastDay', () => {
    const merged = merge(
      identifiedProfile({
        counters: counters('old', 30, (index) => `202611${String(index + 1).padStart(2, '0')}`),
      }),
      makeProfile({ counters: counters('new', 30, () => '20261201') }),
    )
    const keys = Object.keys(merged.counters)
    expect(keys).toHaveLength(50)
    expect(keys.filter((key) => key.startsWith('custom:new_'))).toHaveLength(30)
    for (let index = 0; index < 10; index += 1) {
      expect(keys).not.toContain(`custom:old_${String(index).padStart(2, '0')}`)
    }
  })

  it('never evicts a counter the live set references when the live set is given', () => {
    const live = [
      liveCampaign({ definition: { goal: { event: { type: 'custom', name: 'old_00' }, window: '7d' } } }),
      liveCampaign({
        campaignId: campaignId(2),
        status: 'paused',
        definition: { goal: { event: { type: 'custom', name: 'old_03' }, window: '7d' } },
      }),
    ]
    const merged = merge(
      identifiedProfile({
        counters: counters('old', 30, (index) => `202611${String(index + 1).padStart(2, '0')}`),
      }),
      makeProfile({ counters: counters('new', 30, () => '20261201') }),
      { ...ctx, live },
    )
    const keys = Object.keys(merged.counters)
    expect(keys).toHaveLength(50)
    expect(keys).toContain('custom:old_00')
    expect(keys).toContain('custom:old_03')
    for (const index of [1, 2, 4, 5, 6, 7, 8, 9, 10, 11]) {
      expect(keys).not.toContain(`custom:old_${String(index).padStart(2, '0')}`)
    }
    expect(keys).toContain('custom:old_12')
  })

  it('keeps at most 31 day buckets per counter, counted back from the newest day of the merged profile', () => {
    const days = (from: number, count: number): Record<string, number> => {
      const result: Record<string, number> = {}
      for (let offset = 0; offset < count; offset += 1) {
        result[new Date(from - offset * DAY).toISOString().slice(0, 10).replaceAll('-', '')] = 1
      }
      return result
    }
    const merged = merge(
      identifiedProfile({
        counters: {
          page_view: makeCounter(days(Date.parse('2026-10-20T00:00:00Z'), 31)),
          session_start: makeCounter({ '20261001': 2 }),
        },
      }),
      makeProfile({ counters: { page_view: makeCounter(days(Date.parse('2026-12-01T00:00:00Z'), 31)) } }),
    )
    const counter = merged.counters.page_view
    expect(counter?.total).toBe(62)
    expect(Object.keys(counter?.days ?? {}).sort()).toEqual(
      Object.keys(days(Date.parse('2026-12-01T00:00:00Z'), 31)).sort(),
    )
    expect(counter?.lastDay).toBe('20261201')
    expect(merged.counters.session_start).toEqual({ total: 2, days: {}, lastDay: '20261001' })
  })

  it('drops the bucket 31 days before the newest day and keeps the one 30 days before, in every counter', () => {
    const merged = merge(
      identifiedProfile({
        counters: {
          page_view: makeCounter({ '20261031': 1 }),
          session_start: makeCounter({ '20261101': 1 }),
        },
      }),
      makeProfile({ counters: { 'custom:order_completed': makeCounter({ '20261201': 1 }) } }),
    )
    expect(merged.counters.page_view).toEqual({ total: 1, days: {}, lastDay: '20261031' })
    expect(merged.counters.session_start).toEqual({ total: 1, days: { '20261101': 1 }, lastDay: '20261101' })
    expect(merged.counters['custom:order_completed']?.days).toEqual({ '20261201': 1 })
  })

  it('keeps at most 50 campaign states and evicts the oldest lastExposureAt', () => {
    const states = (from: number, count: number, age: number): Record<string, CampaignState> => {
      const result: Record<string, CampaignState> = {}
      for (let index = 0; index < count; index += 1) {
        result[campaignId(from + index)] = makeState({ lastExposureAt: iso(NOW - age * DAY - index * HOUR) })
      }
      return result
    }
    const merged = merge(
      identifiedProfile({ campaigns: states(100, 30, 10) }),
      makeProfile({ campaigns: states(200, 30, 1) }),
    )
    const keys = Object.keys(merged.campaigns)
    expect(keys).toHaveLength(50)
    for (let index = 0; index < 30; index += 1) expect(keys).toContain(campaignId(200 + index))
    for (let index = 20; index < 30; index += 1) expect(keys).not.toContain(campaignId(100 + index))
  })
})

describe('mergeProfiles: generated profiles', () => {
  const random = seededRandom(5301)
  const dayKeys = ['20261125', '20261126', '20261127', '20261128', '20261129', '20261130', '20261201']
  const eventKeys = [
    'page_view',
    'session_start',
    'custom:order_completed',
    'custom:viewed',
    'custom:searched',
  ]

  function randomState(): CampaignState {
    const converted = random.chance(0.4)
    const revision = random.int(1, 3)
    const state = makeState({
      impressions: random.int(0, 9),
      clicks: random.int(0, 4),
      dismissals: random.int(0, 4),
      converted,
      revision,
      arm: random.pick([variantId(1), variantId(2), 'holdout']),
      exposedAt: iso(NOW - random.int(5, 9) * DAY),
      lastExposureAt: iso(NOW - random.int(0, 4) * DAY),
      lastCadenceAt: iso(NOW - random.int(0, 4) * DAY - random.int(0, 23) * HOUR),
      lastTokenIat: NOW - random.int(1, 9) * DAY,
      clicked: random.chance(0.5),
    })
    if (converted && random.chance(0.7)) state.convertedAt = iso(NOW - random.int(0, 3) * DAY)
    return state
  }

  function randomProfile(id: string): Profile {
    const counters: Record<string, ReturnType<typeof makeCounter>> = {}
    for (const key of eventKeys) {
      if (random.chance(0.3)) continue
      const days: Record<string, number> = {}
      for (const day of dayKeys) if (random.chance(0.5)) days[day] = random.int(1, 6)
      if (Object.keys(days).length > 0) counters[key] = makeCounter(days, random.int(40, 60))
    }
    const campaigns: Record<string, CampaignState> = {}
    for (let index = 1; index <= 6; index += 1)
      if (random.chance(0.6)) campaigns[campaignId(index)] = randomState()
    return makeProfile({
      id,
      sessionCount: random.int(0, 20),
      firstSeenAt: iso(NOW - random.int(10, 40) * DAY),
      lastSeenAt: iso(NOW - random.int(0, 9) * DAY),
      counters,
      campaigns,
      recentEventIds: Array.from({ length: random.int(0, 64) }, () => random.hex(12)),
    })
  }

  it('never loses a conversion, an event count or a session', () => {
    for (let round = 0; round < 300; round += 1) {
      const identified = random.chance(0.15) ? null : randomProfile(USER_PROFILE_ID)
      const anonymous = randomProfile(VISITOR_PROFILE_ID)
      const merged = merge(identified, anonymous)
      const sides = [identified, anonymous].filter((side): side is Profile => side !== null)
      for (const id of new Set(sides.flatMap((side) => Object.keys(side.campaigns)))) {
        const states = sides.map((side) => side.campaigns[id]).filter((state) => state !== undefined)
        const result = merged.campaigns[id]
        expect(result?.converted).toBe(states.some((state) => state.converted))
        expect(result?.impressions).toBe(states.reduce((sum, state) => sum + state.impressions, 0))
        expect(result?.clicks).toBe(states.reduce((sum, state) => sum + state.clicks, 0))
        expect(result?.revision).toBe(Math.max(...states.map((state) => state.revision)))
        const current = states.filter((state) => state.revision === result?.revision)
        const conversions = current.map((state) => state.convertedAt).filter((at) => at !== undefined)
        expect(result?.convertedAt).toBe(conversions.length === 0 ? undefined : conversions.sort()[0])
        expect(result?.clicked).toBe(current.some((state) => state.clicked))
      }
      for (const key of eventKeys) {
        const counters = sides.map((side) => side.counters[key]).filter((counter) => counter !== undefined)
        if (counters.length === 0) {
          expect(merged.counters[key]).toBeUndefined()
          continue
        }
        expect(merged.counters[key]?.total).toBe(counters.reduce((sum, counter) => sum + counter.total, 0))
        for (const day of dayKeys) {
          const expected = counters.reduce((sum, counter) => sum + (counter.days[day] ?? 0), 0)
          expect(merged.counters[key]?.days[day] ?? 0).toBe(expected)
        }
      }
      expect(merged.sessionCount).toBe(sides.reduce((sum, side) => sum + side.sessionCount, 0))
      expect(merged.lastSeenAt).toBe(
        sides
          .map((side) => side.lastSeenAt)
          .sort()
          .at(-1),
      )
      expect(merged.firstSeenAt).toBe(sides.map((side) => side.firstSeenAt).sort()[0])
      expect(merged.mergedVisitors).toEqual([VISITOR_ID])
    }
  })

  it('never counts a visitor twice once it is among the merged visitors', () => {
    for (let round = 0; round < 100; round += 1) {
      const anonymous = randomProfile(VISITOR_PROFILE_ID)
      const once = merge(random.chance(0.2) ? null : randomProfile(USER_PROFILE_ID), anonymous)
      const again = merge(once, anonymous)
      expect(again).toBe(once)
      const afterAnother = merge(once, randomProfile(`v:${OTHER_VISITOR_ID}`), {
        ...ctx,
        visitorId: OTHER_VISITOR_ID,
      })
      expect(afterAnother.mergedVisitors).toEqual([VISITOR_ID, OTHER_VISITOR_ID])
      expect(merge(afterAnother, anonymous)).toBe(afterAnother)
    }
  })
})
