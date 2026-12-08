import type { AuditVerification, Campaign, InstallationStatus, SettingsResponse } from '@ayumi-cx/core'
import { expect, it } from 'vitest'
import {
  cookieValue,
  currentTotpCode,
  describeSession,
  enrollSecondFactor,
  nextTestAddress,
  nextTotpCode,
  sessionCookieName,
  submitPassword,
} from '../support/auth.js'
import { campaignInput, variantInput } from '../support/campaigns.js'
import { createVisitor } from '../support/ingestion.js'
import {
  MANIFEST,
  OWNER_EMAIL,
  OWNER_PASSWORD,
  auditTrail,
  codeOf,
  describeJourney,
  ok,
  signInWithEnrollment,
} from './harness.js'

describeJourney('journey: approval off and an optional second factor', (open) => {
  it('lets one owner publish, pause and publish again, and add a second factor later', async () => {
    const test = await open({
      mfa: 'optional',
      webManifest: MANIFEST,
      environment: { AYUMI_PUBLISH_APPROVAL: 'off' },
    })
    const meta = await ok<{ mfa: string; approval: string }>(await test.request('/v1/admin/meta'))
    expect(meta).toMatchObject({ mfa: 'optional', approval: 'off' })

    const wrong = await submitPassword(test, OWNER_EMAIL, 'not-the-right-password-1')
    expect([wrong.response.status, await codeOf(wrong.response)]).toEqual([401, 'unauthenticated'])

    const owner = await signInWithEnrollment(test, OWNER_EMAIL, OWNER_PASSWORD)
    expect(owner.session.state).toBe('full')
    expect(owner.totpSecret).toBeNull()
    const described = await ok<{ approvalMode: string; operator: { mfaEnrolled: boolean } }>(
      await owner.http.get('/v1/admin/auth/session'),
    )
    expect(described).toMatchObject({ approvalMode: 'off', operator: { mfaEnrolled: false } })

    const created = await ok<{ campaign: Campaign }>(
      await owner.http.post(
        '/v1/admin/campaigns',
        campaignInput({ definition: { variants: [variantInput({ allocation: 10_000 })] } }),
      ),
      201,
    )
    const campaignId = created.campaign.id
    const submit = await owner.http.post(`/v1/admin/campaigns/${campaignId}/submit`, { version: 1 })
    expect([submit.status, await codeOf(submit)]).toEqual([409, 'invalid_state'])
    const stale = await owner.http.post(`/v1/admin/campaigns/${campaignId}/publish`, { version: 7 })
    expect([stale.status, await codeOf(stale)]).toEqual([409, 'version_conflict'])
    const published = await ok<{ campaign: Campaign }>(
      await owner.http.post(`/v1/admin/campaigns/${campaignId}/publish`, { version: 1 }),
    )
    expect(published.campaign.status).toBe('published')

    const visitor = createVisitor(test)
    const first = await visitor.decide([visitor.sessionStart(), visitor.pageView()])
    expect(first.body.messages.map((message) => message.campaignId)).toEqual([campaignId])

    const paused = await ok<{ campaign: Campaign }>(
      await owner.http.post(`/v1/admin/campaigns/${campaignId}/pause`, {
        version: published.campaign.version,
      }),
    )
    expect(paused.campaign.status).toBe('paused')
    expect((await visitor.decide([])).body.messages).toEqual([])
    const again = await ok<{ campaign: Campaign }>(
      await owner.http.post(`/v1/admin/campaigns/${campaignId}/publish`, {
        version: paused.campaign.version,
      }),
    )
    expect(again.campaign.status).toBe('published')
    expect((await visitor.decide([])).body.messages).toHaveLength(1)

    const settings = await ok<SettingsResponse>(await owner.http.get('/v1/admin/settings'))
    expect(settings).toMatchObject({ mfa: 'optional', approval: 'off', storage: test.config.storage.kind })
    const installation = await ok<InstallationStatus>(await owner.http.get('/v1/admin/installation'))
    expect(installation.firstCampaignPublished).toBe(true)
    expect(installation.platforms.web?.lastAcceptedAt).toBeDefined()

    const enrolled = await enrollSecondFactor(test, owner.session)
    const secured = test.operator(enrolled.session)
    expect((await owner.http.get('/v1/admin/campaigns')).status).toBe(401)
    expect((await secured.get('/v1/admin/campaigns')).status).toBe(200)

    const step = await submitPassword(test, OWNER_EMAIL, OWNER_PASSWORD, { address: nextTestAddress() })
    expect(step.state).toBe('pending_mfa')
    const pending = await describeSession(test, step.token ?? '', step.device)
    const blocked = await test.operator(pending).get('/v1/admin/campaigns')
    expect([blocked.status, await codeOf(blocked)]).toEqual([403, 'mfa_required'])
    const replayed = await test
      .operator(pending)
      .post('/v1/admin/auth/mfa/verify', { code: await currentTotpCode(test, enrolled.secret) })
    expect(replayed.status).toBe(401)
    const verified = await test
      .operator(pending)
      .post('/v1/admin/auth/mfa/verify', { code: await nextTotpCode(test, enrolled.secret) })
    expect(await ok<{ state: string }>(verified)).toEqual({ state: 'full' })
    const full = await describeSession(
      test,
      cookieValue(verified, sessionCookieName(test)) ?? '',
      step.device,
    )
    expect((await test.operator(full).get('/v1/admin/campaigns')).status).toBe(200)

    const disabled = await test.operator(full).post('/v1/admin/auth/mfa/disable')
    expect(disabled.status).toBe(204)
    const afterDisable = await describeSession(
      test,
      cookieValue(disabled, sessionCookieName(test)) ?? '',
      step.device,
    )
    expect((await secured.get('/v1/admin/campaigns')).status).toBe(401)
    const signedOut = await test.operator(afterDisable).post('/v1/admin/auth/logout')
    expect(signedOut.status).toBe(204)
    expect((await test.operator(afterDisable).get('/v1/admin/auth/session')).status).toBe(401)

    const actions = (await auditTrail(test)).map((entry) => `${entry.action}:${entry.outcome}`)
    for (const expected of [
      'campaign.publish:success',
      'campaign.pause:success',
      'auth.mfa.enroll:success',
      'auth.mfa.disable:success',
      'auth.sign_out:success',
    ]) {
      expect(actions).toContain(expected)
    }
    const verification: AuditVerification = await test.deps.auditLog.verify({})
    expect(verification.valid).toBe(true)
  })
})
