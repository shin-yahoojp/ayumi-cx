import type {
  AuditVerification,
  Campaign,
  CampaignReport,
  OverviewResponse,
  ProfileExportPage,
  ProfileLookupResponse,
  StoredEvent,
} from '@ayumi-cx/core'
import { expect, it } from 'vitest'
import { campaignInput, variantInput } from '../support/campaigns.js'
import { createVisitor } from '../support/ingestion.js'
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

const PUBLISHER_EMAIL = 'pat.publisher@example.com'
const PUBLISHER_PASSWORD = 'meadow-compass-ember-58'
const GOAL = { event: { type: 'custom', name: 'purchase' }, window: '7d' } as const

interface Page<T> {
  items: T[]
  nextCursor: string | null
}

describeJourney('journey: two-person approval with a required second factor', (open) => {
  it('takes a campaign from the first sign-in to a verified audit chain', async () => {
    const test = await open({ mfa: 'required', environment: { AYUMI_PUBLISH_APPROVAL: 'required' } })

    const refused = await test.anonymous().get('/v1/admin/campaigns')
    expect([refused.status, await codeOf(refused)]).toEqual([401, 'unauthenticated'])

    const owner = await signInWithEnrollment(test, OWNER_EMAIL, OWNER_PASSWORD)
    expect(owner.session).toMatchObject({ state: 'full', role: 'owner' })
    expect(owner.totpSecret).not.toBeNull()

    const invited = await inviteAndRedeem(test, owner, PUBLISHER_EMAIL, 'publisher', PUBLISHER_PASSWORD)
    const publisher = await signInWithEnrollment(test, PUBLISHER_EMAIL, PUBLISHER_PASSWORD)
    expect(publisher.session).toMatchObject({
      state: 'full',
      role: 'publisher',
      operatorId: invited.operatorId,
    })
    const session = await ok<{ approvalMode: string; permissions: string[] }>(
      await publisher.http.get('/v1/admin/auth/session'),
    )
    expect(session.approvalMode).toBe('two_person')
    expect(session.permissions).toContain('campaign:approve')
    expect(session.permissions).not.toContain('operator:manage')

    const input = campaignInput({
      name: 'Autumn offer',
      definition: {
        goal: GOAL,
        variants: [variantInput({ allocation: 10_000, html: '<p>Ten percent off</p>' })],
      },
    })
    const created = await ok<{ campaign: Campaign }>(
      await publisher.http.post('/v1/admin/campaigns', input),
      201,
    )
    const campaignId = created.campaign.id
    const variantId = created.campaign.definition.variants[0]?.id ?? ''
    const submitted = await ok<{ campaign: Campaign }>(
      await publisher.http.post(`/v1/admin/campaigns/${campaignId}/submit`, {
        version: created.campaign.version,
      }),
    )
    expect(submitted.campaign.status).toBe('in_review')

    const own = await publisher.http.post(`/v1/admin/campaigns/${campaignId}/approve`, {
      version: submitted.campaign.version,
    })
    expect([own.status, await codeOf(own)]).toEqual([409, 'self_approval'])
    const direct = await publisher.http.post(`/v1/admin/campaigns/${campaignId}/publish`, {
      version: submitted.campaign.version,
    })
    expect([direct.status, await codeOf(direct)]).toEqual([409, 'approval_required'])

    const visitor = createVisitor(test)
    const early = await visitor.decide([visitor.sessionStart(), visitor.pageView()])
    expect(early.body.messages).toEqual([])

    const approved = await ok<{ campaign: Campaign }>(
      await owner.http.post(`/v1/admin/campaigns/${campaignId}/approve`, {
        version: submitted.campaign.version,
      }),
    )
    expect(approved.campaign).toMatchObject({
      status: 'published',
      live: { publishedBy: publisher.session.operatorId, approvedBy: owner.session.operatorId },
    })

    const decided = await visitor.decide([])
    expect(decided.status).toBe(200)
    const message = decided.body.messages[0]
    expect(message).toMatchObject({ campaignId, variantId })
    expect(JSON.stringify(message?.content)).toContain('Ten percent off')
    const token = message?.token ?? ''

    test.clock.advance(2_000)
    const shown = await visitor.send([
      visitor.event('campaign_impression', { token }),
      visitor.event('campaign_click', { token }),
    ])
    expect(shown.body).toMatchObject({ accepted: 2, rejected: [] })
    test.clock.advance(5_000)
    const bought = await visitor.send([visitor.custom('purchase', { amount_band: 'medium' })])
    expect(bought.body).toMatchObject({ accepted: 1, rejected: [] })
    expect((await visitor.decide([])).body.messages).toEqual([])

    const report = await ok<CampaignReport>(
      await owner.http.get(`/v1/admin/analytics/campaigns/${campaignId}`),
    )
    const arm = report.arms.find((candidate) => candidate.arm === variantId)
    expect(arm?.totals).toMatchObject({
      impressions: 1,
      clicks: 1,
      conversions: 1,
      exposedProfiles: 1,
      clickedProfiles: 1,
    })
    const overview = await ok<OverviewResponse>(await owner.http.get('/v1/admin/analytics/overview'))
    expect(overview.days.at(-1)).toMatchObject({ activeProfiles: 1, newProfiles: 1, sessions: 1 })
    const viaPublisher = await publisher.http.get(`/v1/admin/analytics/campaigns/${campaignId}`)
    expect(viaPublisher.status).toBe(200)

    const lookupBody = { subject: { visitorId: visitor.visitorId } }
    const forbidden = await publisher.http.post('/v1/admin/profiles/lookup', lookupBody)
    expect([forbidden.status, await codeOf(forbidden)]).toEqual([403, 'forbidden'])
    const lookup = await ok<ProfileLookupResponse>(
      await owner.http.post('/v1/admin/profiles/lookup', lookupBody),
    )
    expect(lookup.profile.campaigns[campaignId]).toMatchObject({
      arm: variantId,
      impressions: 1,
      converted: true,
    })
    expect(lookup.campaigns.map((entry) => entry.campaignId)).toContain(campaignId)
    const history = await ok<Page<StoredEvent>>(
      await owner.http.post('/v1/admin/profiles/events', { handle: lookup.handle }),
    )
    expect(history.items.map((event) => event.type).sort()).toEqual(
      ['campaign_click', 'campaign_impression', 'custom', 'page_view', 'session_start'].sort(),
    )

    const exported = await ok<ProfileExportPage>(
      await owner.http.post('/v1/admin/profiles/export', { handle: lookup.handle }),
    )
    expect(exported.profile?.id).toBe(lookup.profile.id)
    expect(exported.events).toHaveLength(5)
    expect(exported.nextCursor).toBeNull()

    let cursor: string | null = null
    let erased = 0
    for (let call = 0; call < 10; call += 1) {
      const body: { handle: string; cursor?: string } = { handle: lookup.handle }
      if (cursor !== null) body.cursor = cursor
      const step = await ok<{ done: boolean; cursor: string | null; erased: number }>(
        await owner.http.post('/v1/admin/profiles/erase', body),
      )
      erased += step.erased
      cursor = step.cursor
      if (step.done) break
    }
    expect(erased).toBe(5)
    const gone = await owner.http.post('/v1/admin/profiles/lookup', lookupBody)
    expect([gone.status, await codeOf(gone)]).toEqual([404, 'not_found'])
    expect(await visitor.profile()).toBeNull()
    expect(await visitor.history()).toEqual([])
    const after = await ok<CampaignReport>(
      await owner.http.get(`/v1/admin/analytics/campaigns/${campaignId}`),
    )
    expect(after.arms.find((candidate) => candidate.arm === variantId)?.totals).toEqual(arm?.totals)

    const verification = await ok<AuditVerification>(await owner.http.get('/v1/admin/audit-logs/verify'))
    const trail = await auditTrail(test)
    expect(verification).toMatchObject({ valid: true, checked: trail.length, headSeq: trail.length })
    const listed = await ok<Page<{ action: string }>>(await owner.http.get('/v1/admin/audit-logs'))
    expect(listed.items[0]?.action).toBe('profile.lookup')
    const actions = trail.map((entry) => `${entry.action}:${entry.outcome}`)
    for (const expected of [
      'system.bootstrap:success',
      'auth.mfa.enroll:success',
      'auth.sign_in:success',
      'operator.invite:success',
      'operator.invitation.redeem:success',
      'campaign.create:success',
      'campaign.submit:success',
      'campaign.approve:success',
      'profile.lookup:success',
      'profile.export:success',
      'profile.erase:success',
      'access.denied:denied',
    ]) {
      expect(actions).toContain(expected)
    }
    expect(actions.indexOf('campaign.submit:success')).toBeLessThan(
      actions.indexOf('campaign.approve:success'),
    )
    const text = JSON.stringify(trail)
    for (const absent of [
      visitor.visitorId,
      OWNER_PASSWORD,
      PUBLISHER_PASSWORD,
      token,
      owner.session.token,
    ]) {
      expect(text).not.toContain(absent)
    }
  })
})
