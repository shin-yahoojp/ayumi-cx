import { formatTimestamp } from '@ayumi-cx/core'
import type { IngestResult } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { variantId } from '../storage/fixtures.js'
import { createTestApplication } from '../support/index.js'
import {
  armTotals,
  createVisitor,
  dailyCounters,
  publishCampaign,
  readJson,
  uniqueId,
} from '../support/ingestion.js'
import type { ErrorReply } from '../support/ingestion.js'

const DAY_MS = 86_400_000

function singleVariant(html = '<p>Hello</p>') {
  return {
    variants: [
      {
        id: variantId(1),
        name: 'Only',
        allocation: 10_000,
        enabled: true,
        content: {
          html,
          css: '',
          layout: {
            position: 'bottom-right' as const,
            backdrop: false,
            dismissOnBackdrop: false,
            closeButton: true,
          },
        },
      },
    ],
  }
}

describe('POST /v1/events: every event type', () => {
  it('applies a web session to the profile, the event store and the daily counters', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const events = [
      visitor.sessionStart(),
      visitor.event('page_view', {
        page: {
          url: 'https://shop.example.com/tea?utm_source=mail&secret=1#top',
          title: 'Tea',
          referrer: 'https://www.example.org/search?q=tea',
        },
      }),
      visitor.event('page_leave', {
        page: { url: 'https://shop.example.com/tea' },
        dwellMs: 1200,
        maxScrollPercent: 80,
      }),
      visitor.custom('add_to_cart', { sku: 'tea-1', quantity: 2, gift: false }),
      visitor.profileSet({ plan: 'pro', visits: 3 }),
    ]
    const sent = await visitor.send(events)
    expect(sent.status).toBe(200)
    expect(sent.body).toEqual({ accepted: 5, rejected: [], warnings: [] })

    const profile = await visitor.profile()
    expect(profile).toMatchObject({
      id: `v:${visitor.visitorId}`,
      kind: 'anonymous',
      properties: { plan: 'pro', visits: 3 },
      sessionCount: 1,
      platforms: ['web'],
    })
    expect(Object.keys(profile?.counters ?? {}).sort()).toEqual([
      'custom:add_to_cart',
      'page_leave',
      'page_view',
      'profile_set',
      'session_start',
    ])
    expect(profile?.recentEventIds).toHaveLength(5)

    const history = await visitor.history()
    expect(history.map((event) => event.type).sort()).toEqual([
      'custom',
      'page_leave',
      'page_view',
      'profile_set',
      'session_start',
    ])
    const view = history.find((event) => event.type === 'page_view')
    expect(view?.page).toEqual({
      url: 'https://shop.example.com/tea?utm_source=mail',
      path: '/tea',
      title: 'Tea',
      referrer: 'https://www.example.org/search',
    })
    expect(view).toMatchObject({ profileId: `v:${visitor.visitorId}`, platform: 'web', source: 'client' })
    const leave = history.find((event) => event.type === 'page_leave')
    expect(leave).toMatchObject({ dwellMs: 1200, maxScrollPercent: 80 })
    const custom = history.find((event) => event.type === 'custom')
    expect(custom).toMatchObject({
      name: 'add_to_cart',
      properties: { sku: 'tea-1', quantity: 2, gift: false },
    })
    expect(history.find((event) => event.type === 'profile_set')?.profile).toEqual({ plan: 'pro', visits: 3 })

    expect(await dailyCounters(test)).toEqual({
      activeProfiles: 1,
      newProfiles: 1,
      sessions: 1,
      'e:session_start': 1,
      'e:page_view': 1,
      'e:page_leave': 1,
      'e:custom:_other': 1,
      'e:profile_set': 1,
    })
  })

  it('applies the app event types of an iOS client', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test, { platform: 'ios' })
    const sent = await visitor.send(
      [
        visitor.sessionStart(),
        visitor.event('app_foreground'),
        visitor.screenView('Home'),
        visitor.event('screen_leave', { screen: { name: 'Home' }, dwellMs: 900 }),
        visitor.event('app_background'),
      ],
      {
        device: {
          locale: 'ja-JP',
          timezone: 'Asia/Tokyo',
          deviceType: 'mobile',
          appVersion: '2.1',
          osVersion: '27.2',
        },
      },
    )
    expect(sent.body).toEqual({ accepted: 5, rejected: [], warnings: [] })
    const profile = await visitor.profile()
    expect(profile?.platforms).toEqual(['ios'])
    expect(Object.keys(profile?.counters ?? {}).sort()).toEqual([
      'app_background',
      'app_foreground',
      'screen_leave',
      'screen_view',
      'session_start',
    ])
    const history = await visitor.history()
    expect(history).toHaveLength(5)
    expect(history.find((event) => event.type === 'screen_leave')).toMatchObject({
      screen: { name: 'Home' },
      dwellMs: 900,
      platform: 'ios',
      device: {
        locale: 'ja-JP',
        timezone: 'Asia/Tokyo',
        deviceType: 'mobile',
        appVersion: '2.1',
        osVersion: '27.2',
      },
    })
    expect(await dailyCounters(test)).toMatchObject({
      'e:app_foreground': 1,
      'e:app_background': 1,
      'e:screen_view': 1,
      'e:screen_leave': 1,
    })
  })

  it('applies the four campaign events of a decision to the profile and the campaign counters', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, singleVariant())
    const visitor = createVisitor(test)
    const decided = await visitor.decide([visitor.sessionStart(), visitor.pageView()])
    expect(decided.body.messages).toHaveLength(1)
    const token = decided.body.messages[0]?.token ?? ''
    test.clock.advance(1000)

    const sent = await visitor.send([
      visitor.event('campaign_impression', { token }),
      visitor.event('campaign_click', { token, label: 'cta' }),
      visitor.event('campaign_dismiss', { token, reason: 'user' }),
    ])
    expect(sent.body).toEqual({ accepted: 3, rejected: [], warnings: [] })

    const state = (await visitor.profile())?.campaigns[campaign.id]
    expect(state).toMatchObject({
      impressions: 1,
      clicks: 1,
      dismissals: 1,
      revision: 1,
      arm: variantId(1),
      clicked: true,
      sessionImpressions: 1,
      dayImpressions: 1,
    })
    expect(await armTotals(test, campaign.id, variantId(1))).toEqual({
      exposures: 1,
      impressions: 1,
      clicks: 1,
      dismissals: 1,
      exposedProfiles: 1,
      clickedProfiles: 1,
    })
    const history = await visitor.history()
    const click = history.find((event) => event.type === 'campaign_click')
    expect(click?.campaign).toEqual({
      campaignId: campaign.id,
      arm: variantId(1),
      revision: 1,
      label: 'cta',
      applied: true,
    })
    expect(JSON.stringify(history)).not.toContain(token)
  })

  it('counts a holdout exposure and a render error as exposures without an impression', async () => {
    const test = await createTestApplication()
    const holdout = await publishCampaign(test, 1, {
      variants: [{ ...singleVariant().variants[0]!, allocation: 0 }],
    })
    const shown = await publishCampaign(test, 2, { ...singleVariant(), coexistence: 'parallel' })
    const visitor = createVisitor(test)
    const decided = await visitor.decide([visitor.sessionStart()])
    const tokens = new Map(decided.body.messages.map((message) => [message.campaignId, message]))
    expect(tokens.get(holdout.id)?.variantId).toBeNull()
    test.clock.advance(1000)
    const sent = await visitor.send([
      visitor.event('campaign_exposure', { token: tokens.get(holdout.id)?.token }),
      visitor.event('campaign_exposure', { token: tokens.get(shown.id)?.token, renderError: 'occupied' }),
    ])
    expect(sent.body.accepted).toBe(2)
    const profile = await visitor.profile()
    expect(profile?.campaigns[holdout.id]).toMatchObject({ arm: 'holdout', impressions: 1 })
    expect(profile?.campaigns[shown.id]).toMatchObject({ arm: variantId(1), impressions: 0 })
    expect(await armTotals(test, holdout.id, 'holdout')).toEqual({ exposures: 1, exposedProfiles: 1 })
    expect(await armTotals(test, shown.id, variantId(1))).toEqual({ exposures: 1, exposedProfiles: 1 })
    const stored = (await visitor.history()).filter((event) => event.type === 'campaign_exposure')
    expect(stored.map((event) => event.campaign?.renderError).sort()).toEqual(['occupied', undefined])
  })
})

