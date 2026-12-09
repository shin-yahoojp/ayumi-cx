import { describe, expect, it } from 'vitest'
import { type PreparedEvent, type Profile, type RuleGroup, applyEvents } from '../../src/index.js'
import { apply, context, dailyFields } from '../support/apply.js'
import {
  DAY,
  HOUR,
  MINUTE,
  NOW,
  OTHER_SESSION_ID,
  SESSION_ID,
  USER_KEY,
  USER_PROFILE_ID,
  VISITOR_ID,
  VISITOR_PROFILE_ID,
  campaignId,
  customEvent,
  eventId,
  iso,
  liveCampaign,
  makeCounter,
  makeProfile,
  prepared,
  ringKeyOf,
  safeMap,
  segmentId,
  serverEvent,
} from '../support/builders.js'

const TODAY = '20261201'

function sessionStart(overrides: Parameters<typeof prepared>[0] = {}): PreparedEvent {
  return prepared({ type: 'session_start', ...overrides })
}

describe('applyEvents: a new profile', () => {
  it('creates an anonymous profile from its first events', () => {
    const events = [
      sessionStart({ id: eventId(1), at: NOW - 2000 }),
      prepared({ id: eventId(2), at: NOW - 1000 }),
      customEvent('added_to_cart', { id: eventId(3), at: NOW, properties: safeMap({ sku: 'A-1' }) }),
    ]
    const result = apply(null, events)
    expect(result.profile).toEqual({
      id: VISITOR_PROFILE_ID,
      kind: 'anonymous',
      properties: {},
      serverKeys: [],
      firstSeenAt: iso(NOW - 2000),
      lastSeenAt: iso(NOW),
      sessionCount: 1,
      platforms: ['web'],
      counters: {
        session_start: { total: 1, days: { [TODAY]: 1 }, lastDay: TODAY },
        page_view: { total: 1, days: { [TODAY]: 1 }, lastDay: TODAY },
        'custom:added_to_cart': { total: 1, days: { [TODAY]: 1 }, lastDay: TODAY },
      },
      campaigns: {},
      recentEventIds: [ringKeyOf(eventId(1)), ringKeyOf(eventId(2)), ringKeyOf(eventId(3))],
      mergedVisitors: [],
    })
    expect(result.deltas).toEqual([
      {
        kind: 'daily',
        day: TODAY,
        fields: {
          activeProfiles: 1,
          newProfiles: 1,
          sessions: 1,
          'e:session_start': 1,
          'e:page_view': 1,
          'e:custom:_other': 1,
        },
      },
    ])
    expect(result.warnings).toEqual([])
    expect(result.stored).toEqual([
      {
        id: eventId(1),
        type: 'session_start',
        timestamp: iso(NOW - 2000),
        occurredAt: iso(NOW - 2000),
        receivedAt: iso(NOW),
        profileId: VISITOR_PROFILE_ID,
        visitorId: VISITOR_ID,
        sessionId: SESSION_ID,
        platform: 'web',
        source: 'client',
      },
      {
        id: eventId(2),
        type: 'page_view',
        timestamp: iso(NOW - 1000),
        occurredAt: iso(NOW - 1000),
        receivedAt: iso(NOW),
        profileId: VISITOR_PROFILE_ID,
        visitorId: VISITOR_ID,
        sessionId: SESSION_ID,
        platform: 'web',
        source: 'client',
        page: { url: 'https://shop.example.com/', path: '/' },
      },
      {
        id: eventId(3),
        type: 'custom',
        name: 'added_to_cart',
        timestamp: iso(NOW),
        occurredAt: iso(NOW),
        receivedAt: iso(NOW),
        profileId: VISITOR_PROFILE_ID,
        visitorId: VISITOR_ID,
        sessionId: SESSION_ID,
        platform: 'web',
        source: 'client',
        properties: { sku: 'A-1' },
      },
    ])
  })

  it('builds every map without a prototype', () => {
    const { profile, deltas } = apply(null, [customEvent('viewed', { profile: safeMap({ plan: 'pro' }) })])
    expect(Object.getPrototypeOf(profile.properties)).toBeNull()
    expect(Object.getPrototypeOf(profile.counters)).toBeNull()
    expect(Object.getPrototypeOf(profile.campaigns)).toBeNull()
    expect(Object.getPrototypeOf(profile.counters['custom:viewed']?.days)).toBeNull()
    const first = deltas[0]
    expect(first?.kind === 'push_open' ? null : Object.getPrototypeOf(first?.fields)).toBeNull()
  })

  it('returns a profile that starts now when there is nothing to apply', () => {
    const result = apply(null, [])
    expect(result.profile.firstSeenAt).toBe(iso(NOW))
    expect(result.profile.lastSeenAt).toBe(iso(NOW))
    expect(result.profile.sessionCount).toBe(0)
    expect(result.stored).toEqual([])
    expect(result.deltas).toEqual([])
  })

  it('counts a new identified profile only when server ingestion creates it', () => {
    const fromClient = apply(null, [prepared({ type: 'user_link', link: { userKey: USER_KEY } })], {
      profileId: USER_PROFILE_ID,
    })
    expect(fromClient.profile.kind).toBe('identified')
    expect(dailyFields(fromClient.deltas, TODAY)).toEqual({ activeProfiles: 1, 'e:user_link': 1 })
    const fromServer = apply(null, [serverEvent({ subject: { userKey: USER_KEY }, visitorId: undefined })], {
      profileId: USER_PROFILE_ID,
    })
    expect(dailyFields(fromServer.deltas, TODAY)).toEqual({
      activeProfiles: 1,
      newProfiles: 1,
      'e:custom:_other': 1,
    })
    expect(fromServer.profile.platforms).toEqual([])
    expect(fromServer.stored[0]).not.toHaveProperty('visitorId')
  })

  it('refuses a context that names another profile or no profile', () => {
    const profile = makeProfile()
    expect(() => applyEvents(profile, [], context({ profileId: USER_PROFILE_ID }))).toThrow(TypeError)
    expect(() => applyEvents(null, [], context({ profileId: 'x:1' }))).toThrow(TypeError)
    expect(() => applyEvents(null, [], context({ now: Number.NaN }))).toThrow(TypeError)
  })

  it('refuses an event whose kind and decision disagree', () => {
    expect(() => applyEvents(null, [prepared({ type: 'campaign_click' })], context())).toThrow(TypeError)
    const decision = { campaignId: campaignId(1), arm: 'holdout', revision: 1, issuedAt: NOW, preview: false }
    expect(() => applyEvents(null, [prepared({ decision })], context())).toThrow(TypeError)
    expect(() => applyEvents(null, [prepared({ type: 'custom' })], context())).toThrow(TypeError)
  })
})

