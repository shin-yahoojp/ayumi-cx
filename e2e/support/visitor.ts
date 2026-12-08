import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { watchContext, type Watch } from './watch.js'

export interface Visitor {
  readonly context: BrowserContext
  readonly page: Page
  readonly watch: Watch
  visitorId(): Promise<string>
}

export async function openVisitor(
  browser: Browser,
  site: { readonly origin: string },
  api: { readonly origin: string },
  path = '/',
): Promise<Visitor> {
  const context = await browser.newContext()
  const watch = await watchContext(context, [site.origin, api.origin])
  const page = await context.newPage()
  await visitPage(page, site.origin, api.origin, path)
  return {
    context,
    page,
    watch,
    visitorId: async () => {
      const id = await page.evaluate(() => localStorage.getItem('ayumi.v'))
      if (id === null) throw new Error('the web client stored no visitor id')
      return id
    },
  }
}

export async function campaignEventsSent(page: Page, type: string): Promise<void> {
  const response = await page.waitForResponse(
    (candidate) =>
      candidate.url().endsWith('/v1/events') &&
      candidate.request().method() === 'POST' &&
      (candidate.request().postData() ?? '').includes(`"type":"${type}"`),
  )
  expect(response.status()).toBe(200)
}

export async function visitPage(
  page: Page,
  siteOrigin: string,
  apiOrigin: string,
  path: string,
): Promise<void> {
  const decided = page.waitForResponse(
    (response) => response.url() === `${apiOrigin}/v1/decide` && response.status() === 200,
  )
  await page.goto(new URL(path, siteOrigin).href)
  await decided
}
