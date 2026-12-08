import { describe, expect, it } from 'vitest'
import type {
  ApplyResult,
  CampaignState,
  Goal,
  LiveCampaign,
  PreparedEvent,
  Profile,
} from '../../src/index.js'
import { apply, campaignFields, dailyFields } from '../support/apply.js'
import {
  DAY,
  HOUR,
  MINUTE,
  NOW,
  OTHER_SESSION_ID,
  SESSION_ID,
  campaignEvent,
  campaignId,
  customEvent,
  iso,
  liveCampaign,
  makeProfile,
  makeState,
  prepared,
  serverEvent,
  variantId,
} from '../support/builders.js'

const TODAY = '20261201'
const CAMPAIGN = campaignId(1)
const ARM = variantId(1)
const OTHER_ARM = variantId(2)
const live = [liveCampaign()]

function stateOf(profile: Profile, id: string = CAMPAIGN): CampaignState | undefined {
  return profile.campaigns[id]
}

function expectOnlyRing(result: ApplyResult, profile: Profile, events: readonly PreparedEvent[]): void {
  expect(result.profile).toEqual({
    ...profile,
    recentEventIds: [...profile.recentEventIds, ...events.map((event) => event.ringKey)],
  })
  expect(result.deltas).toEqual([])
  expect(result.warnings).toEqual([])
}

function exposed(overrides: Partial<CampaignState> = {}): Profile {
  return makeProfile({ lastSeenAt: iso(NOW - HOUR), campaigns: { [CAMPAIGN]: makeState(overrides) } })
}