describe('applyEvents: idempotence and purity', () => {
  it('does not change its input', () => {
    const profile = makeProfile({ counters: { page_view: makeCounter({ [TODAY]: 2 }) } })
    const copy = structuredClone(profile)
    const result = apply(profile, [prepared(), sessionStart()])
    expect(profile).toEqual(copy)
    expect(result.profile).not.toBe(profile)
    expect(result.profile.counters.page_view?.total).toBe(3)
  })

  it('changes nothing and produces no deltas when the same events are applied again', () => {
    const events = [sessionStart(), prepared(), customEvent('viewed')]
    const first = apply(null, events)
    const second = apply(first.profile, events)
    expect(second.profile).toBe(first.profile)
    expect(second.stored).toEqual([])
    expect(second.deltas).toEqual([])
    expect(second.warnings).toEqual([])
  })

  it('applies an event that appears twice in one batch once', () => {
    const event = customEvent('viewed')
    const result = apply(null, [event, { ...event }])
    expect(result.profile.counters['custom:viewed']?.total).toBe(1)
    expect(result.stored).toHaveLength(1)
  })

  it('keeps the ring keys of the last 64 applied events', () => {
    const events = Array.from({ length: 70 }, (_, index) =>
      customEvent('viewed', { id: eventId(1000 + index) }),
    )
    let profile: Profile | null = null
    for (let start = 0; start < events.length; start += 35) {
      profile = apply(profile, events.slice(start, start + 35)).profile
    }
    expect(profile?.recentEventIds).toHaveLength(64)
    expect(profile?.recentEventIds[0]).toBe(ringKeyOf(eventId(1006)))
    expect(profile?.recentEventIds[63]).toBe(ringKeyOf(eventId(1069)))
    const replayNew = apply(profile, events.slice(6))
    expect(replayNew.profile).toBe(profile)
    const replayOld = apply(profile, events.slice(0, 1))
    expect(replayOld.profile.counters['custom:viewed']?.total).toBe(71)
  })

  it('applies a user_link like any other event and stays on the profile it was given', () => {
    const profile = makeProfile({ id: USER_PROFILE_ID })
    const event = prepared({
      type: 'user_link',
      link: { userKey: `k1.${'B'.repeat(43)}` },
      profile: safeMap({ plan: 'pro', email: { hashed: `k1.${'c'.repeat(43)}` } }),
    })
    const result = apply(profile, [event])
    expect(result.profile.id).toBe(USER_PROFILE_ID)
    expect(result.profile.kind).toBe('identified')
    expect(result.profile.properties).toEqual({ plan: 'pro', email: { hashed: `k1.${'c'.repeat(43)}` } })
    expect(result.profile.recentEventIds).toEqual([event.ringKey])
    expect(result.profile.counters.user_link?.total).toBe(1)
    expect(result.profile.mergedVisitors).toEqual([])
    expect(result.stored).toHaveLength(1)
    expect(result.stored[0]).toMatchObject({
      type: 'user_link',
      profileId: USER_PROFILE_ID,
      visitorId: VISITOR_ID,
    })
    expect(result.stored[0]).not.toHaveProperty('link')
    expect(result.stored[0]).not.toHaveProperty('ringKey')
    expect(result.stored[0]).not.toHaveProperty('subject')
  })
})

