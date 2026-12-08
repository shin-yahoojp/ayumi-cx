import { describe, expect, it } from 'vitest'
import type { ApplyResult, LiveCampaign, PreparedEvent, Profile } from '../../src/index.js'
import { apply, totals } from '../support/apply.js'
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
  liveCampaign,
  prepared,
  safeMap,
  serverEvent,
  variantId,
} from '../support/builders.js'
import { type Random, seededRandom } from '../support/random.js'

const THIRD_SESSION_ID = '7d4b2e1c-3f5a-4b7c-8d9e-0f1a2b3c4d5e'
const sessions = [SESSION_ID, OTHER_SESSION_ID, THIRD_SESSION_ID]
const names = ['viewed', 'searched', 'added_to_cart', 'order_completed', 'shared']
const live: LiveCampaign[] = [
  liveCampaign({
    campaignId: campaignId(1),
    revision: 2,
    definition: { goal: { event: { type: 'custom', name: 'order_completed' }, window: '7d' } },
  }),
  liveCampaign({
    campaignId: campaignId(2),
    status: 'paused',
    definition: { goal: { event: { type: 'custom', name: 'added_to_cart' }, window: 'session' } },
  }),
  liveCampaign({ campaignId: campaignId(3) }),
]
const registeredEventNames = new Set(['viewed', 'order_completed'])
const options = { live, registeredEventNames }

function plainEvent(random: Random, at: number): PreparedEvent {
  const sessionId = random.pick(sessions)
  switch (random.int(0, 5)) {
    case 0:
      return prepared({ type: 'session_start', at, sessionId })
    case 1:
      return prepared({ at, sessionId, platform: random.pick(['web', 'ios'] as const) })
    case 2:
      return prepared({
        type: 'profile_set',
        at,
        sessionId,
        profile: safeMap({ [random.pick(['plan', 'tier', 'color'])]: random.int(0, 9) }),
      })
    case 3:
      return serverEvent({
        type: random.chance(0.5) ? 'custom' : 'profile_set',
        at,
        ...(random.chance(0.5) ? { profile: safeMap({ tier: random.int(0, 9) }) } : {}),
      })
    default:
      return customEvent(random.pick(names), { at, sessionId })
  }
}

function fixServerEvent(event: PreparedEvent): PreparedEvent {
  if (event.source !== 'server') return event
  if (event.type === 'profile_set') {
    delete event.name
    event.profile ??= safeMap({ tier: 1 })
  } else delete event.profile
  return event
}

function staleOrLive(random: Random, revision: number): number {
  if (random.chance(0.85)) return revision
  return revision > 1 && random.chance(0.5) ? revision - 1 : revision + 1
}

function reaction(random: Random, at: number): PreparedEvent {
  const campaign = random.pick(live)
  const type = random.pick([
    'campaign_impression',
    'campaign_impression',
    'campaign_exposure',
    'campaign_click',
    'campaign_dismiss',
  ] as const)
  return campaignEvent(
    type,
    {
      campaignId: random.chance(0.9) ? campaign.campaignId : campaignId(9),
      revision: staleOrLive(random, campaign.live.experimentRevision),
      arm: random.pick([variantId(1), variantId(2), 'holdout']),
      issuedAt: NOW - random.int(0, 40) * MINUTE,
      preview: random.chance(0.05),
      ...(type === 'campaign_dismiss' ? { reason: random.pick(['user', 'navigation'] as const) } : {}),
    },
    { at, sessionId: random.pick(sessions) },
  )
}

function randomEvents(random: Random, count: number, spread: number = 6 * DAY): PreparedEvent[] {
  return Array.from({ length: count }, () => {
    const at = NOW + 4 * MINUTE - random.int(0, spread)
    return random.chance(0.35) ? reaction(random, at) : fixServerEvent(plainEvent(random, at))
  })
}

function chain(batches: readonly (readonly PreparedEvent[])[], start: Profile | null = null): ApplyResult[] {
  const results: ApplyResult[] = []
  let profile = start
  for (const batch of batches) {
    const result = apply(profile, batch, options)
    results.push(result)
    const untouched = profile === null && result.profile.recentEventIds.length === 0
    profile = untouched ? null : result.profile
  }
  return results
}

