import { describe, expect, it } from 'vitest'
import {
  type LiveCampaign,
  type PreparedEvent,
  type Profile,
  type RuleGroup,
  applyEvents,
  buildDecisionTokenPayload,
  decide,
  mergeProfiles,
  prepareEvents,
  profileSchema,
  signDecisionToken,
  storedEventSchema,
  userKey,
} from '../../src/index.js'
import { campaignFields, context, dailyFields } from '../support/apply.js'
import {
  MINUTE,
  NOW,
  OTHER_SESSION_ID,
  SESSION_ID,
  TIMEZONE,
  VISITOR_ID,
  VISITOR_PROFILE_ID,
  campaignId,
  eventId,
  iso,
  liveCampaign,
  makeVariant,
  variantId,
} from '../support/builders.js'
import { clientInput, proof, serverInput, testKeys } from '../support/keys.js'

const CAMPAIGN = campaignId(1)
const page = { kind: 'page', page: { url: 'https://shop.example.com/' } } as const

function clientEvent(index: number, at: number, fields: Record<string, unknown>): Record<string, unknown> {
  return { id: eventId(index), timestamp: iso(at), sessionId: SESSION_ID, ...fields }
}

async function ingest(
  profile: Profile | null,
  events: readonly unknown[],
  live: readonly LiveCampaign[],
  now: number,
  profileId: string = VISITOR_PROFILE_ID,
): Promise<{ profile: Profile; prepared: PreparedEvent[]; result: ReturnType<typeof applyEvents> }> {
  const outcome = await prepareEvents(await clientInput(events, { now, origin: { clientTime: iso(now) } }))
  const result = applyEvents(profile, outcome.prepared, context({ profileId, live, now }))
  expect(profileSchema.safeParse(result.profile).success).toBe(true)
  for (const stored of result.stored) expect(storedEventSchema.safeParse(stored).success).toBe(true)
  return { profile: result.profile, prepared: outcome.prepared, result }
}

async function decideFor(profile: Profile, live: readonly LiveCampaign[], now: number, sessionId: string) {
  const keys = await testKeys()
  return decide({
    profile,
    live,
    platform: 'web',
    location: page,
    sessionId,
    now,
    timezone: TIMEZONE,
    assignKey: keys.derived.assign,
  })
}

