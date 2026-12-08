import { decideResponseSchema, verifyDecisionToken } from '@ayumi-cx/core'
import type { AppContent, Campaign, Message, WebContent } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { ARCHIVE_LIVE_EFFECTS, campaignId, operatorId, variantId } from '../storage/fixtures.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import {
  armTotals,
  createVisitor,
  dailyCounters,
  draftCampaign,
  publishCampaign,
  warmUp,
} from '../support/ingestion.js'
import type { ErrorReply } from '../support/ingestion.js'
import { onlyVariant, targetingOf, variantOf } from './fixtures.js'

const CODE = 'ABCDE23456'

function web(message: Message | undefined): WebContent {
  return message?.content as WebContent
}

async function bind(
  test: TestApplication,
  campaign: Campaign,
  variant = variantId(1),
  code = CODE,
): Promise<void> {
  await test.deps.repositories.previewCodes.bind(code, {
    campaignId: campaign.id,
    variantId: variant,
    boundBy: operatorId(1),
  })
}

describe('preview pairing with an unbound code', () => {
  it('answers with the pairing message alone, whatever is published', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, onlyVariant())
    const visitor = createVisitor(test)
    visitor.previewCode = CODE
    const decided = await visitor.decide([visitor.sessionStart(), visitor.pageView()])
    expect(decided.status).toBe(200)
    expect(decideResponseSchema.safeParse(decided.body).success).toBe(true)
    expect(decided.body.accepted).toBe(2)
    expect(decided.body.messages).toHaveLength(1)
    const [message] = decided.body.messages
    expect(message).toMatchObject({
      campaignId: 'ayumi:pairing',
      variantId: 'system',
      token: '',
      coexistence: 'parallel',
      trigger: { type: 'immediate' },
      system: 'pairing',
    })
    expect(message?.layout).not.toBeNull()
    expect(web(message).html).toContain('ABCDE-23456')
    expect((await visitor.profile())?.sessionCount).toBe(1)
  })

  it('renders the pairing message as an app document for an app platform', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test, { platform: 'android' })
    visitor.previewCode = CODE
    const decided = await visitor.decide([])
    const content = decided.body.messages[0]?.content as AppContent
    expect(content.document).toContain('ABCDE-23456')
    expect(content.links).toEqual([])
  })

  it('reads the profile and the binding and writes nothing', async () => {
    const test = await createTestApplication()
    await warmUp(test)
    const visitor = createVisitor(test)
    visitor.previewCode = CODE
    const decided = await visitor.decide([])
    expect(decided.body.messages[0]?.system).toBe('pairing')
    expect(test.store.counts()).toEqual({
      get: 2,
      put: 0,
      delete: 0,
      query: 0,
      increment: 0,
      batchPut: 0,
      batchDelete: 0,
    })
  })

  it('answers 400 for a code that does not have the form of a preview code', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    for (const code of ['abcde23456', 'ABCDE2345', 'ABCDE-23456', 'ABCDEI2345', 12]) {
      const decided = await visitor.decide([], { previewCode: code })
      expect(decided.status).toBe(400)
      expect((decided.body as unknown as ErrorReply).error.details?.[0]?.path).toBe('previewCode')
    }
  })
})