describe('applyEvents: campaign_impression', () => {
  it('starts the state on the first exposure and counts it for the arm', () => {
    const event = campaignEvent('campaign_impression', { issuedAt: NOW - 5000 })
    const result = apply(makeProfile({ lastSeenAt: iso(NOW - HOUR) }), [event], { live })
    expect(stateOf(result.profile)).toEqual({
      impressions: 1,
      clicks: 0,
      dismissals: 0,
      converted: false,
      lastCadenceAt: iso(NOW),
      sessionId: SESSION_ID,
      sessionImpressions: 1,
      dayKey: TODAY,
      dayImpressions: 1,
      revision: 1,
      arm: ARM,
      exposedAt: iso(NOW),
      lastExposureAt: iso(NOW),
      lastExposureSessionId: SESSION_ID,
      lastTokenIat: NOW - 5000,
      clicked: false,
    })
    expect(result.deltas).toEqual([
      { kind: 'daily', day: TODAY, fields: { 'e:campaign_impression': 1 } },
      {
        kind: 'campaign',
        campaignId: CAMPAIGN,
        revision: 1,
        arm: ARM,
        day: TODAY,
        fields: { exposures: 1, impressions: 1, exposedProfiles: 1 },
      },
    ])
    expect(result.stored[0]?.campaign).toEqual({ campaignId: CAMPAIGN, arm: ARM, revision: 1, applied: true })
    expect(result.stored[0]).not.toHaveProperty('preview')
    expect(result.stored[0]).not.toHaveProperty('decision')
    expect(result.profile.counters.campaign_impression?.total).toBe(1)
    expect(result.profile.recentEventIds).toEqual([event.ringKey])
  })

  it('creates the profile of a visitor whose first event is an impression', () => {
    const result = apply(null, [campaignEvent('campaign_impression')], { live })
    expect(stateOf(result.profile)?.impressions).toBe(1)
    expect(dailyFields(result.deltas, TODAY)).toEqual({
      activeProfiles: 1,
      newProfiles: 1,
      'e:campaign_impression': 1,
    })
  })

  it('counts a newer token as another impression of the same revision', () => {
    const profile = exposed()
    const result = apply(profile, [campaignEvent('campaign_impression', { issuedAt: NOW - 1000 })], { live })
    expect(stateOf(result.profile)).toEqual({
      ...makeState(),
      impressions: 2,
      sessionImpressions: 2,
      dayImpressions: 2,
      lastCadenceAt: iso(NOW),
      lastExposureAt: iso(NOW),
      lastTokenIat: NOW - 1000,
    })
    expect(campaignFields(result.deltas, CAMPAIGN)).toEqual({ exposures: 1, impressions: 1 })
  })

  it.each([
    ['the same issue time', 0],
    ['an older issue time', -1],
  ])('does not apply a token with %s again', (_name, offset) => {
    const profile = exposed()
    const issuedAt = makeState().lastTokenIat + offset
    for (const type of ['campaign_impression', 'campaign_exposure'] as const) {
      const event = campaignEvent(type, { issuedAt })
      const result = apply(profile, [event], { live })
      expectOnlyRing(result, profile, [event])
      expect(result.stored).toHaveLength(1)
      expect(result.stored[0]?.campaign).toEqual({
        campaignId: CAMPAIGN,
        arm: ARM,
        revision: 1,
        applied: false,
      })
    }
  })

  it('counts one token for at most one exposure, whatever the event ids', () => {
    const first = campaignEvent('campaign_impression', { issuedAt: NOW - 1000 })
    const replay = campaignEvent('campaign_impression', { issuedAt: NOW - 1000 })
    const result = apply(
      null,
      [first, replay, campaignEvent('campaign_exposure', { issuedAt: NOW - 1000 })],
      { live },
    )
    expect(stateOf(result.profile)?.impressions).toBe(1)
    expect(campaignFields(result.deltas, CAMPAIGN)).toEqual({
      exposures: 1,
      impressions: 1,
      exposedProfiles: 1,
    })
    expect(result.stored.map((event) => event.campaign?.applied)).toEqual([true, false, false])
    expect(result.profile.recentEventIds).toHaveLength(3)
    expect(result.profile.counters.campaign_impression?.total).toBe(1)
    expect(result.profile.counters).not.toHaveProperty('campaign_exposure')
    const again = apply(result.profile, [first, replay], { live })
    expect(again.profile).toBe(result.profile)
    expect(again.stored).toEqual([])
  })

  it('restarts the revision fields and keeps the lifetime fields when the revision is new', () => {
    const profile = exposed({
      impressions: 7,
      clicks: 2,
      dismissals: 1,
      converted: true,
      clicked: true,
      convertedAt: iso(NOW - 2 * HOUR),
      lastTokenIat: NOW + DAY,
    })
    const next = [liveCampaign({ revision: 2 })]
    const event = campaignEvent('campaign_impression', { revision: 2, arm: OTHER_ARM, issuedAt: NOW - 1000 })
    const result = apply(profile, [event], { live: next })
    expect(stateOf(result.profile)).toEqual({
      impressions: 8,
      clicks: 2,
      dismissals: 1,
      converted: true,
      lastCadenceAt: iso(NOW),
      sessionId: SESSION_ID,
      sessionImpressions: 2,
      dayKey: TODAY,
      dayImpressions: 2,
      revision: 2,
      arm: OTHER_ARM,
      exposedAt: iso(NOW),
      lastExposureAt: iso(NOW),
      lastExposureSessionId: SESSION_ID,
      lastTokenIat: NOW - 1000,
      clicked: false,
    })
    expect(result.deltas[1]).toEqual({
      kind: 'campaign',
      campaignId: CAMPAIGN,
      revision: 2,
      arm: OTHER_ARM,
      day: TODAY,
      fields: { exposures: 1, impressions: 1, exposedProfiles: 1 },
    })
  })

  it('never lets a state go back to an earlier revision', () => {
    const profile = exposed({ revision: 3 })
    const stale = [liveCampaign({ revision: 2 })]
    const event = campaignEvent('campaign_impression', { revision: 2, issuedAt: NOW })
    const result = apply(profile, [event], { live: stale })
    expectOnlyRing(result, profile, [event])
    expect(result.stored[0]?.campaign?.applied).toBe(false)
  })

  it('counts a later token that names another arm under the recorded arm', () => {
    const profile = exposed()
    const event = campaignEvent('campaign_impression', { arm: OTHER_ARM, issuedAt: NOW - 1000 })
    const result = apply(profile, [event, campaignEvent('campaign_click', { arm: OTHER_ARM })], { live })
    expect(stateOf(result.profile)?.arm).toBe(ARM)
    expect(campaignFields(result.deltas, CAMPAIGN, ARM)).toEqual({
      exposures: 1,
      impressions: 1,
      clicks: 1,
      clickedProfiles: 1,
    })
    expect(campaignFields(result.deltas, CAMPAIGN, OTHER_ARM)).toEqual({})
    expect(result.stored.map((stored) => stored.campaign?.arm)).toEqual([ARM, ARM])
  })

  it('keeps the exposure timestamps moving forward when an older impression arrives later', () => {
    const profile = exposed({
      lastCadenceAt: iso(NOW - HOUR),
      lastExposureAt: iso(NOW - HOUR),
      dayKey: TODAY,
    })
    const late = campaignEvent(
      'campaign_impression',
      { issuedAt: NOW - 1000 },
      { at: NOW - 2 * DAY, sessionId: OTHER_SESSION_ID },
    )
    const state = stateOf(apply(profile, [late], { live }).profile)
    expect(state).toMatchObject({
      impressions: 2,
      lastCadenceAt: iso(NOW - HOUR),
      lastExposureAt: iso(NOW - HOUR),
      lastExposureSessionId: SESSION_ID,
      sessionId: SESSION_ID,
      sessionImpressions: 1,
      dayKey: TODAY,
      dayImpressions: 1,
      exposedAt: iso(NOW - HOUR),
      lastTokenIat: NOW - 1000,
    })
  })

  it('starts the session and day counts again in a new session and on a new day', () => {
    const profile = exposed({ dayKey: '20261130', dayImpressions: 4, sessionImpressions: 3 })
    const event = campaignEvent(
      'campaign_impression',
      { issuedAt: NOW - 1000 },
      { sessionId: OTHER_SESSION_ID },
    )
    const state = stateOf(apply(profile, [event], { live }).profile)
    expect(state).toMatchObject({
      impressions: 2,
      sessionId: OTHER_SESSION_ID,
      sessionImpressions: 1,
      dayKey: TODAY,
      dayImpressions: 1,
      lastExposureSessionId: OTHER_SESSION_ID,
    })
  })
})