describe('applyEvents: seen timestamps and sessions', () => {
  it('moves lastSeenAt forward only and firstSeenAt backward only', () => {
    const profile = makeProfile({ firstSeenAt: iso(NOW - 3 * DAY), lastSeenAt: iso(NOW - HOUR) })
    const late = apply(profile, [prepared({ at: NOW - 2 * HOUR })])
    expect(late.profile.lastSeenAt).toBe(iso(NOW - HOUR))
    expect(late.profile.firstSeenAt).toBe(iso(NOW - 3 * DAY))
    const earlier = apply(profile, [prepared({ at: NOW - 5 * DAY })])
    expect(earlier.profile.firstSeenAt).toBe(iso(NOW - 5 * DAY))
    expect(earlier.profile.lastSeenAt).toBe(iso(NOW - HOUR))
    const newer = apply(profile, [prepared({ at: NOW })])
    expect(newer.profile.lastSeenAt).toBe(iso(NOW))
  })

  it('remembers the last activity before the session that starts', () => {
    const profile = makeProfile({ lastSeenAt: iso(NOW - 3 * DAY), sessionCount: 4 })
    const result = apply(profile, [
      prepared({ type: 'page_leave', at: NOW - 3 * DAY + MINUTE, dwellMs: 10 }),
      sessionStart({ at: NOW - MINUTE, sessionId: OTHER_SESSION_ID }),
      prepared({ at: NOW, sessionId: OTHER_SESSION_ID }),
    ])
    expect(result.profile.previousSeenAt).toBe(iso(NOW - 3 * DAY + MINUTE))
    expect(result.profile.lastSeenAt).toBe(iso(NOW))
    expect(result.profile.sessionCount).toBe(5)
  })

  it('has no previous activity in the first session of a profile', () => {
    const result = apply(null, [sessionStart({ at: NOW - MINUTE }), prepared({ at: NOW })])
    expect(result.profile).not.toHaveProperty('previousSeenAt')
    const next = apply(result.profile, [sessionStart({ at: NOW + MINUTE, sessionId: OTHER_SESSION_ID })])
    expect(next.profile.previousSeenAt).toBe(iso(NOW))
  })

  it('takes the last activity as the previous one when a session starts in the same millisecond', () => {
    const profile = makeProfile({ lastSeenAt: iso(NOW - HOUR), previousSeenAt: iso(NOW - 2 * DAY) })
    const result = apply(profile, [sessionStart({ at: NOW - HOUR, sessionId: OTHER_SESSION_ID })])
    expect(result.profile.previousSeenAt).toBe(iso(NOW - HOUR))
    expect(result.profile.lastSeenAt).toBe(iso(NOW - HOUR))
    const before = apply(profile, [sessionStart({ at: NOW - HOUR - 1, sessionId: OTHER_SESSION_ID })])
    expect(before.profile.previousSeenAt).toBe(iso(NOW - 2 * DAY))
  })

  it('counts a session that arrives late without moving previousSeenAt', () => {
    const profile = makeProfile({
      lastSeenAt: iso(NOW - HOUR),
      previousSeenAt: iso(NOW - 2 * DAY),
      sessionCount: 2,
    })
    const result = apply(profile, [sessionStart({ at: NOW - 3 * HOUR })])
    expect(result.profile.previousSeenAt).toBe(iso(NOW - 2 * DAY))
    expect(result.profile.sessionCount).toBe(3)
    expect(dailyFields(result.deltas, TODAY).sessions).toBe(1)
  })

  it('collects the platforms of client events', () => {
    const profile = makeProfile({ platforms: ['web'] })
    const result = apply(profile, [
      prepared({ platform: 'ios', type: 'app_foreground' }),
      serverEvent(),
      prepared({ platform: 'web' }),
      prepared({ platform: 'ios', type: 'app_background' }),
    ])
    expect(result.profile.platforms).toEqual(['web', 'ios'])
  })
})

