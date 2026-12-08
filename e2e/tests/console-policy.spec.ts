import { expect, test, type APIResponse } from '@playwright/test'
import { startApi, type ApiProcess } from '../support/api-process.js'
import { signInWithPassword } from '../support/console.js'
import { violationsOf, watchContext } from '../support/watch.js'

const CONSOLE_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "style-src-attr 'none'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'self' about:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

const CONSOLE_HEADERS = {
  'content-security-policy': CONSOLE_POLICY,
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}

interface ProbeWindow {
  ayumiE2eInlineRan?: boolean
}

let api: ApiProcess

test.beforeAll(async () => {
  api = await startApi({ mfa: 'optional', approval: 'off', allowedOrigin: 'http://localhost:9' })
})

test.afterAll(async () => {
  await api.stop()
})

function expectConsoleHeaders(response: APIResponse): void {
  expect(response.status()).toBe(200)
  expect(response.headers()).toMatchObject(CONSOLE_HEADERS)
}

test('the console entry and its assets are served under the console policy', async ({ request }) => {
  const entry = await request.get(`${api.origin}/admin/`)
  expectConsoleHeaders(entry)
  const assets = [...(await entry.text()).matchAll(/\/admin\/assets\/[A-Za-z0-9_.-]+\.(?:js|css)/g)].map(
    (match) => match[0],
  )
  expect(assets.length).toBeGreaterThan(0)
  for (const asset of new Set(assets)) expectConsoleHeaders(await request.get(`${api.origin}${asset}`))
})

test('a remembered theme is applied before the console code has loaded', async ({ browser, request }) => {
  const entry = await (await request.get(`${api.origin}/admin/`)).text()
  const early = /<script src="(\/admin\/assets\/theme-[A-Za-z0-9_-]{8}\.js)"><\/script>\s*<\/head>/.exec(
    entry,
  )?.[1]
  expect(early).toBeDefined()
  expectConsoleHeaders(await request.get(`${api.origin}${early ?? ''}`))
  const context = await browser.newContext({ colorScheme: 'dark' })
  const page = await context.newPage()
  await page.addInitScript(() => {
    localStorage.setItem('ayumi.admin.theme', 'light')
  })
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/admin/assets/*.js', async (route) => {
    if (
      !route
        .request()
        .url()
        .endsWith(early ?? '')
    )
      await held
    await route.continue()
  })
  await page.goto(`${api.origin}/admin/`, { waitUntil: 'commit' })
  await page.locator('#root').waitFor({ state: 'attached' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
    'rgb(244, 243, 239)',
  )
  expect(await page.locator('#root').innerHTML()).toBe('')
  release()
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await context.close()
})

test('the console reports no policy violation while it loads and signs in', async ({ browser }) => {
  const context = await browser.newContext()
  const watch = await watchContext(context, [api.origin])
  const page = await context.newPage()
  await signInWithPassword(page, api.origin, api.owner)
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
  expect(watch.foreignRequests).toEqual([])
  expect(await violationsOf(page)).toEqual([])

  await page.evaluate(() => {
    const script = document.createElement('script')
    script.textContent = 'window.ayumiE2eInlineRan = true'
    document.head.append(script)
  })
  await expect.poll(() => violationsOf(page)).toEqual([expect.stringMatching(/^script-src(-elem)? inline /)])
  expect(await page.evaluate(() => (window as ProbeWindow).ayumiE2eInlineRan ?? false)).toBe(false)
  await context.close()
})