describe('applyEvents: campaign_exposure', () => {
  it('records the exposure of a variant that was not shown without advancing the cadence', () => {
    const event = campaignEvent('campaign_exposure', { renderError: 'occupied', issuedAt: NOW - 5000 })
    const result = apply(makeProfile({ lastSeenAt: iso(NOW - HOUR) }), [event], { live })
    expect(stateOf(result.profile)).toEqual({
      impressions: 0,
      clicks: 0,
      dismissals: 0,
      converted: false,
      sessionImpressions: 0,
      dayImpressions: 0,
      revision: 1,
      arm: ARM,
      exposedAt: iso(NOW),
      lastExposureAt: iso(NOW),
      lastExposureSessionId: SESSION_ID,
      lastTokenIat: NOW - 5000,
      clicked: false,
    })
    expect(campaignFields(result.deltas, CAMPAIGN, ARM)).toEqual({ exposures: 1, exposedProfiles: 1 })
    expect(result.stored[0]?.campaign).toEqual({
      campaignId: CAMPAIGN,
      arm: ARM,
      revision: 1,
      renderError: 'occupied',
      applied: true,
    })
  })

  it('advances the cadence for the holdout', () => {
    const event = campaignEvent('campaign_exposure', { arm: 'holdout', issuedAt: NOW - 5000 })
    const result = apply(makeProfile({ lastSeenAt: iso(NOW - HOUR) }), [event], { live })
    expect(stateOf(result.profile)).toMatchObject({
      impressions: 1,
      sessionId: SESSION_ID,
      sessionImpressions: 1,
      dayKey: TODAY,
      dayImpressions: 1,
      lastCadenceAt: iso(NOW),
      arm: 'holdout',
    })
    expect(campaignFields(result.deltas, CAMPAIGN, 'holdout')).toEqual({ exposures: 1, exposedProfiles: 1 })
  })

  it('counts a second exposure without a second exposed profile', () => {
    const profile = exposed({ arm: 'holdout' })
    const event = campaignEvent('campaign_exposure', { arm: 'holdout', issuedAt: NOW - 1000 })
    const result = apply(profile, [event], { live })
    expect(stateOf(result.profile)?.impressions).toBe(2)
    expect(campaignFields(result.deltas, CAMPAIGN)).toEqual({ exposures: 1 })
  })
})

