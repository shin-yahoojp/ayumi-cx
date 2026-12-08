import { expect, test } from '@playwright/test'
import { startApi, type ApiProcess } from '../support/api-process.js'
import {
  confirmLifecycle,
  createCampaign,
  expectCampaignStatus,
  signInWithPassword,
} from '../support/console.js'
import { TEA_PATH, startTestSite, type TestSite } from '../support/test-site.js'
import { violationsOf, watchContext } from '../support/watch.js'
import { campaignEventsSent, openVisitor, visitPage } from '../support/visitor.js'

const CAMPAIGN = {
  name: 'Spring welcome',
  html: '<p>Hello there</p>\n<button type="button" data-ayumi-action="click" data-ayumi-label="tea">Show me</button>',
  css: 'p { color: rgb(200, 0, 0); }',
  pathPrefix: TEA_PATH,
  scrollPercent: 80,
}

const SETTLE_MS = 1_000

let site: TestSite
let api: ApiProcess

test.beforeAll(async () => {
  site = await startTestSite()
  api = await startApi({ mfa: 'optional', approval: 'off', allowedOrigin: site.origin })
  await site.attach(api)
})

test.afterAll(async () => {
  await api.stop()
  await site.stop()
})

test('core path: publish a pop-up, a visitor satisfies its conditions, clicks and closes it, the console reports both', async ({
  browser,
}) => {
  const consoleContext = await browser.newContext()
  const consoleWatch = await watchContext(consoleContext, [api.origin])
  const page = await consoleContext.newPage()

  await test.step('the owner signs in with a password alone', async () => {
    await signInWithPassword(page, api.origin, api.owner)
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
  })

  const campaignId = await test.step('the owner creates and publishes a pop-up', async () => {
    const id = await createCampaign(page, api.origin, CAMPAIGN)
    await expect(page.getByText('The server removed nothing.')).toBeVisible()
    await confirmLifecycle(page, 'Publish', 'Publish now?')
    await expectCampaignStatus(page, 'Published')
    return id
  })

  const visitor = await openVisitor(browser, site, api)
  const message = visitor.page.locator(`[data-ayumi="${campaignId}"]`)

  await test.step('the pop-up stays hidden until the page rule and the scroll trigger are satisfied', async () => {
    await visitor.page.evaluate(() => {
      scrollTo(0, document.documentElement.scrollHeight)
    })
    await visitor.page.waitForTimeout(SETTLE_MS)
    await expect(message).toHaveCount(0)
    await visitPage(visitor.page, site.origin, api.origin, TEA_PATH)
    await visitor.page.evaluate(() => {
      scrollTo(0, document.documentElement.scrollHeight * 0.5 - innerHeight)
    })
    await visitor.page.waitForTimeout(SETTLE_MS)
    await expect(message).toHaveCount(0)
    await visitor.page.evaluate(() => {
      scrollTo(0, document.documentElement.scrollHeight)
    })
  })

  await test.step('the pop-up appears inside its shadow root on the test page', async () => {
    await expect(message.locator('#ayumi-box')).toBeVisible()
    const placement = await message.evaluate((host) => {
      const root = host.shadowRoot
      const inner = root?.getElementById('ayumi-content')?.shadowRoot
      return {
        open: root !== null,
        text: inner?.querySelector('p')?.textContent ?? null,
        inDocument: document.querySelector('p')?.textContent ?? null,
        color: inner?.querySelector('p') ? getComputedStyle(inner.querySelector('p') as Element).color : null,
      }
    })
    expect(placement).toEqual({
      open: true,
      text: 'Hello there',
      inDocument: 'Fresh leaves every week.',
      color: 'rgb(200, 0, 0)',
    })
    await expect(visitor.page.locator('#shop-text')).toHaveCSS('color', 'rgb(0, 0, 0)')
  })

  await test.step('the visitor clicks the button and closes the pop-up; the API stores both', async () => {
    const clickSent = campaignEventsSent(visitor.page, 'campaign_click')
    await message.locator('[data-ayumi-action="click"]').click()
    await clickSent
    const dismissSent = campaignEventsSent(visitor.page, 'campaign_dismiss')
    await message.locator('#ayumi-close').click()
    await dismissSent
    await expect(message).toHaveCount(0)
  })

  await test.step('the campaign report shows the click and the dismissal', async () => {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Dashboard' }).click()
    await page.getByRole('link', { name: `Report for ${CAMPAIGN.name}` }).click()
    const arms = page.getByRole('table', { name: 'Results per arm for revision 1' })
    const row = arms.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /Variant A/ }) })
    await expect(row.getByRole('cell')).toHaveText([
      '100%',
      '1',
      '1',
      '0',
      /^100\.0%/,
      /^0\.0%/,
      '—',
      '—',
      'Baseline',
    ])
    const counter = page.getByRole('combobox', { name: 'Counter' })
    for (const name of ['Clicks', 'Dismissals']) {
      await counter.selectOption({ label: name })
      await expect(page.getByRole('img', { name: /^Variant A, .+: 1$/ })).toHaveCount(1)
    }
  })

  await test.step("the visitor's history shows the click", async () => {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Profiles' }).click()
    await page.getByRole('textbox', { name: /^Visitor id/ }).fill(await visitor.visitorId())
    await page.getByRole('button', { name: 'Look up' }).click()
    await page.getByRole('tab', { name: 'Events' }).click()
    const history = page.getByRole('table', { name: 'History' })
    await expect(history.getByRole('cell', { name: 'campaign_click', exact: true })).toHaveCount(1)
    await expect(history.getByRole('cell', { name: 'campaign_dismiss', exact: true })).toHaveCount(1)
    await page.getByRole('tab', { name: 'Campaign states' }).click()
    const states = page.getByRole('table', { name: 'Campaign states' })
    await expect(states.getByRole('row', { name: new RegExp(`^${CAMPAIGN.name} .* 1 Yes No`) })).toHaveCount(
      1,
    )
  })

  expect(visitor.watch.foreignRequests).toEqual([])
  expect(visitor.watch.pageErrors).toEqual([])
  expect(visitor.watch.consoleErrors).toEqual([])
  expect(await violationsOf(visitor.page)).toEqual([])
  expect(consoleWatch.foreignRequests).toEqual([])
  expect(consoleWatch.pageErrors).toEqual([])
  expect(await violationsOf(page)).toEqual([])
  await visitor.context.close()
  await consoleContext.close()
})
