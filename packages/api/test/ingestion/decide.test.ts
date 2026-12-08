import { decideResponseSchema, formatTimestamp } from '@ayumi-cx/core'
import type { AppContent, Definition, Message, RuleGroup, WebContent } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { createMemoryStore } from '../../src/drivers/memory.js'
import { createDecision, MAX_RESPONSE_CONTENT_BYTES } from '../../src/modules/ingestion/decide.js'
import { createPreparer } from '../../src/modules/ingestion/prepare.js'
import { acceptsGzip } from '../../src/modules/ingestion/public.js'
import { campaignId, segmentId, variantId } from '../storage/fixtures.js'
import { TEST_SECRET_VALUES, createFakeClock, createTestApplication, testSecret } from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import {
  armTotals,
  createVisitor,
  pauseCampaign,
  publishCampaign,
  readJson,
  submitPausedCampaign,
} from '../support/ingestion.js'
import type { ErrorReply, TestVisitor } from '../support/ingestion.js'
import { onlyHoldout, onlyVariant, targetingOf, variantOf } from './fixtures.js'

const HOUR_MS = 3_600_000

function ids(messages: readonly Message[]): string[] {
  return messages.map((message) => message.campaignId)
}

function web(message: Message | undefined): WebContent {
  return message?.content as WebContent
}

function rule(...children: RuleGroup['children']): RuleGroup {
  return { kind: 'group', op: 'and', children }
}

async function expose(
  test: TestApplication,
  visitor: TestVisitor,
  type = 'campaign_impression',
): Promise<string> {
  const decided = await visitor.decide([])
  const token = decided.body.messages[0]?.token ?? ''
  expect(token).not.toBe('')
  test.clock.advance(1000)
  const sent = await visitor.send([visitor.event(type, { token })])
  expect(sent.body.accepted).toBe(1)
  return token
}

async function delivered(visitor: TestVisitor, fields = {}): Promise<number> {
  return (await visitor.decide([], fields)).body.messages.length
}

const SCRIPT_SCHEME = ['java', 'script:'].join('')