describe('applyEvents: campaign_click and campaign_dismiss', () => {
  it('counts every click and the first click of the revision', () => {
    const profile = exposed()
    const first = apply(profile, [campaignEvent('campaign_click', { label: 'cta' })], { live })
    expect(stateOf(first.profile)).toMatchObject({ clicks: 1, clicked: true, impressions: 1 })
    expect(campaignFields(first.deltas, CAMPAIGN, ARM)).toEqual({ clicks: 1, clickedProfiles: 1 })
    expect(first.stored[0]?.campaign).toEqual({
      campaignId: CAMPAIGN,
      arm: ARM,
      revision: 1,
      label: 'cta',
      applied: true,
    })
    const second = apply(first.profile, [campaignEvent('campaign_click')], { live })
    expect(stateOf(second.profile)).toMatchObject({ clicks: 2, clicked: true })
    expect(campaignFields(second.deltas, CAMPAIGN, ARM)).toEqual({ clicks: 1 })
  })

  it('counts a dismissal by the user and only stores one caused by navigation', () => {
    const profile = exposed()
    const byUser = apply(profile, [campaignEvent('campaign_dismiss', { reason: 'user' })], { live })
    expect(stateOf(byUser.profile)?.dismissals).toBe(1)
    expect(campaignFields(byUser.deltas, CAMPAIGN, ARM)).toEqual({ dismissals: 1 })
    const byNavigation = apply(profile, [campaignEvent('campaign_dismiss', { reason: 'navigation' })], {
      live,
    })
    expect(stateOf(byNavigation.profile)).toEqual(makeState())
    expect(campaignFields(byNavigation.deltas, CAMPAIGN)).toEqual({})
    expect(byNavigation.stored[0]?.campaign).toEqual({
      campaignId: CAMPAIGN,
      arm: ARM,
      revision: 1,
      reason: 'navigation',
      applied: true,
    })
    expect(dailyFields(byNavigation.deltas, TODAY)).toEqual({ 'e:campaign_dismiss': 1 })
  })

  it.each(['campaign_click', 'campaign_dismiss'] as const)(
    'does not apply a %s without a state for the revision',
    (type) => {
      const none = makeProfile()
      const early = campaignEvent(type)
      const withoutState = apply(none, [early], { live })
      expectOnlyRing(withoutState, none, [early])
      expect(withoutState.stored[0]?.campaign?.applied).toBe(false)
      const older = exposed({ revision: 1 })
      const next = campaignEvent(type, { revision: 2 })
      const otherRevision = apply(older, [next], { live: [liveCampaign({ revision: 2 })] })
      expectOnlyRing(otherRevision, older, [next])
      expect(otherRevision.stored[0]?.campaign?.applied).toBe(false)
      const fresh = apply(null, [campaignEvent(type)], { live })
      expect(fresh.profile.recentEventIds).toEqual([])
      expect(fresh.deltas).toEqual([])
    },
  )
})

