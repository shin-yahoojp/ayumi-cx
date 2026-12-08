import { expect, test, type APIRequestContext } from '@playwright/test'
import { randomPassword, startApi, type ApiProcess } from '../support/api-process.js'
import {
  confirmLifecycle,
  createCampaign,
  enrollSecondFactor,
  expectCampaignStatus,
  inviteOperator,
  redeemInvitation,
  signInWithPassword,
} from '../support/console.js'
import { startTestSite, type TestSite } from '../support/test-site.js'
import { openVisitor } from '../support/visitor.js'
import { violationsOf, watchContext } from '../support/watch.js'

const CAMPAIGN = {
  name: 'Autumn tasting',
  html: '<p>Try the new harvest</p>',
  css: 'p { margin: 8px; }',
}

interface SessionAnswer {
  readonly csrfToken: string
}

interface CampaignAnswer {
  readonly campaign: { readonly version: number; readonly status: string }
}

interface ErrorAnswer {
  readonly error: { readonly code: string }
}

let site: TestSite
let api: ApiProcess

test.beforeAll(async () => {
  site = await startTestSite()
  api = await startApi({ mfa: 'required', approval: 'required', allowedOrigin: site.origin })
  await site.attach(api)
})

test.afterAll(async () => {
  await api.stop()
  await site.stop()
})

async function approveDirectly(request: APIRequestContext, campaignId: string): Promise<ErrorAnswer> {
  const session = (await (await request.get(`${api.origin}/v1/admin/auth/session`)).json()) as SessionAnswer
  const current = (await (
    await request.get(`${api.origin}/v1/admin/campaigns/${campaignId}`)
  ).json()) as CampaignAnswer
  const response = await request.post(`${api.origin}/v1/admin/campaigns/${campaignId}/approve`, {
    headers: { Origin: api.origin, 'X-Ayumi-Csrf': session.csrfToken },
    data: { version: current.campaign.version },
  })
  expect(response.status()).toBe(409)
  return (await response.json()) as ErrorAnswer
}

test('secure defaults: forced enrollment, an invited publisher cannot approve, the owner approves', async ({
  browser,
}) => {
  const ownerContext = await browser.newContext()
  const ownerWatch = await watchContext(ownerContext, [api.origin])
  const owner = await ownerContext.newPage()
  const publisherAccount = { email: 'publisher@example.com', password: randomPassword() }

  await test.step('the owner is forced to enroll a second factor with a computed code', async () => {
    await signInWithPassword(owner, api.origin, api.owner)
    await enrollSecondFactor(owner)
    await expect(owner.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
  })

  const link = await test.step('the owner invites a publisher', () =>
    inviteOperator(owner, publisherAccount.email, 'Publisher'))

  const publisherContext = await browser.newContext()
  const publisherWatch = await watchContext(publisherContext, [api.origin])
  const publisher = await publisherContext.newPage()

  const recoveryCodes = await test.step('the publisher redeems the link, signs in and enrolls', async () => {
    await redeemInvitation(publisher, link, publisherAccount.password)
    await signInWithPassword(publisher, api.origin, publisherAccount)
    const codes = await enrollSecondFactor(publisher)
    await expect(publisher.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
    return codes
  })

  const campaignId = await test.step('the publisher creates and submits a campaign', async () => {
    const id = await createCampaign(publisher, api.origin, CAMPAIGN)
    await confirmLifecycle(publisher, 'Submit for review', 'Submit for review?')
    await expectCampaignStatus(publisher, 'In review')
    return id
  })

  await test.step('the publisher cannot approve the own submission', async () => {
    await expect(
      publisher.getByText('You submitted or edited this version, so another approver must approve it.'),
    ).toBeVisible()
    const refused = await approveDirectly(publisher.request, campaignId)
    expect(refused.error.code).toBe('self_approval')
  })

  await test.step('the owner approves and publishes', async () => {
    await owner.goto(`${api.origin}/admin/#/campaigns/${campaignId}`)
    await expectCampaignStatus(owner, 'In review')
    await confirmLifecycle(owner, 'Approve and publish', 'Approve and publish?')
    await expectCampaignStatus(owner, 'Published')
  })

  await test.step('the campaign is delivered on the test page', async () => {
    const visitor = await openVisitor(browser, site, api)
    const message = visitor.page.locator(`[data-ayumi="${campaignId}"]`)
    await expect(message.locator('#ayumi-box')).toBeVisible()
    await expect(message.locator('p')).toHaveText('Try the new harvest')
    expect(visitor.watch.foreignRequests).toEqual([])
    expect(await violationsOf(visitor.page)).toEqual([])
    await visitor.context.close()
  })

  await test.step('a second sign-in inside the same time step uses a recovery code', async () => {
    const context = await browser.newContext()
    const page = await context.newPage()
    await signInWithPassword(page, api.origin, publisherAccount)
    await expect(page.getByRole('heading', { name: 'Second factor' })).toBeVisible()
    await page.getByText('Use a recovery code instead').click()
    await page.getByRole('textbox', { name: /^Recovery code/ }).fill(recoveryCodes[0] ?? '')
    await page.getByRole('button', { name: 'Verify' }).click()
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
    await context.close()
  })

  for (const [page, watch] of [
    [owner, ownerWatch],
    [publisher, publisherWatch],
  ] as const) {
    expect(watch.foreignRequests).toEqual([])
    expect(watch.pageErrors).toEqual([])
    expect(await violationsOf(page)).toEqual([])
  }
  await publisherContext.close()
  await ownerContext.close()
})