describe('POST /v1/decide: request and response', () => {
  it('returns a message that satisfies the response schema, with a web surface', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, {
      ...onlyVariant('<p style="color:#123456">Hello <a href="https://shop.example.com/sale">sale</a></p>'),
      trigger: { type: 'dwell', seconds: 5 },
      coexistence: 'parallel',
    })
    const visitor = createVisitor(test)
    const decided = await visitor.decide([visitor.sessionStart(), visitor.pageView()])
    expect(decided.status).toBe(200)
    expect(decideResponseSchema.safeParse(decided.body).success).toBe(true)
    expect(decided.body).toMatchObject({ accepted: 2, rejected: [], warnings: [] })
    const [message] = decided.body.messages
    expect(message).toMatchObject({
      campaignId: campaign.id,
      variantId: variantId(1),
      coexistence: 'parallel',
      trigger: { type: 'dwell', seconds: 5 },
      layout: { position: 'bottom-right', backdrop: false, dismissOnBackdrop: false, closeButton: true },
    })
    expect(message).not.toHaveProperty('system')
    expect(Object.keys(web(message)).sort()).toEqual(['css', 'frame', 'frameCss', 'html'])
    expect(web(message).html).toContain('Hello')
    expect(web(message).html).not.toContain('style=')
    expect(web(message).frame).toContain('ayumi-root')
    expect(message?.token.split('.')).toHaveLength(2)
    expect(decided.response.headers.get('Cache-Control')).toBe('no-store')
    expect(decided.response.headers.get('X-Request-Id')).toMatch(/^req_/)
    expect(decided.response.headers.get('Access-Control-Allow-Origin')).toBe('https://shop.example.com')
  })

  it('returns the app surface for an app platform', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, {
      ...onlyVariant('<p>Hello <a href="https://shop.example.com/sale">sale</a></p>'),
      targeting: targetingOf({ platforms: ['ios', 'android'] }),
    })
    for (const platform of ['ios', 'android'] as const) {
      const visitor = createVisitor(test, { platform })
      const decided = await visitor.decide([visitor.sessionStart(), visitor.screenView('Home')])
      const content = decided.body.messages[0]?.content as AppContent
      expect(Object.keys(content).sort()).toEqual(['document', 'links'])
      expect(content.document).toContain('<!DOCTYPE html>')
      expect(content.document).toContain('Content-Security-Policy')
      expect(content.links).toEqual(['https://shop.example.com/sale'])
    }
    const webVisitor = createVisitor(test)
    expect(await delivered(webVisitor)).toBe(0)
  })

  it('returns the holdout with a token and neither layout nor content', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, {
      ...onlyHoldout(),
      trigger: { type: 'scroll', percent: 50 },
    })
    const visitor = createVisitor(test)
    const decided = await visitor.decide([])
    expect(decided.body.messages).toEqual([
      {
        campaignId: campaign.id,
        variantId: null,
        token: expect.stringMatching(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/),
        coexistence: 'exclusive',
        trigger: { type: 'scroll', percent: 50 },
        layout: null,
        content: null,
      },
    ])
  })

  it('ingests the events of the request before deciding (read-your-writes)', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, {
      ...onlyVariant('<p>Thanks {{ profile.plan }}</p>'),
      targeting: targetingOf({
        rule: rule(
          { kind: 'event_count', event: { type: 'custom', name: 'signup' }, operator: 'gte', value: 1 },
          { kind: 'profile', key: 'plan', operator: 'eq', value: 'pro' },
        ),
      }),
    })
    const visitor = createVisitor(test)
    expect(await delivered(visitor)).toBe(0)
    const decided = await visitor.decide([
      visitor.sessionStart(),
      visitor.pageView(),
      visitor.custom('signup'),
      visitor.profileSet({ plan: 'pro' }),
    ])
    expect(decided.body.accepted).toBe(4)
    expect(decided.body.messages).toHaveLength(1)
    expect(web(decided.body.messages[0]).html).toContain('Thanks pro')
    expect(await visitor.history()).toHaveLength(4)
    expect((await visitor.profile())?.counters['custom:signup']?.total).toBe(1)
  })

  it('reports rejected events and still decides', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, onlyVariant())
    const visitor = createVisitor(test)
    const bad = visitor.custom('ayumi_reserved')
    const decided = await visitor.decide([visitor.sessionStart(), bad])
    expect(decided.body.accepted).toBe(1)
    expect(decided.body.rejected).toEqual([{ id: bad.id, reason: 'reserved_name' }])
    expect(decided.body.messages).toHaveLength(1)
  })

  it.each([
    ['sessionId', { sessionId: undefined }],
    ['sessionId', { sessionId: 'x' }],
    ['location', { location: undefined }],
    ['location', { location: { kind: 'place', name: 'x' } }],
    ['location', { location: { kind: 'page', page: { url: `${SCRIPT_SCHEME}alert(1)` } } }],
    ['events', { events: Array.from({ length: 51 }, () => ({})) }],
  ])('answers 400 when %s is invalid', async (field, change) => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const decided = await visitor.decide([], change)
    expect(decided.status).toBe(400)
    const body = decided.body as unknown as ErrorReply
    expect(body.error.code).toBe('validation_failed')
    expect(body.error.details?.[0]?.path.startsWith(field)).toBe(true)
    expect(test.store.writes()).toBe(0)
  })

  it('accepts 50 events and none', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const events = Array.from({ length: 50 }, (_, index) => visitor.custom(`e${String(index)}`))
    expect((await visitor.decide(events)).body.accepted).toBe(50)
    expect((await visitor.decide([])).body).toEqual({ accepted: 0, rejected: [], warnings: [], messages: [] })
  })
})