describe('applyEvents: profile properties', () => {
  it('sets properties from client events', () => {
    const profile = makeProfile({ properties: { plan: 'free', age: 30 } })
    const result = apply(profile, [
      prepared({ type: 'profile_set', profile: safeMap({ plan: 'pro', vip: true }) }),
    ])
    expect(result.profile.properties).toEqual({ plan: 'pro', age: 30, vip: true })
    expect(result.profile.serverKeys).toEqual([])
    expect(result.warnings).toEqual([])
  })

  it('records the keys set by server ingestion as server-owned', () => {
    const profile = makeProfile({ properties: { plan: 'free' } })
    const result = apply(profile, [
      serverEvent({ type: 'profile_set', name: undefined, profile: safeMap({ plan: 'gold', tier: 3 }) }),
    ])
    expect(result.profile.properties).toEqual({ plan: 'gold', tier: 3 })
    expect(result.profile.serverKeys).toEqual(['plan', 'tier'])
  })

  it('skips a server-owned key in a client event with one warning and applies the rest', () => {
    const profile = makeProfile({ properties: { plan: 'gold', tier: 3 }, serverKeys: ['plan', 'tier'] })
    const event = prepared({
      type: 'profile_set',
      profile: safeMap({ plan: 'free', tier: 9, color: 'blue' }),
    })
    const result = apply(profile, [event])
    expect(result.profile.properties).toEqual({ plan: 'gold', tier: 3, color: 'blue' })
    expect(result.warnings).toEqual([{ id: event.id, reason: 'server_owned_property' }])
    expect(result.stored).toHaveLength(1)
    const link = prepared({
      type: 'user_link',
      link: { userKey: USER_KEY },
      profile: safeMap({ plan: 'free' }),
    })
    const linked = apply(profile, [link])
    expect(linked.profile.properties.plan).toBe('gold')
    expect(linked.warnings).toEqual([{ id: link.id, reason: 'server_owned_property' }])
  })

  it('lets server ingestion change its own keys again', () => {
    const profile = makeProfile({ properties: { plan: 'gold' }, serverKeys: ['plan'] })
    const result = apply(profile, [
      serverEvent({ type: 'profile_set', name: undefined, profile: safeMap({ plan: 'platinum' }) }),
    ])
    expect(result.profile.properties.plan).toBe('platinum')
    expect(result.profile.serverKeys).toEqual(['plan'])
    expect(result.warnings).toEqual([])
  })

  it('keeps a profile at 50 properties and reports the keys it could not add', () => {
    const properties: Record<string, number> = {}
    for (let index = 0; index < 49; index += 1) properties[`key_${index}`] = index
    const profile = makeProfile({ properties })
    const event = prepared({ type: 'profile_set', profile: safeMap({ key_0: 100, extra_a: 1, extra_b: 2 }) })
    const result = apply(profile, [event])
    expect(Object.keys(result.profile.properties)).toHaveLength(50)
    expect(result.profile.properties.key_0).toBe(100)
    expect(result.profile.properties.extra_a).toBe(1)
    expect(result.profile.properties).not.toHaveProperty('extra_b')
    expect(result.warnings).toEqual([{ id: event.id, reason: 'profile_property_limit' }])
  })

  it('never follows a forbidden key', () => {
    const hostile = JSON.parse('{"__proto__": "x", "constructor": "y", "plan": "pro"}') as Record<
      string,
      string
    >
    const result = applyEvents(null, [prepared({ type: 'profile_set', profile: hostile })], context())
    expect(Object.keys(result.profile.properties)).toEqual(['plan'])
    expect(({} as Record<string, unknown>).plan).toBeUndefined()
  })
})