describe('POST /v1/events: per-event outcome', () => {
  it('reports every rejection reason and stores none of the rejected events', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const now = test.clock.now()
    const events = {
      invalid_event: visitor.event('page_view'),
      unknown_type: visitor.event('purchase_completed'),
      invalid_property: visitor.custom('signup', { nested: { a: 1 } }),
      reserved_name: visitor.custom('ayumi_internal'),
      too_old: visitor.event('session_start', { timestamp: formatTimestamp(now - 7 * DAY_MS - 1000) }),
      too_new: visitor.event('session_start', { timestamp: formatTimestamp(now + 6 * 60_000) }),
      invalid_token: visitor.event('campaign_impression', { token: 'not-a-token' }),
      invalid_proof: visitor.unprovenLink('user-1'),
      valid: visitor.custom('signup'),
    }
    const sent = await visitor.send(Object.values(events))
    expect(sent.status).toBe(200)
    expect(sent.body.accepted).toBe(1)
    expect(sent.body.warnings).toEqual([])
    expect(sent.body.rejected).toEqual([
      { id: events.invalid_event.id, reason: 'invalid_event' },
      { id: events.unknown_type.id, reason: 'invalid_event' },
      { id: events.invalid_property.id, reason: 'invalid_property' },
      { id: events.reserved_name.id, reason: 'reserved_name' },
      { id: events.too_old.id, reason: 'timestamp_out_of_range' },
      { id: events.too_new.id, reason: 'timestamp_out_of_range' },
      { id: events.invalid_token.id, reason: 'invalid_token' },
      { id: events.invalid_proof.id, reason: 'invalid_proof' },
    ])
    const history = await visitor.history()
    expect(history.map((event) => event.id)).toEqual([events.valid.id])
    expect((await visitor.profile())?.recentEventIds).toHaveLength(1)
  })

  it('writes nothing when every event of a new visitor is rejected', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    await test.deps.liveSet.get()
    await test.deps.repositories.installation.recordAccepted('web', '1.0.0')
    test.store.resetCalls()
    const sent = await visitor.send([visitor.event('page_view'), visitor.custom('ayumi_x')])
    expect(sent.body.accepted).toBe(0)
    expect(sent.body.rejected).toHaveLength(2)
    expect(test.store.writes()).toBe(0)
    expect(await visitor.profile()).toBeNull()
  })

  it('accepts events whose corrected time is exactly on the bounds and corrects a skewed client clock', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const now = test.clock.now()
    const skew = 3 * 3_600_000
    const sent = await visitor.send(
      [
        visitor.event('session_start', { timestamp: formatTimestamp(now + skew - 7 * DAY_MS) }),
        visitor.event('custom', { name: 'signup', timestamp: formatTimestamp(now + skew - 5000) }),
      ],
      { clientTime: formatTimestamp(now + skew) },
    )
    expect(sent.body).toEqual({ accepted: 2, rejected: [], warnings: [] })
    const signup = (await visitor.history()).find((event) => event.type === 'custom')
    expect(signup).toMatchObject({
      timestamp: formatTimestamp(now + skew - 5000),
      occurredAt: formatTimestamp(now - 5000),
      receivedAt: formatTimestamp(now),
    })
  })

  it('PRIV-05: warns about a personal-data property and drops it, and redacts free text', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const event = visitor.custom('signup', {
      email: 'person@example.com',
      note: 'write to person@example.com',
    })
    const profileEvent = visitor.profileSet({ email: 'person@example.com', plan: 'pro' })
    const sent = await visitor.send([event, profileEvent])
    expect(sent.body.accepted).toBe(2)
    expect(sent.body.warnings).toEqual([{ id: event.id, reason: 'pii_property' }])
    const stored = (await visitor.history()).find((entry) => entry.type === 'custom')
    expect(stored?.properties).toEqual({ note: 'write to [redacted:email]' })
    const profile = await visitor.profile()
    expect(profile?.properties.plan).toBe('pro')
    expect(profile?.properties.email).toEqual({ hashed: expect.stringMatching(/^k1\.[A-Za-z0-9_-]{43}$/) })
    expect(JSON.stringify(await visitor.history())).not.toContain('person@example.com')
  })

  it('warns when a client event touches a property that server ingestion owns', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    const key = test.apiKey(test.addApiKey())
    const server = await key.post('/v1/server/events', {
      events: [
        {
          id: uniqueId(),
          timestamp: formatTimestamp(test.clock.now()),
          type: 'profile_set',
          subject: { visitorId: visitor.visitorId },
          profile: { tier: 'gold' },
        },
      ],
    })
    expect(server.status).toBe(200)
    const attempt = visitor.profileSet({ tier: 'platinum', plan: 'pro' })
    const sent = await visitor.send([attempt])
    expect(sent.body).toEqual({
      accepted: 1,
      rejected: [],
      warnings: [{ id: attempt.id, reason: 'server_owned_property' }],
    })
    const profile = await visitor.profile()
    expect(profile?.properties).toEqual({ tier: 'gold', plan: 'pro' })
    expect(profile?.serverKeys).toEqual(['tier'])
  })

  it('accepts an empty profile_set from a client and from the server as a change of nothing', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.profileSet({ plan: 'pro' })])
    const before = await visitor.profile()
    const empty = visitor.profileSet({})
    const sent = await visitor.send([empty])
    expect(sent.status).toBe(200)
    expect(sent.body).toEqual({ accepted: 1, rejected: [], warnings: [] })
    const server = await test.apiKey(test.addApiKey()).post('/v1/server/events', {
      events: [
        {
          id: uniqueId(),
          timestamp: formatTimestamp(test.clock.now()),
          type: 'profile_set',
          subject: { visitorId: visitor.visitorId },
          profile: {},
        },
      ],
    })
    expect(server.status).toBe(200)
    expect(await server.json()).toEqual({ accepted: 1, rejected: [], warnings: [] })
    const after = await visitor.profile()
    expect(after?.properties).toEqual(before?.properties)
    expect(after?.serverKeys).toEqual([])
  })

  it('ignores unknown envelope and event fields', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const event = visitor.custom('signup', { plan: 'pro' })
    const sent = await visitor.send([{ ...event, futureField: { deep: [1, 2] } }], {
      futureEnvelopeField: 'x',
      another: { a: 1 },
    })
    expect(sent.body).toEqual({ accepted: 1, rejected: [], warnings: [] })
    const [stored] = await visitor.history()
    expect(stored).not.toHaveProperty('futureField')
    expect(stored?.properties).toEqual({ plan: 'pro' })
  })

  it.each([
    ['a string', 'tablet'],
    ['a list', [1, 2]],
    ['null', null],
    ['fields of the wrong type', { locale: 12, deviceType: 'tv', appVersion: 'x'.repeat(33) }],
  ])('treats a device that is %s as absent', async (_label, device) => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const sent = await visitor.send([visitor.sessionStart()], { device })
    expect(sent.status).toBe(200)
    expect(sent.body.accepted).toBe(1)
    const [stored] = await visitor.history()
    expect(stored?.device ?? {}).toEqual({})
  })

  it('keeps the valid fields of a partly invalid device', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()], {
      device: { locale: 'en-GB', deviceType: 'tv', osVersion: 7 },
    })
    const [stored] = await visitor.history()
    expect(stored?.device).toEqual({ locale: 'en-GB' })
  })
})