describe('POST /v1/decide: targeting and schedule', () => {
  it('delivers by platform, audience and device type', async () => {
    const test = await createTestApplication()
    const anonymous = await publishCampaign(test, 1, {
      ...onlyVariant(),
      coexistence: 'parallel',
      targeting: targetingOf({ audience: 'anonymous' }),
    })
    const identified = await publishCampaign(test, 2, {
      ...onlyVariant(),
      coexistence: 'parallel',
      targeting: targetingOf({ audience: 'identified' }),
    })
    const tablets = await publishCampaign(test, 3, {
      ...onlyVariant(),
      coexistence: 'parallel',
      targeting: targetingOf({ deviceTypes: ['tablet'] }),
    })
    const visitor = createVisitor(test)
    expect(ids((await visitor.decide([visitor.sessionStart()])).body.messages)).toEqual([anonymous.id])
    expect(ids((await visitor.decide([], { device: { deviceType: 'tablet' } })).body.messages)).toEqual([
      anonymous.id,
      tablets.id,
    ])
    const linked = await visitor.decide([await visitor.userLink('user-1')], {
      device: { deviceType: 'desktop' },
    })
    expect(ids(linked.body.messages)).toEqual([identified.id])
  })

  it('matches page rules against the cleaned URL, never against what hygiene removes', async () => {
    const test = await createTestApplication()
    const byPath = await publishCampaign(test, 1, {
      ...onlyVariant(),
      coexistence: 'parallel',
      targeting: targetingOf({
        pages: { include: [{ field: 'path', operator: 'starts_with', value: '/products/' }], exclude: [] },
      }),
    })
    const bySecret = await publishCampaign(test, 2, {
      ...onlyVariant(),
      coexistence: 'parallel',
      targeting: targetingOf({
        pages: { include: [{ field: 'url', operator: 'contains', value: 'session=' }], exclude: [] },
      }),
    })
    const byCampaignTag = await publishCampaign(test, 3, {
      ...onlyVariant(),
      coexistence: 'parallel',
      targeting: targetingOf({
        pages: { include: [{ field: 'url', operator: 'contains', value: 'utm_source=mail' }], exclude: [] },
      }),
    })
    const visitor = createVisitor(test)
    const at = (url: string) => visitor.decide([], { location: { kind: 'page', page: { url } } })
    expect(
      ids((await at('https://shop.example.com/products/tea?session=abc&utm_source=mail#x')).body.messages),
    ).toEqual([byPath.id, byCampaignTag.id])
    expect(ids((await at('https://shop.example.com/cart?session=abc')).body.messages)).toEqual([])
    expect(bySecret.status).toBe('published')
  })

  it('applies the path patterns of the operator to the location', async () => {
    const test = await createTestApplication({ environment: { AYUMI_URL_PATH_REDACT: '/orders/*' } })
    const campaign = await publishCampaign(test, 1, {
      ...onlyVariant(),
      targeting: targetingOf({
        pages: { include: [{ field: 'path', operator: 'equals', value: '/orders/*' }], exclude: [] },
      }),
    })
    const visitor = createVisitor(test)
    const decided = await visitor.decide([], {
      location: { kind: 'page', page: { url: 'https://shop.example.com/orders/1234' } },
    })
    expect(ids(decided.body.messages)).toEqual([campaign.id])
  })

  it('matches screens for app platforms', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, {
      ...onlyVariant(),
      targeting: targetingOf({
        platforms: ['ios'],
        screens: { include: [{ field: 'screen', operator: 'equals', value: 'Checkout' }], exclude: [] },
      }),
    })
    const visitor = createVisitor(test, { platform: 'ios' })
    const at = (name: string) => visitor.decide([], { location: { kind: 'screen', screen: { name } } })
    expect(ids((await at('Checkout')).body.messages)).toEqual([campaign.id])
    expect(ids((await at('Home')).body.messages)).toEqual([])
  })

  it('uses the segment rules frozen in the live snapshot', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(
      test,
      1,
      {
        ...onlyVariant(),
        targeting: targetingOf({
          segments: { include: [segmentId(1)], includeMode: 'all', exclude: [segmentId(2)] },
        }),
      },
      {},
      {
        [segmentId(1)]: rule({ kind: 'profile', key: 'plan', operator: 'eq', value: 'pro' }),
        [segmentId(2)]: rule({ kind: 'profile', key: 'churned', operator: 'eq', value: true }),
      },
    )
    const visitor = createVisitor(test)
    expect(await delivered(visitor)).toBe(0)
    expect(ids((await visitor.decide([visitor.profileSet({ plan: 'pro' })])).body.messages)).toEqual([
      campaign.id,
    ])
    expect(ids((await visitor.decide([visitor.profileSet({ churned: true })])).body.messages)).toEqual([])
  })

  it('delivers only inside the schedule', async () => {
    const test = await createTestApplication()
    const now = test.clock.now()
    await publishCampaign(test, 1, {
      ...onlyVariant(),
      schedule: { startAt: formatTimestamp(now + HOUR_MS), endAt: formatTimestamp(now + 2 * HOUR_MS) },
    })
    const visitor = createVisitor(test)
    expect(await delivered(visitor)).toBe(0)
    test.clock.advance(HOUR_MS + 1000)
    expect(await delivered(visitor)).toBe(1)
    test.clock.advance(HOUR_MS)
    expect(await delivered(visitor)).toBe(0)
  })

  it('delivers only published campaigns, and stops at once on the instance that paused one', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, onlyVariant())
    const visitor = createVisitor(test)
    expect(await delivered(visitor)).toBe(1)
    await pauseCampaign(test, campaign.id)
    expect(await delivered(visitor)).toBe(0)
  })
})