describe('applyEvents: counters', () => {
  it('buckets by the calendar day of the reporting time zone', () => {
    const beforeMidnight = Date.parse('2026-11-30T14:59:59.999Z')
    const result = apply(null, [
      customEvent('viewed', { at: beforeMidnight }),
      customEvent('viewed', { at: beforeMidnight + 1 }),
      customEvent('viewed', { at: beforeMidnight + 2 }),
    ])
    expect(result.profile.counters['custom:viewed']).toEqual({
      total: 3,
      days: { '20261130': 1, '20261201': 2 },
      lastDay: '20261201',
    })
    const utc = apply(null, [customEvent('viewed', { at: beforeMidnight + 1 })], { timezone: 'UTC' })
    expect(utc.profile.counters['custom:viewed']?.lastDay).toBe('20261130')
  })

  it('prunes day buckets older than 30 days on every write, in every counter', () => {
    const profile = makeProfile({
      counters: {
        page_view: makeCounter({ '20261101': 4, '20261102': 5, '20261201': 1 }),
        'custom:viewed': makeCounter({ '20261001': 7, '20261102': 1 }),
      },
    })
    const result = apply(profile, [sessionStart()])
    expect(result.profile.counters.page_view).toEqual({
      total: 10,
      days: { '20261102': 5, '20261201': 1 },
      lastDay: '20261201',
    })
    expect(result.profile.counters['custom:viewed']).toEqual({
      total: 8,
      days: { '20261102': 1 },
      lastDay: '20261102',
    })
  })

  it('keeps the lastDay of a counter when a late event arrives', () => {
    const profile = makeProfile({ counters: { page_view: makeCounter({ [TODAY]: 1 }) } })
    const result = apply(profile, [prepared({ at: NOW - 3 * DAY })])
    expect(result.profile.counters.page_view).toEqual({
      total: 2,
      days: { '20261128': 1, [TODAY]: 1 },
      lastDay: TODAY,
    })
  })

  it('accepts the bucket of tomorrow for an event a few minutes ahead and never holds more than 31', () => {
    const days: Record<string, number> = {}
    for (let offset = 0; offset < 30; offset += 1) {
      days[
        new Date(Date.parse('2026-12-01T00:00:00Z') - offset * DAY)
          .toISOString()
          .slice(0, 10)
          .replaceAll('-', '')
      ] = 1
    }
    const profile = makeProfile({ counters: { page_view: makeCounter(days) } })
    const lateEvening = Date.parse('2026-12-01T14:58:00.000Z')
    const result = apply(profile, [prepared({ at: lateEvening + 4 * MINUTE })], { now: lateEvening })
    const counter = result.profile.counters.page_view
    expect(Object.keys(counter?.days ?? {})).toHaveLength(31)
    expect(counter?.lastDay).toBe('20261202')
    expect(counter?.total).toBe(31)
  })

  function fullProfile(): Profile {
    const counters: Record<string, ReturnType<typeof makeCounter>> = {}
    for (let index = 0; index < 50; index += 1) {
      const day = `202611${String(2 + (index % 28)).padStart(2, '0')}`
      counters[`custom:event_${String(index).padStart(2, '0')}`] = makeCounter({ [day]: 1 })
    }
    return makeProfile({ counters })
  }

  it('evicts the counter with the oldest lastDay when a 51st key appears', () => {
    const result = apply(fullProfile(), [customEvent('brand_new')])
    const keys = Object.keys(result.profile.counters)
    expect(keys).toHaveLength(50)
    expect(keys).toContain('custom:brand_new')
    expect(keys).not.toContain('custom:event_00')
    expect(keys).toContain('custom:event_28')
  })

  it('never evicts a key that the live set references in a rule, a segment rule or a goal', () => {
    const inline: RuleGroup = {
      kind: 'group',
      op: 'and',
      children: [
        { kind: 'event_count', event: { type: 'custom', name: 'event_00' }, operator: 'gte', value: 1 },
        {
          kind: 'group',
          op: 'or',
          children: [
            {
              kind: 'last_event',
              event: { type: 'custom', name: 'event_28' },
              operator: 'within_days',
              value: 7,
            },
          ],
        },
      ],
    }
    const segmentRule: RuleGroup = {
      kind: 'group',
      op: 'and',
      children: [
        { kind: 'event_count', event: { type: 'custom', name: 'event_01' }, operator: 'gte', value: 1 },
      ],
    }
    const base = liveCampaign().definition.targeting
    const live = [
      liveCampaign({
        status: 'paused',
        definition: {
          targeting: {
            ...base,
            rule: inline,
            segments: { include: [segmentId(1)], includeMode: 'any', exclude: [] },
          },
          goal: { event: { type: 'custom', name: 'event_02' }, window: '7d' },
        },
        segments: safeMap({ [segmentId(1)]: segmentRule }),
      }),
    ]
    let profile = fullProfile()
    for (let index = 0; index < 5; index += 1) {
      profile = apply(profile, [customEvent(`fresh_${index}`)], { live }).profile
    }
    const keys = Object.keys(profile.counters)
    expect(keys).toHaveLength(50)
    for (const name of ['event_00', 'event_28', 'event_01', 'event_02'])
      expect(keys).toContain(`custom:${name}`)
    for (const name of ['event_29', 'event_30', 'event_03', 'event_31', 'event_04']) {
      expect(keys).not.toContain(`custom:${name}`)
    }
  })

  it('drops the new key instead of a referenced one when every counter is referenced', () => {
    const profile = fullProfile()
    const live = Object.keys(profile.counters).map((key, index) =>
      liveCampaign({
        campaignId: campaignId(100 + index),
        definition: { goal: { event: { type: 'custom', name: key.slice('custom:'.length) }, window: '1d' } },
      }),
    )
    const result = apply(profile, [customEvent('brand_new')], { live })
    expect(Object.keys(result.profile.counters).sort()).toEqual(Object.keys(profile.counters).sort())
    expect(result.stored).toHaveLength(1)
    expect(result.profile.recentEventIds).toHaveLength(1)
  })
})