describe('applyEvents: events that are stored but not applied', () => {
  const types = ['campaign_impression', 'campaign_exposure', 'campaign_click', 'campaign_dismiss'] as const

  it.each(types)('stores a %s with a preview token as a preview and changes nothing', (type) => {
    const profile = exposed()
    const event = campaignEvent(type, { preview: true, issuedAt: NOW })
    const result = apply(profile, [event], { live })
    expectOnlyRing(result, profile, [event])
    expect(result.stored[0]?.preview).toBe(true)
    expect(result.stored[0]?.campaign?.applied).toBe(false)
  })

  it.each([
    ['a campaign outside the live set', { campaignId: campaignId(9) }, live],
    ['an earlier revision', { revision: 1 }, [liveCampaign({ revision: 2 })]],
    ['a later revision', { revision: 3 }, [liveCampaign({ revision: 2 })]],
    ['an arm the live definition does not have', { arm: variantId(77) }, live],
    ['an empty live set', {}, [] as LiveCampaign[]],
  ])('stores an event for %s with applied false', (_name, decision, liveSet) => {
    for (const type of types) {
      const profile = exposed()
      const event = campaignEvent(type, { issuedAt: NOW, ...decision })
      const result = apply(profile, [event], { live: liveSet })
      expectOnlyRing(result, profile, [event])
      expect(result.stored).toHaveLength(1)
      expect(result.stored[0]?.campaign?.applied).toBe(false)
      expect(result.stored[0]).not.toHaveProperty('preview')
    }
  })

  it('still applies the other events of the batch', () => {
    const profile = exposed()
    const result = apply(
      profile,
      [
        campaignEvent('campaign_click', { campaignId: campaignId(9) }),
        prepared(),
        campaignEvent('campaign_click'),
      ],
      { live },
    )
    expect(result.stored.map((event) => event.campaign?.applied)).toEqual([false, undefined, true])
    expect(result.profile.recentEventIds).toHaveLength(3)
    expect(result.profile.counters.campaign_click?.total).toBe(1)
    expect(stateOf(result.profile)?.clicks).toBe(1)
  })

  it('decides once what an event did: a reaction that came before its exposure is not applied by a retry', () => {
    const click = campaignEvent('campaign_click', {}, { at: NOW - 1000 })
    const impression = campaignEvent('campaign_impression')
    const first = apply(makeProfile(), [click, impression], { live })
    expect(first.stored.map((event) => event.campaign?.applied)).toEqual([false, true])
    const retry = apply(first.profile, [click, impression], { live })
    expect(retry.profile).toBe(first.profile)
    expect(retry.stored).toEqual([])
    expect(stateOf(retry.profile)?.clicks).toBe(0)
  })

  it('leaves no trace of an event that was not applied when the profile does not exist', () => {
    const result = apply(
      null,
      [campaignEvent('campaign_click'), campaignEvent('campaign_impression', { preview: true })],
      {
        live,
      },
    )
    expect(result.profile.recentEventIds).toEqual([])
    expect(result.profile.counters).toEqual({})
    expect(result.deltas).toEqual([])
    expect(result.stored.map((event) => event.campaign?.applied)).toEqual([false, false])
  })

  it.each(['paused', 'in_review'] as const)(
    'applies campaign events of a %s campaign in the live set',
    (status) => {
      const result = apply(null, [campaignEvent('campaign_impression'), campaignEvent('campaign_click')], {
        live: [liveCampaign({ status })],
      })
      expect(stateOf(result.profile)).toMatchObject({ impressions: 1, clicks: 1 })
    },
  )
})

describe('applyEvents: campaign state bounds', () => {
  it('evicts the state with the oldest lastExposureAt when a 51st campaign is exposed', () => {
    const campaigns: Record<string, CampaignState> = {}
    for (let index = 1; index <= 50; index += 1) {
      campaigns[campaignId(index)] = makeState({ lastExposureAt: iso(NOW - index * HOUR) })
    }
    const profile = makeProfile({ campaigns })
    const liveSet = [liveCampaign({ campaignId: campaignId(60) })]
    const result = apply(profile, [campaignEvent('campaign_impression', { campaignId: campaignId(60) })], {
      live: liveSet,
    })
    const keys = Object.keys(result.profile.campaigns)
    expect(keys).toHaveLength(50)
    expect(keys).toContain(campaignId(60))
    expect(keys).not.toContain(campaignId(50))
    expect(keys).toContain(campaignId(49))
  })
})