describe('POST /v1/decide: frequency', () => {
  async function campaignWith(frequency: Partial<Definition['frequency']>, more: Partial<Definition> = {}) {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, {
      ...onlyVariant(),
      frequency: { stopAfterConversion: true, ...frequency },
      ...more,
    })
    return { test, campaign, visitor: createVisitor(test) }
  }

  it('stops after the lifetime number of impressions', async () => {
    const { test, visitor } = await campaignWith({ maxImpressionsTotal: 2 })
    await visitor.send([visitor.sessionStart()])
    await expose(test, visitor)
    expect(await delivered(visitor)).toBe(1)
    await expose(test, visitor)
    expect(await delivered(visitor)).toBe(0)
  })

  it('counts impressions per session against the session of the request', async () => {
    const { test, visitor } = await campaignWith({ maxImpressionsPerSession: 1 })
    await visitor.send([visitor.sessionStart()])
    await expose(test, visitor)
    expect(await delivered(visitor)).toBe(0)
    visitor.sessionId = 'dddddddd-0000-4000-8000-000000000001'
    expect(await delivered(visitor)).toBe(1)
    await expose(test, visitor)
    expect(await delivered(visitor)).toBe(0)
  })

  it('counts impressions per calendar day of the reporting time zone', async () => {
    const { test, visitor } = await campaignWith({ maxImpressionsPerDay: 1 })
    await visitor.send([visitor.sessionStart()])
    await expose(test, visitor)
    expect(await delivered(visitor)).toBe(0)
    test.clock.advance(24 * HOUR_MS)
    expect(await delivered(visitor)).toBe(1)
  })

  it('waits for the minimum interval between impressions', async () => {
    const { test, visitor } = await campaignWith({ minIntervalSeconds: 600 })
    await visitor.send([visitor.sessionStart()])
    await expose(test, visitor)
    test.clock.advance(590_000)
    expect(await delivered(visitor)).toBe(0)
    test.clock.advance(20_000)
    expect(await delivered(visitor)).toBe(1)
  })

  it('stops after clicks and after dismissals by the user', async () => {
    const clicks = await campaignWith({ stopAfterClicks: 1 })
    await clicks.visitor.send([clicks.visitor.sessionStart()])
    const clickToken = await expose(clicks.test, clicks.visitor)
    expect(await delivered(clicks.visitor)).toBe(1)
    await clicks.visitor.send([clicks.visitor.event('campaign_click', { token: clickToken })])
    expect(await delivered(clicks.visitor)).toBe(0)

    const dismissals = await campaignWith({ stopAfterDismissals: 1 })
    await dismissals.visitor.send([dismissals.visitor.sessionStart()])
    const token = await expose(dismissals.test, dismissals.visitor)
    await dismissals.visitor.send([
      dismissals.visitor.event('campaign_dismiss', { token, reason: 'navigation' }),
    ])
    expect(await delivered(dismissals.visitor)).toBe(1)
    await dismissals.visitor.send([dismissals.visitor.event('campaign_dismiss', { token, reason: 'user' })])
    expect(await delivered(dismissals.visitor)).toBe(0)
  })

  it('stops after a conversion and counts it once', async () => {
    const goal = { event: { type: 'custom' as const, name: 'purchase' }, window: '7d' as const }
    const { test, campaign, visitor } = await campaignWith({}, { goal })
    await visitor.send([visitor.sessionStart()])
    await expose(test, visitor)
    test.clock.advance(1000)
    await visitor.send([visitor.custom('purchase'), visitor.custom('purchase')])
    expect((await visitor.profile())?.campaigns[campaign.id]).toMatchObject({ converted: true })
    expect((await armTotals(test, campaign.id, variantId(1))).conversions).toBe(1)
    expect(await delivered(visitor)).toBe(0)
  })

  it('advances the cadence of the holdout like that of a variant', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, {
      ...onlyHoldout(),
      frequency: { stopAfterConversion: true, maxImpressionsTotal: 1 },
    })
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    await expose(test, visitor, 'campaign_exposure')
    expect(await delivered(visitor)).toBe(0)
  })
})