describe('applyEvents: daily aggregates', () => {
  it('counts a registered custom name under its own key and every other name together', () => {
    const result = apply(
      makeProfile({ lastSeenAt: iso(NOW - MINUTE) }),
      [
        customEvent('order_completed'),
        customEvent('order_completed'),
        customEvent('invented_1'),
        customEvent('invented_2'),
      ],
      { registeredEventNames: new Set(['order_completed']) },
    )
    expect(dailyFields(result.deltas, TODAY)).toEqual({ 'e:custom:order_completed': 2, 'e:custom:_other': 2 })
    expect(Object.keys(result.profile.counters).sort()).toEqual([
      'custom:invented_1',
      'custom:invented_2',
      'custom:order_completed',
    ])
    expect(result.stored.map((event) => event.name)).toEqual([
      'order_completed',
      'order_completed',
      'invented_1',
      'invented_2',
    ])
  })

  it('counts an active profile once per day that starts after the last activity', () => {
    const profile = makeProfile({ lastSeenAt: iso(NOW - 3 * DAY) })
    const result = apply(profile, [
      prepared({ at: NOW - 4 * DAY }),
      prepared({ at: NOW - DAY }),
      prepared({ at: NOW - DAY + MINUTE }),
      prepared({ at: NOW - 2 * DAY }),
      prepared({ at: NOW }),
      prepared({ at: NOW + MINUTE }),
    ])
    expect(dailyFields(result.deltas, '20261127')).toEqual({ 'e:page_view': 1 })
    expect(dailyFields(result.deltas, '20261129')).toEqual({ 'e:page_view': 1 })
    expect(dailyFields(result.deltas, '20261130')).toEqual({ activeProfiles: 1, 'e:page_view': 2 })
    expect(dailyFields(result.deltas, TODAY)).toEqual({ activeProfiles: 1, 'e:page_view': 2 })
    expect(result.deltas.every((delta) => delta.kind === 'daily')).toBe(true)
    expect(result.deltas.map((delta) => delta.day)).toEqual(['20261127', '20261130', '20261129', TODAY])
  })

  it('does not count an existing profile as new', () => {
    const result = apply(makeProfile(), [sessionStart()])
    expect(dailyFields(result.deltas, TODAY)).toEqual({
      activeProfiles: 1,
      sessions: 1,
      'e:session_start': 1,
    })
  })
})