describe('applyEvents: generated event streams', () => {
  it('changes nothing when a batch is replayed', () => {
    const random = seededRandom(4101)
    for (let round = 0; round < 120; round += 1) {
      const events = randomEvents(random, random.int(1, 50))
      const first = apply(null, events, options)
      if (first.profile.recentEventIds.length === 0) continue
      const replay = apply(first.profile, events, options)
      expect(replay.profile).toBe(first.profile)
      expect(replay.deltas).toEqual([])
      expect(replay.warnings).toEqual([])
      expect(replay.stored).toEqual([])
      const partial = apply(
        first.profile,
        random.shuffle(events).slice(0, random.int(0, events.length)),
        options,
      )
      expect(partial.profile).toBe(first.profile)
      expect(partial.deltas).toEqual([])
    }
  })

  it('gives the same profile, stored events and deltas for any split of a batch into two requests', () => {
    const random = seededRandom(4102)
    let corner = 0
    for (let round = 0; round < 200; round += 1) {
      const start = random.chance(0.5) ? null : apply(null, randomEvents(random, 5), options).profile
      const events = randomEvents(random, random.int(2, 50))
      const whole = apply(start, events, options)
      const cut = random.int(0, events.length)
      const [first, second] = chain([events.slice(0, cut), events.slice(cut)], start) as [
        ApplyResult,
        ApplyResult,
      ]
      expect([...first.stored, ...second.stored]).toEqual(whole.stored)
      expect(totals([...first.deltas, ...second.deltas])).toEqual(totals(whole.deltas))
      expect([...first.warnings, ...second.warnings]).toEqual(whole.warnings)
      const leftNoProfile =
        start === null && first.profile.recentEventIds.length === 0 && first.stored.length > 0
      if (!leftNoProfile) {
        expect(second.profile).toEqual(whole.profile)
        continue
      }
      corner += 1
      const unrecorded = first.stored.length
      expect({ ...second.profile, recentEventIds: [] }).toEqual({ ...whole.profile, recentEventIds: [] })
      expect(second.profile.recentEventIds).toEqual(whole.profile.recentEventIds.slice(unrecorded))
    }
    expect(corner).toBeGreaterThan(0)
  })

  it('gives the same result when the first request is retried before the second arrives', () => {
    const random = seededRandom(4103)
    for (let round = 0; round < 80; round += 1) {
      const events = randomEvents(random, random.int(2, 40))
      const cut = random.int(1, events.length)
      const whole = apply(null, events, options)
      const results = chain([events.slice(0, cut), events.slice(0, cut), events, events.slice(cut)])
      expect(results[3]?.profile).toEqual(whole.profile)
      const deltas = results.flatMap((result) => result.deltas)
      expect(totals(deltas)).toEqual(totals(whole.deltas))
    }
  })

  it('ends with the same counters for any order of events that share a calendar day', () => {
    const random = seededRandom(4104)
    for (let round = 0; round < 120; round += 1) {
      const count = random.int(2, 40)
      const events = Array.from({ length: count }, () =>
        fixServerEvent(plainEvent(random, NOW - random.int(0, 11 * HOUR))),
      )
      const reference = apply(null, events, options)
      for (let variation = 0; variation < 4; variation += 1) {
        const shuffled = apply(null, random.shuffle(events), options)
        expect(shuffled.profile.counters).toEqual(reference.profile.counters)
        expect(shuffled.profile.sessionCount).toBe(reference.profile.sessionCount)
        expect(shuffled.profile.firstSeenAt).toBe(reference.profile.firstSeenAt)
        expect(shuffled.profile.lastSeenAt).toBe(reference.profile.lastSeenAt)
        expect(totals(shuffled.deltas)).toEqual(totals(reference.deltas))
      }
      const days = new Set(reference.deltas.map((delta) => delta.day))
      expect(days.size).toBe(1)
    }
  })

  it('never moves a timestamp, a day key or a revision backwards', () => {
    const random = seededRandom(4105)
    for (let round = 0; round < 40; round += 1) {
      let profile = null as Profile | null
      let now = NOW - 20 * DAY
      for (let step = 0; step < 25; step += 1) {
        now += random.int(0, 2 * DAY)
        const shift = now - NOW
        const events = randomEvents(random, random.int(1, 12)).map((event) => {
          const occurredAt = new Date(Date.parse(event.occurredAt) + shift).toISOString()
          const moved: PreparedEvent = { ...event, occurredAt, timestamp: occurredAt }
          if (event.decision !== undefined) {
            moved.decision = { ...event.decision, issuedAt: event.decision.issuedAt + shift }
          }
          return moved
        })
        const before = profile
        const result = apply(before, events, { ...options, now })
        const after = result.profile
        if (before !== null) {
          expect(after.lastSeenAt >= before.lastSeenAt).toBe(true)
          expect(after.firstSeenAt <= before.firstSeenAt).toBe(true)
          expect(after.sessionCount).toBeGreaterThanOrEqual(before.sessionCount)
          if (before.previousSeenAt !== undefined) {
            expect((after.previousSeenAt ?? '') >= before.previousSeenAt).toBe(true)
          }
          for (const key of Object.keys(before.counters)) {
            const earlier = before.counters[key]
            const later = after.counters[key]
            if (earlier === undefined || later === undefined) continue
            expect(later.lastDay >= earlier.lastDay).toBe(true)
            expect(later.total).toBeGreaterThanOrEqual(earlier.total)
          }
          for (const id of Object.keys(before.campaigns)) {
            const earlier = before.campaigns[id]
            const later = after.campaigns[id]
            if (earlier === undefined || later === undefined) continue
            expect(later.revision).toBeGreaterThanOrEqual(earlier.revision)
            expect(later.impressions).toBeGreaterThanOrEqual(earlier.impressions)
            expect((later.dayKey ?? '') >= (earlier.dayKey ?? '')).toBe(true)
            expect((later.lastCadenceAt ?? '') >= (earlier.lastCadenceAt ?? '')).toBe(true)
            expect(later.converted || !earlier.converted).toBe(true)
            if (later.revision !== earlier.revision) continue
            expect(later.arm).toBe(earlier.arm)
            expect(later.exposedAt).toBe(earlier.exposedAt)
            expect(later.lastExposureAt >= earlier.lastExposureAt).toBe(true)
            expect(later.lastTokenIat).toBeGreaterThanOrEqual(earlier.lastTokenIat)
            expect(later.clicked || !earlier.clicked).toBe(true)
            if (earlier.convertedAt !== undefined) expect(later.convertedAt).toBe(earlier.convertedAt)
          }
        }
        profile = after.recentEventIds.length === 0 ? before : after
      }
      expect(profile).not.toBeNull()
    }
  })

  it('counts every applied campaign event once in the aggregates and in the state', () => {
    const random = seededRandom(4106)
    for (let round = 0; round < 80; round += 1) {
      const events = randomEvents(random, random.int(5, 50))
      const result = apply(null, events, options)
      const sums: Record<string, number> = {}
      for (const delta of result.deltas) {
        if (delta.kind !== 'campaign') continue
        for (const [field, amount] of Object.entries(delta.fields)) {
          sums[`${delta.campaignId}|${field}`] = (sums[`${delta.campaignId}|${field}`] ?? 0) + amount
        }
      }
      for (const campaign of live) {
        const id = campaign.campaignId
        const state = result.profile.campaigns[id]
        const applied = result.stored.filter(
          (event) => event.campaign?.campaignId === id && event.campaign.applied,
        )
        const of = (type: string): number => applied.filter((event) => event.type === type).length
        expect(sums[`${id}|exposures`] ?? 0).toBe(of('campaign_impression') + of('campaign_exposure'))
        expect(sums[`${id}|impressions`] ?? 0).toBe(of('campaign_impression'))
        expect(sums[`${id}|clicks`] ?? 0).toBe(of('campaign_click'))
        expect(sums[`${id}|clicks`] ?? 0).toBe(state?.clicks ?? 0)
        expect(sums[`${id}|exposedProfiles`] ?? 0).toBe(state === undefined ? 0 : 1)
        expect(sums[`${id}|clickedProfiles`] ?? 0).toBe(state?.clicked === true ? 1 : 0)
        expect(sums[`${id}|conversions`] ?? 0).toBe(state?.convertedAt === undefined ? 0 : 1)
        const userDismissals = applied.filter(
          (event) => event.type === 'campaign_dismiss' && event.campaign?.reason === 'user',
        ).length
        expect(sums[`${id}|dismissals`] ?? 0).toBe(userDismissals)
        expect(state?.dismissals ?? 0).toBe(userDismissals)
        for (const event of applied) expect(event.campaign?.arm).toBe(state?.arm)
      }
      expect(Object.keys(sums).some((key) => key.startsWith(campaignId(9)))).toBe(false)
      const previews = result.stored.filter((event) => event.preview === true)
      for (const event of previews) expect(event.campaign?.applied).toBe(false)
    }
  })
})