describe('POST /v1/decide: arms, priority and budget', () => {
  it('keeps a profile in its arm and spreads visitors over the arms and the holdout', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, {
      variants: [
        variantOf(1, '<p>One</p>', { allocation: 4000 }),
        variantOf(2, '<p>Two</p>', { allocation: 4000 }),
      ],
    })
    const seen = new Set<string>()
    for (let index = 0; index < 40; index += 1) {
      const visitor = createVisitor(test, { address: `198.51.100.${String(index + 1)}` })
      const first = (await visitor.decide([visitor.sessionStart()])).body.messages[0]
      const arm = first?.variantId ?? 'holdout'
      seen.add(arm)
      test.clock.advance(1000)
      await visitor.send([
        visitor.event(first?.variantId === null ? 'campaign_exposure' : 'campaign_impression', {
          token: first?.token,
        }),
      ])
      for (let repeat = 0; repeat < 3; repeat += 1) {
        const again = (await visitor.decide([])).body.messages[0]
        expect(again?.variantId ?? 'holdout').toBe(arm)
      }
      expect((await visitor.profile())?.campaigns[campaignId(1)]?.arm).toBe(arm)
    }
    expect([...seen].sort()).toEqual(['holdout', variantId(1), variantId(2)].sort())
  })

  it('lists campaigns by priority, then id, and stops at ten', async () => {
    const test = await createTestApplication()
    const priorities = [500, 900, 100, 500, 700, 300, 800, 200, 600, 400, 950, 50]
    for (const [index, priority] of priorities.entries()) {
      await publishCampaign(test, index + 1, { ...onlyVariant(), priority, coexistence: 'parallel' })
    }
    const visitor = createVisitor(test)
    const decided = await visitor.decide([])
    expect(ids(decided.body.messages)).toEqual(
      [11, 2, 7, 5, 9, 1, 4, 10, 6, 8].map((index) => campaignId(index)),
    )
  })

  it('leaves out the campaigns whose content would exceed 256 KiB in total', async () => {
    const test = await createTestApplication()
    const filler = `<p>${'tea '.repeat(14_000)}</p>`
    for (let index = 1; index <= 6; index += 1) {
      await publishCampaign(test, index, {
        ...onlyVariant(filler),
        priority: 1000 - index,
        coexistence: 'parallel',
      })
    }
    await publishCampaign(test, 7, { ...onlyVariant('<p>small</p>'), priority: 1, coexistence: 'parallel' })
    const visitor = createVisitor(test)
    const decided = await visitor.decide([])
    const sizes = decided.body.messages.map((message) => Buffer.byteLength(JSON.stringify(message.content)))
    const total = sizes.reduce((sum, size) => sum + size, 0)
    expect(sizes[0]).toBeGreaterThan(56_000)
    expect(total).toBeLessThanOrEqual(MAX_RESPONSE_CONTENT_BYTES)
    expect(total + (sizes[0] ?? 0)).toBeGreaterThan(MAX_RESPONSE_CONTENT_BYTES)
    expect(ids(decided.body.messages)).toEqual([1, 2, 3, 4, 7].map((index) => campaignId(index)))
  })

  it('skips only the campaign whose content cannot be rendered', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, { ...onlyVariant(), priority: 900, coexistence: 'parallel' })
    const healthy = await publishCampaign(test, 2, {
      ...onlyVariant(),
      priority: 100,
      coexistence: 'parallel',
    })
    const liveSet = await test.deps.liveSet.get()
    const compiled = new Map(liveSet.compiled)
    compiled.set(campaignId(1), new Map())
    const decision = createDecision({ ...test.deps, preparer: createPreparer(test.deps) })
    const visitor = createVisitor(test)
    const messages = await decision.messages({
      request: {
        clientKey: 'unused',
        visitorId: visitor.visitorId,
        platform: 'web',
        clientVersion: '1.0.0',
        clientTime: formatTimestamp(test.clock.now()),
        events: [],
        sessionId: visitor.sessionId,
        location: { kind: 'page', page: { url: 'https://shop.example.com/' } },
      },
      platform: 'web',
      profileId: `v:${visitor.visitorId}`,
      profile: null,
      liveSet: { ...liveSet, compiled },
      now: test.clock.now(),
    })
    expect(ids(messages)).toEqual([healthy.id])
  })
})