describe('applyEvents: goal attribution', () => {
  const goalEvent = { type: 'custom', name: 'order_completed' } as const

  function withGoal(
    window: Goal['window'],
    overrides: Parameters<typeof liveCampaign>[0] = {},
  ): LiveCampaign {
    return liveCampaign({ ...overrides, definition: { goal: { event: goalEvent, window } } })
  }

  function order(at: number, sessionId: string = SESSION_ID): ReturnType<typeof customEvent> {
    return customEvent('order_completed', { at, sessionId })
  }

  it('converts the profile once and counts the conversion for the recorded arm on the day of the event', () => {
    const profile = exposed({ lastExposureAt: iso(NOW - 2 * DAY), arm: 'holdout' })
    const first = apply(profile, [order(NOW - DAY)], { live: [withGoal('7d')] })
    expect(stateOf(first.profile)).toMatchObject({ converted: true, convertedAt: iso(NOW - DAY) })
    expect(first.deltas).toContainEqual({
      kind: 'campaign',
      campaignId: CAMPAIGN,
      revision: 1,
      arm: 'holdout',
      day: '20261130',
      fields: { conversions: 1 },
    })
    const second = apply(first.profile, [order(NOW)], { live: [withGoal('7d')] })
    expect(stateOf(second.profile)?.convertedAt).toBe(iso(NOW - DAY))
    expect(campaignFields(second.deltas, CAMPAIGN)).toEqual({})
  })

  it.each([
    ['1d', DAY],
    ['7d', 7 * DAY],
    ['30d', 30 * DAY],
  ] as const)('accepts an event up to %s and 60 seconds after the last exposure', (window, length) => {
    const exposedAt = NOW - length - MINUTE
    const profile = exposed({ lastExposureAt: iso(exposedAt) })
    const inside = apply(profile, [order(NOW)], { live: [withGoal(window)] })
    expect(stateOf(inside.profile)?.converted).toBe(true)
    const outside = apply(profile, [order(NOW + 1)], { live: [withGoal(window)], now: NOW + 1 })
    expect(stateOf(outside.profile)?.converted).toBe(false)
    expect(campaignFields(outside.deltas, CAMPAIGN)).toEqual({})
  })

  it('tolerates an event up to 60 seconds before the last exposure, and no earlier', () => {
    const profile = exposed({ lastExposureAt: iso(NOW) })
    const inside = apply(profile, [order(NOW - MINUTE)], { live: [withGoal('1d')] })
    expect(stateOf(inside.profile)?.converted).toBe(true)
    const outside = apply(profile, [order(NOW - MINUTE - 1)], { live: [withGoal('1d')] })
    expect(stateOf(outside.profile)?.converted).toBe(false)
  })

  it('requires the session of the last exposure for the window "session"', () => {
    const profile = exposed({ lastExposureAt: iso(NOW - 3 * HOUR), lastExposureSessionId: SESSION_ID })
    const same = apply(profile, [order(NOW)], { live: [withGoal('session')] })
    expect(stateOf(same.profile)?.converted).toBe(true)
    const other = apply(profile, [order(NOW, OTHER_SESSION_ID)], { live: [withGoal('session')] })
    expect(stateOf(other.profile)?.converted).toBe(false)
    const before = apply(profile, [order(NOW - 3 * HOUR - MINUTE - 1)], { live: [withGoal('session')] })
    expect(stateOf(before.profile)?.converted).toBe(false)
  })

  it('reads "session" as 30 minutes after the last exposure for an event without a session', () => {
    const profile = exposed({ lastExposureAt: iso(NOW - 31 * MINUTE) })
    const inside = apply(profile, [serverEvent({ at: NOW })], { live: [withGoal('session')] })
    expect(stateOf(inside.profile)?.converted).toBe(true)
    const outside = apply(profile, [serverEvent({ at: NOW + 1 })], {
      live: [withGoal('session')],
      now: NOW + 1,
    })
    expect(stateOf(outside.profile)?.converted).toBe(false)
  })

  it('lets a server event satisfy a goal with a day window', () => {
    const profile = exposed({ lastExposureAt: iso(NOW - 3 * DAY) })
    const result = apply(profile, [serverEvent({ at: NOW })], { live: [withGoal('7d')] })
    expect(stateOf(result.profile)).toMatchObject({ converted: true, convertedAt: iso(NOW) })
  })

  it('converts several campaigns with one event, whatever their live status', () => {
    const second = campaignId(2)
    const third = campaignId(3)
    const profile = makeProfile({
      lastSeenAt: iso(NOW - HOUR),
      campaigns: { [CAMPAIGN]: makeState(), [second]: makeState({ arm: 'holdout' }), [third]: makeState() },
    })
    const liveSet = [
      withGoal('1d'),
      withGoal('1d', { campaignId: second, status: 'paused' }),
      withGoal('1d', { campaignId: third, status: 'in_review' }),
      withGoal('1d', { campaignId: campaignId(4) }),
    ]
    const result = apply(profile, [order(NOW)], { live: liveSet })
    for (const id of [CAMPAIGN, second, third]) expect(stateOf(result.profile, id)?.converted).toBe(true)
    expect(campaignFields(result.deltas, CAMPAIGN, ARM)).toEqual({ conversions: 1 })
    expect(campaignFields(result.deltas, second, 'holdout')).toEqual({ conversions: 1 })
    expect(campaignFields(result.deltas, third, ARM)).toEqual({ conversions: 1 })
    expect(campaignFields(result.deltas, campaignId(4))).toEqual({})
  })

  it('does not convert without a state for the live revision or for another event', () => {
    const profile = exposed()
    const otherRevision = apply(profile, [order(NOW)], { live: [withGoal('1d', { revision: 2 })] })
    expect(stateOf(otherRevision.profile)?.converted).toBe(false)
    const otherEvent = apply(profile, [customEvent('added_to_cart')], { live: [withGoal('1d')] })
    expect(stateOf(otherEvent.profile)?.converted).toBe(false)
    const noGoal = apply(profile, [order(NOW)], { live })
    expect(stateOf(noGoal.profile)?.converted).toBe(false)
    const noState = apply(makeProfile(), [order(NOW)], { live: [withGoal('1d')] })
    expect(noState.profile.campaigns).toEqual({})
  })

  it('converts again in a new revision and keeps the lifetime flag', () => {
    const profile = exposed({ converted: true, convertedAt: iso(NOW - DAY) })
    const liveSet = [withGoal('1d', { revision: 2 })]
    const result = apply(
      profile,
      [
        campaignEvent('campaign_impression', { revision: 2, issuedAt: NOW - 1000 }, { at: NOW - MINUTE }),
        order(NOW),
      ],
      { live: liveSet },
    )
    expect(stateOf(result.profile)).toMatchObject({ revision: 2, converted: true, convertedAt: iso(NOW) })
    expect(campaignFields(result.deltas, CAMPAIGN)).toEqual({
      exposures: 1,
      impressions: 1,
      exposedProfiles: 1,
      conversions: 1,
    })
  })

  it('attributes a built-in event type chosen as the goal', () => {
    const liveSet = [
      liveCampaign({ definition: { goal: { event: { type: 'campaign_click' }, window: 'session' } } }),
    ]
    const result = apply(exposed(), [campaignEvent('campaign_click')], { live: liveSet })
    expect(stateOf(result.profile)).toMatchObject({ clicks: 1, converted: true })
  })
})