describe('preview with a bound code', () => {
  it('returns the working copy of the bound variant of a draft, immediately, with the marker', async () => {
    const test = await createTestApplication()
    const published = await publishCampaign(test, 1, {
      ...onlyVariant('<p>Live campaign</p>'),
      priority: 900,
    })
    const draft = await draftCampaign(test, 2, {
      variants: [
        variantOf(1, '<p>First draft</p>', { allocation: 5000 }),
        variantOf(2, '<p>Second draft</p>', { allocation: 5000 }),
      ],
      trigger: { type: 'dwell', seconds: 30 },
      targeting: targetingOf({ platforms: ['ios'], audience: 'identified' }),
      schedule: { startAt: '2030-01-01T00:00:00.000Z' },
      frequency: { stopAfterConversion: true, maxImpressionsTotal: 1 },
      coexistence: 'parallel',
    })
    await bind(test, draft, variantId(2))
    const visitor = createVisitor(test)
    visitor.previewCode = CODE
    const decided = await visitor.decide([visitor.sessionStart()])
    expect(decideResponseSchema.safeParse(decided.body).success).toBe(true)
    expect(decided.body.messages.map((message) => message.campaignId)).toEqual([draft.id, 'ayumi:preview'])
    const [variant, marker] = decided.body.messages
    expect(variant).toMatchObject({
      campaignId: draft.id,
      variantId: variantId(2),
      coexistence: 'parallel',
      trigger: { type: 'immediate' },
      layout: { position: 'bottom-right' },
    })
    expect(web(variant).html).toContain('Second draft')
    expect(marker).toMatchObject({
      campaignId: 'ayumi:preview',
      variantId: 'system',
      token: '',
      coexistence: 'parallel',
      trigger: { type: 'immediate' },
      system: 'preview',
    })
    expect(JSON.stringify(decided.body)).not.toContain(published.id)

    const again = await visitor.decide([])
    expect(again.body.messages.map((message) => message.campaignId)).toEqual([draft.id, 'ayumi:preview'])
  })

  it('PRIV-11: issues preview tokens whose events are stored but change neither the profile nor the statistics', async () => {
    const test = await createTestApplication()
    const campaign = await publishCampaign(test, 1, onlyVariant())
    await bind(test, campaign)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    visitor.previewCode = CODE
    const token = (await visitor.decide([])).body.messages[0]?.token ?? ''
    const verified = await verifyDecisionToken(test.secrets.tokenKeys, token, {
      visitorId: visitor.visitorId,
      now: test.clock.now(),
    })
    expect(verified).toMatchObject({
      ok: true,
      preview: true,
      payload: { c: campaign.id, v: variantId(1), p: 1 },
    })

    const profileBefore = await visitor.profile()
    const countersBefore = await dailyCounters(test)
    test.clock.advance(1000)
    const custom = visitor.custom('signup')
    const sent = await visitor.send([
      visitor.event('campaign_impression', { token }),
      visitor.event('campaign_click', { token }),
      visitor.event('campaign_dismiss', { token, reason: 'user' }),
      custom,
    ])
    expect(sent.body).toEqual({ accepted: 4, rejected: [], warnings: [] })
    const profile = await visitor.profile()
    expect(profile?.campaigns).toEqual(profileBefore?.campaigns)
    expect(profile?.campaigns[campaign.id]).toBeUndefined()
    expect(profile?.counters.campaign_impression).toBeUndefined()
    expect(profile?.counters['custom:signup']?.total).toBe(1)
    expect(await armTotals(test, campaign.id, variantId(1))).toEqual({})
    const counters = await dailyCounters(test)
    expect(counters['e:campaign_impression']).toBeUndefined()
    expect(counters['e:campaign_click']).toBeUndefined()
    expect(counters['e:custom:_other']).toBe((countersBefore['e:custom:_other'] ?? 0) + 1)
    const stored = (await visitor.history()).filter((event) => event.type.startsWith('campaign_'))
    expect(stored).toHaveLength(3)
    for (const event of stored) {
      expect(event.preview).toBe(true)
      expect(event.campaign).toMatchObject({ campaignId: campaign.id, applied: false })
    }
    expect((await visitor.history()).find((event) => event.id === custom.id)?.preview).toBeUndefined()
  })

  it('shows the saved content on the next decision', async () => {
    const test = await createTestApplication()
    const draft = await draftCampaign(test, 1, onlyVariant('<p>Before the save</p>'))
    await bind(test, draft)
    const visitor = createVisitor(test)
    visitor.previewCode = CODE
    expect(web((await visitor.decide([])).body.messages[0]).html).toContain('Before the save')
    const campaigns = test.deps.repositories.campaigns
    const loaded = await campaigns.get(draft.id)
    if (loaded === null) throw new Error('the draft is missing')
    await campaigns.commit(
      loaded,
      {
        ...loaded.campaign,
        definition: { ...loaded.campaign.definition, ...onlyVariant('<p>After the save</p>') },
      },
      [],
    )
    expect(web((await visitor.decide([])).body.messages[0]).html).toContain('After the save')
  })

  it('sanitizes the working copy again before it is delivered', async () => {
    const test = await createTestApplication()
    const draft = await draftCampaign(
      test,
      1,
      onlyVariant(
        '<p onclick="x()">Text<script>alert(1)</script><img src="https://tracker.example.org/p.gif"></p>',
      ),
    )
    await bind(test, draft)
    const visitor = createVisitor(test)
    visitor.previewCode = CODE
    const html = web((await visitor.decide([])).body.messages[0]).html
    expect(html).toContain('Text')
    expect(html).not.toContain('script')
    expect(html).not.toContain('onclick')
    expect(html).not.toContain('tracker.example.org')
  })

  it('returns only the marker when the variant cannot be delivered', async () => {
    const test = await createTestApplication()
    const withVariable = await draftCampaign(test, 1, onlyVariant('<p>{{ profile.plan }}</p>'))
    const archived = await publishCampaign(test, 2, onlyVariant())
    const loaded = await test.deps.repositories.campaigns.get(archived.id)
    if (loaded === null) throw new Error('the campaign is missing')
    await test.deps.repositories.campaigns.commit(
      loaded,
      { ...loaded.campaign, status: 'archived' },
      ARCHIVE_LIVE_EFFECTS,
    )
    const codes = {
      variable: 'AAAAA22222',
      unknownVariant: 'BBBBB22222',
      unknownCampaign: 'CCCCC22222',
      archived: 'DDDDD22222',
    }
    await bind(test, withVariable, variantId(1), codes.variable)
    await bind(test, withVariable, variantId(9), codes.unknownVariant)
    await bind(test, { ...withVariable, id: campaignId(77) }, variantId(1), codes.unknownCampaign)
    await bind(test, archived, variantId(1), codes.archived)
    const visitor = createVisitor(test)
    for (const code of Object.values(codes)) {
      const decided = await visitor.decide([], { previewCode: code })
      expect(decided.body.messages.map((message) => message.campaignId)).toEqual(['ayumi:preview'])
    }
    const decided = await visitor.decide([visitor.profileSet({ plan: 'pro' })], {
      previewCode: codes.variable,
    })
    expect(web(decided.body.messages[0]).html).toContain('pro')
  })

  it('returns only the marker when the campaign cannot be read (SEC-57)', async () => {
    const test = await createTestApplication()
    const draft = await draftCampaign(test, 1, onlyVariant())
    await bind(test, draft)
    const visitor = createVisitor(test)
    visitor.previewCode = CODE
    await visitor.decide([])
    test.store.failNext('get', { when: (call) => call.pk === 'CAMPAIGN' })
    const decided = await visitor.decide([])
    expect(decided.status).toBe(200)
    expect(decided.body.messages.map((message) => message.campaignId)).toEqual(['ayumi:preview'])
    expect(test.logs.some((entry) => entry.event === 'decision_campaign_skipped')).toBe(true)
  })

  it('falls back to pairing when the binding expired after 60 minutes, and never shows a preview to another code', async () => {
    const test = await createTestApplication()
    const draft = await draftCampaign(test, 1, onlyVariant('<p>Draft only</p>'))
    await bind(test, draft)
    const visitor = createVisitor(test)
    const other = await visitor.decide([], { previewCode: 'ABCDE23457' })
    expect(other.body.messages.map((message) => message.system)).toEqual(['pairing'])
    const without = await visitor.decide([])
    expect(without.body.messages).toEqual([])
    test.clock.advance(59 * 60_000)
    expect((await visitor.decide([], { previewCode: CODE })).body.messages).toHaveLength(2)
    test.clock.advance(2 * 60_000)
    const expired = await visitor.decide([], { previewCode: CODE })
    expect(expired.body.messages.map((message) => message.system)).toEqual(['pairing'])
    expect(JSON.stringify(expired.body)).not.toContain('Draft only')
  })
})