describe('POST /v1/decide: template variables', () => {
  it('renders present values, uses defaults and skips a campaign whose variable is missing', async () => {
    const test = await createTestApplication()
    const required = await publishCampaign(test, 1, {
      ...onlyVariant(
        '<p title="{{ profile.plan }}">Plan {{ profile.plan }}, visits {{ profile.visits }}</p>',
      ),
      priority: 900,
      coexistence: 'parallel',
    })
    const optional = await publishCampaign(test, 2, {
      ...onlyVariant('<p>Hello {{ profile.favorite | default: "friend" }}</p>'),
      priority: 100,
      coexistence: 'parallel',
    })
    const visitor = createVisitor(test)
    const without = await visitor.decide([visitor.sessionStart()])
    expect(ids(without.body.messages)).toEqual([optional.id])
    expect(web(without.body.messages[0]).html).toContain('Hello friend')

    const withValues = await visitor.decide([
      visitor.profileSet({ plan: '<b>pro</b>', visits: 3, favorite: 'Aoi' }),
    ])
    expect(ids(withValues.body.messages)).toEqual([required.id, optional.id])
    const html = web(withValues.body.messages[0]).html
    expect(html).toContain('Plan &lt;b&gt;pro&lt;/b&gt;, visits 3')
    expect(html).not.toContain('<b>pro</b>')
    expect(web(withValues.body.messages[1]).html).toContain('Hello Aoi')
  })

  it('treats a pseudonymized property as missing', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, onlyVariant('<p>Mail {{ profile.email }}</p>'))
    const visitor = createVisitor(test)
    const decided = await visitor.decide([visitor.profileSet({ email: 'person@example.com' })])
    expect(decided.body.messages).toEqual([])
    expect(JSON.stringify(decided.body)).not.toContain('k1.')
  })

  it('skips the holdout as well when a variant needs a missing variable', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, {
      variants: [variantOf(1, '<p>{{ profile.plan }}</p>', { allocation: 0 })],
    })
    const visitor = createVisitor(test)
    expect(await delivered(visitor)).toBe(0)
    expect(
      (await visitor.decide([visitor.profileSet({ plan: 'pro' })])).body.messages[0]?.variantId,
    ).toBeNull()
  })
})

