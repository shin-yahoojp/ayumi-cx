import type { Campaign } from '@ayumi-cx/core'
import { expect, it } from 'vitest'
import { campaignInput, variantInput } from '../support/campaigns.js'
import { armTotals, createVisitor, dailyCounters } from '../support/ingestion.js'
import {
  OWNER_EMAIL,
  OWNER_PASSWORD,
  auditTrail,
  codeOf,
  describeJourney,
  inviteAndRedeem,
  ok,
  signInWithEnrollment,
} from './harness.js'

const CODE = 'ABCDE23456'

describeJourney('journey: preview pairing', (open) => {
  it('shows the working copy on the paired device only and keeps it out of every number', async () => {
    const test = await open({ mfa: 'optional' })
    const owner = await signInWithEnrollment(test, OWNER_EMAIL, OWNER_PASSWORD)
    await inviteAndRedeem(test, owner, 'erin.editor@example.com', 'editor', 'meadow-compass-ember-58')
    const editor = await signInWithEnrollment(test, 'erin.editor@example.com', 'meadow-compass-ember-58')
    await inviteAndRedeem(test, owner, 'vic.viewer@example.com', 'viewer', 'cedar-window-pebble-93')
    const viewer = await signInWithEnrollment(test, 'vic.viewer@example.com', 'cedar-window-pebble-93')

    const created = await ok<{ campaign: Campaign }>(
      await editor.http.post(
        '/v1/admin/campaigns',
        campaignInput({
          name: 'Draft banner',
          definition: { variants: [variantInput({ allocation: 10_000, html: '<p>First draft</p>' })] },
        }),
      ),
      201,
    )
    const campaign = created.campaign
    const variantId = campaign.definition.variants[0]?.id ?? ''

    const device = createVisitor(test)
    device.previewCode = CODE
    const pairing = await device.decide([device.sessionStart(), device.pageView()])
    expect(pairing.body.messages).toHaveLength(1)
    expect(pairing.body.messages[0]).toMatchObject({
      campaignId: 'ayumi:pairing',
      system: 'pairing',
      token: '',
    })

    const body = { variantId, code: CODE }
    const denied = await viewer.http.post(`/v1/admin/campaigns/${campaign.id}/preview`, body)
    expect([denied.status, await codeOf(denied)]).toEqual([403, 'forbidden'])
    expect((await device.decide([])).body.messages[0]?.system).toBe('pairing')

    const bound = await ok<{ expiresAt: string }>(
      await editor.http.post(`/v1/admin/campaigns/${campaign.id}/preview`, body),
    )
    expect(Date.parse(bound.expiresAt) - test.clock.now()).toBe(3_600_000)

    const previewed = await device.decide([])
    expect(previewed.body.messages.map((message) => message.campaignId)).toEqual([
      campaign.id,
      'ayumi:preview',
    ])
    const shown = previewed.body.messages[0]
    expect(shown).toMatchObject({ variantId, trigger: { type: 'immediate' } })
    expect(JSON.stringify(shown?.content)).toContain('First draft')

    const other = createVisitor(test, { address: '203.0.113.99' })
    expect((await other.decide([other.sessionStart()])).body.messages).toEqual([])

    const saved = await editor.http.put(`/v1/admin/campaigns/${campaign.id}`, {
      name: campaign.name,
      definition: {
        ...campaign.definition,
        variants: [
          {
            ...campaign.definition.variants[0],
            content: { ...campaign.definition.variants[0]?.content, html: '<p>Second draft</p>' },
          },
        ],
      },
      version: campaign.version,
    })
    expect(saved.status).toBe(200)
    const reloaded = await device.decide([])
    expect(JSON.stringify(reloaded.body.messages[0]?.content)).toContain('Second draft')

    test.clock.advance(1_000)
    const token = reloaded.body.messages[0]?.token ?? ''
    const sent = await device.send([
      device.event('campaign_impression', { token }),
      device.event('campaign_click', { token }),
    ])
    expect(sent.body).toMatchObject({ accepted: 2, rejected: [] })
    const stored = (await device.history()).filter((event) => event.type.startsWith('campaign_'))
    expect(stored.map((event) => event.preview)).toEqual([true, true])
    expect((await device.profile())?.campaigns[campaign.id]).toBeUndefined()
    expect(await armTotals(test, campaign.id, variantId)).toEqual({})
    const counters = await dailyCounters(test)
    expect(counters).toEqual({
      activeProfiles: 2,
      newProfiles: 2,
      sessions: 2,
      'e:page_view': 1,
      'e:session_start': 2,
    })
    const replayed = await other.send([other.event('campaign_impression', { token })])
    expect(replayed.body.rejected.map((issue) => issue.reason)).toEqual(['invalid_token'])

    test.clock.advance(3_600_000)
    const expired = await device.decide([])
    expect(expired.body.messages.map((message) => message.system)).toEqual(['pairing'])

    const trail = await auditTrail(test)
    const binding = trail.find((entry) => entry.action === 'campaign.preview' && entry.outcome === 'success')
    expect(binding?.details).toMatchObject({ variantId })
    expect(JSON.stringify(trail)).not.toContain(CODE)
    expect(JSON.stringify(test.logs)).not.toContain(CODE)
  })
})