describe('prepare, apply and decide together', () => {
  it('delivers, records the reported impression, respects the frequency and attributes the goal', async () => {
    const keys = await testKeys()
    const live = [
      liveCampaign({
        definition: {
          variants: [makeVariant(1, { allocation: 10_000 })],
          frequency: { stopAfterConversion: true, maxImpressionsPerSession: 1 },
          goal: { event: { type: 'custom', name: 'order_completed' }, window: 'session' },
        },
      }),
    ]
    const first = await ingest(
      null,
      [
        clientEvent(1, NOW, { type: 'session_start' }),
        clientEvent(2, NOW, { type: 'page_view', page: page.page }),
      ],
      live,
      NOW,
    )
    expect(dailyFields(first.result.deltas, '20261201')).toMatchObject({ newProfiles: 1, sessions: 1 })
    const decision = await decideFor(first.profile, live, NOW, SESSION_ID)
    expect(decision.selected).toEqual([
      { campaignId: CAMPAIGN, revision: 1, arm: variantId(1), variant: live[0]?.definition.variants[0] },
    ])
    const selected = decision.selected[0]
    if (selected === undefined) throw new Error('nothing was selected')
    const token = await signDecisionToken(
      keys.tokenKey,
      await buildDecisionTokenPayload({
        campaignId: selected.campaignId,
        variantId: selected.variant?.id ?? null,
        revision: selected.revision,
        visitorId: VISITOR_ID,
        issuedAt: NOW,
      }),
    )
    const later = NOW + MINUTE
    const impression = await ingest(
      first.profile,
      [clientEvent(3, later, { type: 'campaign_impression', token })],
      live,
      later,
    )
    expect(campaignFields(impression.result.deltas, CAMPAIGN, variantId(1))).toEqual({
      exposures: 1,
      impressions: 1,
      exposedProfiles: 1,
    })
    expect(impression.result.stored[0]?.campaign).toEqual({
      campaignId: CAMPAIGN,
      arm: variantId(1),
      revision: 1,
      applied: true,
    })
    expect(JSON.stringify(impression.result)).not.toContain(token)

    const sameSession = await decideFor(impression.profile, live, later, SESSION_ID)
    expect(sameSession.selected).toEqual([])
    expect(sameSession.skipped).toEqual([
      { campaignId: CAMPAIGN, reason: 'frequency', detail: 'maxImpressionsPerSession' },
    ])
    const nextSession = await decideFor(impression.profile, live, later, OTHER_SESSION_ID)
    expect(nextSession.selected[0]?.arm).toBe(variantId(1))

    const replay = await ingest(
      impression.profile,
      [clientEvent(4, later, { type: 'campaign_impression', token })],
      live,
      later,
    )
    expect(replay.result.deltas).toEqual([])
    expect(replay.result.stored[0]?.campaign?.applied).toBe(false)
    expect(replay.profile.campaigns[CAMPAIGN]?.impressions).toBe(1)

    const order = await ingest(
      replay.profile,
      [clientEvent(5, later + MINUTE, { type: 'custom', name: 'order_completed', properties: { items: 2 } })],
      live,
      later + MINUTE,
    )
    expect(campaignFields(order.result.deltas, CAMPAIGN, variantId(1))).toEqual({ conversions: 1 })
    const afterConversion = await decideFor(order.profile, live, later + 2 * MINUTE, OTHER_SESSION_ID)
    expect(afterConversion.skipped).toEqual([
      { campaignId: CAMPAIGN, reason: 'frequency', detail: 'stopAfterConversion' },
    ])
  })

  it('lets another profile influence a decision only through a link with a valid proof', async () => {
    const keys = await testKeys()
    const key = await userKey(keys.derived, 'user-123')
    const userProfileId = `u:${key}`
    const gold: RuleGroup = {
      kind: 'group',
      op: 'and',
      children: [{ kind: 'profile', key: 'tier', operator: 'eq', value: 'gold' }],
    }
    const base = liveCampaign().definition.targeting
    const live = [
      liveCampaign({
        definition: {
          variants: [makeVariant(1, { allocation: 10_000 })],
          targeting: { ...base, rule: gold },
        },
      }),
    ]
    const server = await prepareEvents(
      await serverInput([
        {
          id: 'crm-0000000000000001',
          timestamp: iso(NOW - MINUTE),
          type: 'profile_set',
          subject: { userId: 'user-123' },
          profile: { tier: 'gold' },
        },
      ]),
    )
    expect(server.prepared[0]?.subject).toEqual({ userKey: key })
    const user = applyEvents(null, server.prepared, context({ profileId: userProfileId })).profile
    expect(user.serverKeys).toEqual(['tier'])
    expect((await decideFor(user, live, NOW, SESSION_ID)).selected).toHaveLength(1)

    const visitor = await ingest(null, [clientEvent(1, NOW, { type: 'session_start' })], live, NOW)
    const attempts: Record<string, unknown>[] = [
      { type: 'user_link', userId: 'user-123' },
      { type: 'user_link', userId: 'user-123', proof: await proof({ userId: 'user-124' }) },
      { type: 'user_link', userId: 'user-123', proof: await proof({ expiry: Math.floor(NOW / 1000) - 1 }) },
      { type: 'user_link', userId: 'user-123', profile: { tier: 'gold' } },
    ]
    const forged = await ingest(
      visitor.profile,
      [
        ...attempts.map((attempt, index) => clientEvent(10 + index, NOW, attempt)),
        clientEvent(20, NOW, { type: 'profile_set', profile: { plan: 'free' } }),
      ],
      live,
      NOW,
    )
    expect(forged.prepared.map((event) => event.type)).toEqual(['profile_set'])
    expect(forged.prepared.some((event) => event.link !== undefined)).toBe(false)
    expect(forged.profile.id).toBe(VISITOR_PROFILE_ID)
    expect(forged.profile.properties).toEqual({ plan: 'free' })
    const refused = await decideFor(forged.profile, live, NOW, SESSION_ID)
    expect(refused.selected).toEqual([])
    expect(refused.skipped).toEqual([{ campaignId: CAMPAIGN, reason: 'rule' }])

    const proven = await prepareEvents(
      await clientInput([
        clientEvent(30, NOW, {
          type: 'user_link',
          userId: 'user-123',
          proof: await proof(),
          profile: { tier: 'basic' },
        }),
      ]),
    )
    const link = proven.prepared[0]
    expect(link?.link).toEqual({ userKey: key })
    const merged = mergeProfiles(user, forged.profile, {
      profileId: userProfileId,
      visitorId: VISITOR_ID,
      now: NOW,
      live,
    })
    const linked = applyEvents(merged, proven.prepared, context({ profileId: userProfileId, live }))
    expect(linked.profile.id).toBe(userProfileId)
    expect(linked.profile.mergedVisitors).toEqual([VISITOR_ID])
    expect(linked.profile.properties).toEqual({ tier: 'gold', plan: 'free' })
    expect(linked.warnings).toEqual([{ id: eventId(30), reason: 'server_owned_property' }])
    expect(linked.stored[0]).toMatchObject({
      type: 'user_link',
      profileId: userProfileId,
      visitorId: VISITOR_ID,
    })
    expect((await decideFor(linked.profile, live, NOW, SESSION_ID)).selected).toHaveLength(1)
  })
})