describe('POST /v1/decide: compression', () => {
  async function decideWith(acceptEncoding: string | null, withCampaign = true) {
    const test = await createTestApplication()
    if (withCampaign) await publishCampaign(test, 1, onlyVariant())
    const visitor = createVisitor(test)
    const body = visitor.envelope([], {
      sessionId: visitor.sessionId,
      location: { kind: 'page', page: { url: 'https://shop.example.com/' } },
    })
    const headers: Record<string, string> =
      acceptEncoding === null ? {} : { 'Accept-Encoding': acceptEncoding }
    return visitor.post('/v1/decide', body, { headers })
  }

  it('compresses a response of 1 KiB or more when the request accepts gzip', async () => {
    const response = await decideWith('br, gzip')
    expect(response.headers.get('Content-Encoding')).toBe('gzip')
    expect(response.headers.get('Vary')).toContain('Accept-Encoding')
    expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    const body = await readJson<{ messages: Message[] }>(response.clone())
    expect(body.messages).toHaveLength(1)
    const compressed = Buffer.from(await response.arrayBuffer())
    expect(compressed[0]).toBe(0x1f)
    expect(compressed[1]).toBe(0x8b)
    expect(compressed.byteLength).toBeLessThan(Buffer.byteLength(JSON.stringify(body)))
  })

  it('does not compress when the request does not accept gzip', async () => {
    for (const header of [null, 'identity', 'br', 'gzip;q=0', 'gzip; q=0.0']) {
      const response = await decideWith(header)
      expect(response.headers.get('Content-Encoding')).toBeNull()
      expect((await response.text()).length).toBeGreaterThan(1024)
    }
  })

  it('does not compress a response under 1 KiB', async () => {
    const response = await decideWith('gzip', false)
    expect(response.headers.get('Content-Encoding')).toBeNull()
    expect(await response.json()).toEqual({ accepted: 0, rejected: [], warnings: [], messages: [] })
  })

  it('never compresses the response of /v1/events', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const events = Array.from({ length: 50 }, () => visitor.custom('ayumi_reserved'))
    const response = await visitor.post('/v1/events', visitor.envelope(events), {
      headers: { 'Accept-Encoding': 'gzip' },
    })
    expect(response.headers.get('Content-Encoding')).toBeNull()
    expect((await response.text()).length).toBeGreaterThan(1024)
  })

  it.each([
    ['gzip', true],
    ['GZIP', true],
    ['x-gzip', true],
    ['deflate, gzip;q=0.5', true],
    ['*', true],
    ['*;q=0', false],
    ['gzip;q=0, *', false],
    ['gzip;q=0.000', false],
    ['gzip;q=0.001', true],
    ['gzipped', false],
    ['', false],
    [`gzip${','.repeat(300)}`, false],
  ])('reads Accept-Encoding %j as %s', (header, expected) => {
    expect(acceptsGzip(header)).toBe(expected)
  })
})

