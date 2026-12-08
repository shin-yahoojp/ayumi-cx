import { expect, test, type Page } from '@playwright/test'
import { startApi, type ApiProcess } from '../support/api-process.js'
import {
  confirmLifecycle,
  createCampaign,
  expectCampaignStatus,
  signInWithPassword,
} from '../support/console.js'
import { startTestSite, type TestSite } from '../support/test-site.js'
import { campaignEventsSent, openVisitor } from '../support/visitor.js'
import { violationsOf, watchContext } from '../support/watch.js'

const OUTSIDE = 'https://outside.example.org'

const HOSTILE = {
  name: 'Hostile content',
  html: [
    '<p id="hostile-text">Seasonal tea</p>',
    '<script>window.ayumiE2ePwned = "script"</script>',
    `<img src="${OUTSIDE}/pixel.png" onerror="window.ayumiE2ePwned = 'onerror'" alt="leaf">`,
    `<a id="hostile-link" href="javascript:window.ayumiE2ePwned = 'link'">Open</a>`,
    `<button type="button" data-ayumi-action="click" onclick="window.ayumiE2ePwned = 'onclick'">Go</button>`,
    `<svg onload="window.ayumiE2ePwned = 'svg'"><circle r="4"></circle></svg>`,
    `<iframe src="${OUTSIDE}/frame"></iframe>`,
    `<form action="${OUTSIDE}/collect"><input name="email"></form>`,
  ].join('\n'),
  css: [
    `@import url("${OUTSIDE}/theme.css");`,
    ':host { all: initial; position: fixed; inset: 0; z-index: 2147483647; }',
    'html, body, h1 { display: none !important; color: red !important; }',
    `p { background-image: url("${OUTSIDE}/leaf.png"); position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; }`,
  ].join('\n'),
}

const EXPECTED_REMOVALS = [
  'Removed by the server on the last save',
  'Variant A · HTML',
  'Element script × 1',
  'Address src × 1',
  'Address href × 1',
  'Attribute onclick × 1',
  'Element svg × 1',
  'Element iframe × 1',
  'Element form × 1',
  'Variant A · CSS',
  'Rule @import × 1',
  'Rule selector × 2',
  'Address background-image × 1',
]

interface PwnedWindow {
  ayumiE2ePwned?: string
}

async function executedIn(page: Page): Promise<string[]> {
  const found: string[] = []
  for (const frame of page.frames()) {
    const value = await frame.evaluate(() => (window as PwnedWindow).ayumiE2ePwned ?? null).catch(() => null)
    if (value !== null) found.push(value)
  }
  return found
}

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

test('hostile content is neutralised in the console and on the test page', async ({ browser }) => {
  const consoleContext = await browser.newContext()
  const consoleWatch = await watchContext(consoleContext, [api.origin])
  const page = await consoleContext.newPage()
  await signInWithPassword(page, api.origin, api.owner)
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()

  const campaignId =
    await test.step('the hostile campaign is saved and the console lists the removals', async () => {
      const id = await createCampaign(page, api.origin, HOSTILE)
      const report = page.getByRole('region', { name: 'Removed by the server on the last save' })
      await expect(report).toBeVisible()
      await expect(report).not.toContainText('The server removed nothing.')
      expect(
        (await report.innerText())
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line !== ''),
      ).toEqual(EXPECTED_REMOVALS)
      await expect(page.locator('iframe').first()).toBeAttached()
      expect(await executedIn(page)).toEqual([])
      await confirmLifecycle(page, 'Publish', 'Publish now?')
      await expectCampaignStatus(page, 'Published')
      return id
    })

  const visitor = await openVisitor(browser, site, api)
  const message = visitor.page.locator(`[data-ayumi="${campaignId}"]`)

  await test.step('on the test page nothing executes and the message stays in its box', async () => {
    await expect(message.locator('#ayumi-box')).toBeVisible()
    await expect(message.locator('#hostile-text')).toHaveText('Seasonal tea')
    const shape = await message.evaluate((host) => {
      const frame = host.shadowRoot
      const author = frame?.getElementById('ayumi-content')?.shadowRoot
      const elements = author ? [...author.querySelectorAll('*')] : []
      const corners = [
        [4, 4],
        [innerWidth - 4, 4],
        [4, innerHeight - 4],
        [innerWidth - 4, innerHeight - 4],
      ] as const
      const outside = corners.map(([x, y]) => frame?.elementFromPoint(x, y)?.id ?? 'none')
      return {
        tags: [...new Set(elements.map((element) => element.localName))].sort(),
        handlers: elements.flatMap((element) =>
          [...element.attributes].map((attribute) => attribute.name).filter((name) => /^on/i.test(name)),
        ),
        scriptLinks: elements.filter((element) => /^\s*javascript:/i.test(element.getAttribute('href') ?? ''))
          .length,
        outside,
      }
    })
    expect(shape.tags).not.toContain('script')
    expect(shape.tags).not.toContain('iframe')
    expect(shape.tags).not.toContain('form')
    expect(shape.handlers).toEqual([])
    expect(shape.scriptLinks).toBe(0)
    expect(shape.outside).toEqual(['ayumi-backdrop', 'ayumi-backdrop', 'ayumi-backdrop', 'ayumi-backdrop'])
    await expect(visitor.page.locator('#shop-title')).toBeVisible()
    await expect(visitor.page.locator('#shop-title')).toHaveCSS('color', 'rgb(10, 80, 30)')
    await expect(visitor.page.locator('#shop-text')).toBeVisible()
  })

  await test.step('clicking the neutralised controls runs nothing', async () => {
    const clickSent = campaignEventsSent(visitor.page, 'campaign_click')
    await message.locator('button[data-ayumi-action="click"]').click()
    await clickSent
    await message.locator('#hostile-link').click()
    expect(await executedIn(visitor.page)).toEqual([])
  })

  expect(visitor.watch.dialogs).toEqual([])
  expect(visitor.watch.pageErrors).toEqual([])
  expect(visitor.watch.foreignRequests).toEqual([])
  expect(await violationsOf(visitor.page)).toEqual([])
  expect(consoleWatch.dialogs).toEqual([])
  expect(consoleWatch.pageErrors).toEqual([])
  expect(consoleWatch.foreignRequests).toEqual([])
  expect(await violationsOf(page)).toEqual([])
  expect(await executedIn(page)).toEqual([])
  await visitor.context.close()
  await consoleContext.close()
})