describe('POST /v1/events: envelope limits', () => {
  it.each([
    [0, 400],
    [1, 200],
    [50, 200],
    [51, 400],
  ])('answers a batch of %i events with %i', async (count, status) => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const events = Array.from({ length: count }, (_, index) => visitor.custom(`name_${String(index)}`))
    const sent = await visitor.send(events)
    expect(sent.status).toBe(status)
    if (status === 200) {
      expect(sent.body.accepted).toBe(count)
      expect(await visitor.history()).toHaveLength(count)
      expect((await visitor.profile())?.recentEventIds).toHaveLength(count)
    } else {
      expect((sent.body as unknown as ErrorReply).error.code).toBe('validation_failed')
      expect(await visitor.profile()).toBeNull()
    }
  })

  it.each([
    ['visitorId', { visitorId: 'short' }],
    ['clientTime', { clientTime: '2026-12-01 00:00:00' }],
    ['clientVersion', { clientVersion: 'one' }],
    ['events', { events: 'none' }],
    ['previewCode', { previewCode: 'abc' }],
  ])('answers 400 without echoing the value when %s is invalid', async (field, change) => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const response = await visitor.post('/v1/events', {
      ...visitor.envelope([visitor.sessionStart()]),
      ...change,
    })
    expect(response.status).toBe(400)
    const body = await readJson<ErrorReply>(response)
    expect(body.error.code).toBe('validation_failed')
    expect(body.error.details?.[0]?.path).toBe(field)
    expect(JSON.stringify(body)).not.toContain(String(Object.values(change)[0]))
    expect(test.store.writes()).toBe(0)
  })

  it('answers 413 for a body over 256 KiB and 200 for one just under it', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const big = await visitor.post('/v1/events', {
      ...visitor.envelope([visitor.sessionStart()]),
      padding: 'x'.repeat(256 * 1024),
    })
    expect(big.status).toBe(413)
    expect((await readJson<ErrorReply>(big)).error.code).toBe('payload_too_large')
    const fits = await visitor.post('/v1/events', {
      ...visitor.envelope([visitor.sessionStart()]),
      padding: 'x'.repeat(255 * 1024),
    })
    expect(fits.status).toBe(200)
    expect((await readJson<IngestResult>(fits)).accepted).toBe(1)
  })

  it('answers 415 for a media type other than text/plain and JSON, and 400 for a body that is not JSON', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const form = await visitor.post('/v1/events', visitor.envelope([visitor.sessionStart()]), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    expect(form.status).toBe(415)
    const asJson = await visitor.post('/v1/events', visitor.envelope([visitor.sessionStart()]), {
      headers: { 'Content-Type': 'application/json' },
    })
    expect(asJson.status).toBe(200)
    const broken = await test.request('/v1/events', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', Origin: 'https://shop.example.com' },
      body: '{"clientKey":',
    })
    expect(broken.status).toBe(400)
    expect((await readJson<ErrorReply>(broken)).error.code).toBe('invalid_json')
  })
})