describe('campaign events and decision tokens', () => {
  it('counts a replayed token once and stores the replay as not applied', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, onlyVariant())
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    const token = await expose(test, visitor)
    test.clock.advance(1000)
    const replay = visitor.event('campaign_impression', { token })
    const sent = await visitor.send([replay, visitor.event('campaign_impression', { token })])
    expect(sent.body).toEqual({ accepted: 2, rejected: [], warnings: [] })
    expect((await visitor.profile())?.campaigns[campaign.id]?.impressions).toBe(1)
    expect(await armTotals(test, campaign.id, variantId(1))).toEqual({
      exposures: 1,
      impressions: 1,
      exposedProfiles: 1,
    })
    const stored = (await visitor.history()).filter((event) => event.type === 'campaign_impression')
    expect(stored.map((event) => event.campaign?.applied).sort()).toEqual([false, false, true])
  })

  it('counts each new decision of the same campaign as a new impression', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, onlyVariant())
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    await expose(test, visitor)
    await expose(test, visitor)
    expect((await visitor.profile())?.campaigns[campaign.id]?.impressions).toBe(2)
    expect(await armTotals(test, campaign.id, variantId(1))).toEqual({
      exposures: 2,
      impressions: 2,
      exposedProfiles: 1,
    })
  })

  it('rejects a token that was issued to another visitor', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, onlyVariant())
    const owner = createVisitor(test)
    const thief = createVisitor(test)
    const token = (await owner.decide([])).body.messages[0]?.token
    test.clock.advance(1000)
    const event = thief.event('campaign_impression', { token })
    const sent = await thief.send([event])
    expect(sent.body).toEqual({
      accepted: 0,
      rejected: [{ id: event.id, reason: 'invalid_token' }],
      warnings: [],
    })
    expect(await armTotals(test, campaign.id, variantId(1))).toEqual({})
    expect(await thief.history()).toEqual([])
  })

  it('rejects an expired token and a token whose signature or payload was altered', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, onlyVariant())
    const visitor = createVisitor(test)
    const token = (await visitor.decide([])).body.messages[0]?.token ?? ''
    const [payload = '', signature = ''] = token.split('.')
    const forgedPayload = Buffer.from(
      JSON.stringify({
        ...(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as object),
        v: null,
      }),
    ).toString('base64url')
    const altered = [
      `${payload}.${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`,
      `${forgedPayload}.${signature}`,
      payload,
      `${payload}.`,
      '',
    ]
    for (const candidate of altered) {
      const sent = await visitor.send([visitor.event('campaign_impression', { token: candidate })])
      expect(sent.body.accepted).toBe(0)
      expect(['invalid_token', 'invalid_event']).toContain(sent.body.rejected[0]?.reason)
    }
    test.clock.advance(7 * 24 * HOUR_MS + 1000)
    const late = await visitor.send([visitor.event('campaign_impression', { token })])
    expect(late.body.rejected).toEqual([{ id: expect.any(String), reason: 'invalid_token' }])
    test.clock.advance(-2000)
    const inTime = await visitor.send([visitor.event('campaign_impression', { token })])
    expect(inTime.body.accepted).toBe(1)
  })

  it('accepts a token signed with the previous token key after a rotation', async () => {
    const clock = createFakeClock()
    const store = createMemoryStore({ clock })
    const before = await createTestApplication({ store })
    const campaign = await publishCampaign(before, 1, onlyVariant())
    const visitorId = 'bbbbbbbb-0000-4000-8000-999999999999'
    const token = (await createVisitor(before, { visitorId }).decide([])).body.messages[0]?.token

    const rotated = await createTestApplication({
      store,
      secrets: { token: `${testSecret(5)},${TEST_SECRET_VALUES.token}` },
    })
    rotated.clock.advance(1000)
    const visitor = createVisitor(rotated, { visitorId })
    const sent = await visitor.send([visitor.event('campaign_impression', { token })])
    expect(sent.body.accepted).toBe(1)
    expect((await visitor.profile())?.campaigns[campaign.id]?.impressions).toBe(1)

    const fresh = (await visitor.decide([])).body.messages[0]?.token ?? ''
    const old = createVisitor(before, { visitorId })
    const refused = await old.send([old.event('campaign_impression', { token: fresh })])
    expect(refused.body.rejected[0]?.reason).toBe('invalid_token')
  })

  it('keeps attributing to a paused campaign and to one that is in review after a pause', async () => {
    const goal = { event: { type: 'custom' as const, name: 'purchase' }, window: '7d' as const }
    for (const change of [pauseCampaign, submitPausedCampaign]) {
      const test = await createTestApplication()
      const campaign = await publishCampaign(test, 1, { ...onlyVariant(), goal })
      const visitor = createVisitor(test)
      const token = (await visitor.decide([visitor.sessionStart()])).body.messages[0]?.token
      await change(test, campaign.id)
      expect(await delivered(visitor)).toBe(0)
      test.clock.advance(1000)
      const sent = await visitor.send([
        visitor.event('campaign_impression', { token }),
        visitor.event('campaign_click', { token }),
        visitor.custom('purchase'),
      ])
      expect(sent.body.accepted).toBe(3)
      expect((await visitor.profile())?.campaigns[campaign.id]).toMatchObject({
        impressions: 1,
        clicks: 1,
        converted: true,
      })
      expect(await armTotals(test, campaign.id, variantId(1))).toEqual({
        exposures: 1,
        impressions: 1,
        clicks: 1,
        conversions: 1,
        exposedProfiles: 1,
        clickedProfiles: 1,
      })
    }
  })

  it('stores a click without an exposure as not applied', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, onlyVariant())
    const visitor = createVisitor(test)
    const token = (await visitor.decide([visitor.sessionStart()])).body.messages[0]?.token
    test.clock.advance(1000)
    const sent = await visitor.send([visitor.event('campaign_click', { token })])
    expect(sent.body.accepted).toBe(1)
    expect((await visitor.profile())?.campaigns[campaign.id]).toBeUndefined()
    expect(await armTotals(test, campaign.id, variantId(1))).toEqual({})
    const [stored] = (await visitor.history()).filter((event) => event.type === 'campaign_click')
    expect(stored?.campaign).toMatchObject({ applied: false })
  })
})
