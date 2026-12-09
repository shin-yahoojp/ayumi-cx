import { expect, test, type Page } from '@playwright/test'
import { freePort, startApi, type ApiProcess } from '../support/api-process.js'
import { startFakeIssuer, type FakeIssuer } from '../support/fake-issuer.js'
import { violationsOf, watchContext, type Watch } from '../support/watch.js'

const CLIENT_ID = 'ayumi-console'
const CLIENT_SECRET = 'e2e-client-secret-0123456789'
const SIGN_IN_BUTTON = 'Sign in with your company account'

let api: ApiProcess
let issuer: FakeIssuer

test.beforeAll(async () => {
  const apiPort = await freePort()
  issuer = await startFakeIssuer({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    redirectUri: `http://127.0.0.1:${String(apiPort)}/admin/`,
  })
  api = await startApi({
    mfa: 'optional',
    approval: 'off',
    allowedOrigin: 'https://shop.example.com',
    port: apiPort,
    singleSignOn: {
      issuer: issuer.issuer,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      passwordSignIn: 'off',
    },
  })
})

test.afterAll(async () => {
  await api.stop()
  await issuer.stop()
})

async function openConsole(page: Page): Promise<void> {
  await page.goto(`${api.origin}/admin/`)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByText('Signing in with a password is turned off in this environment.')).toBeVisible()
  await expect(page.getByLabel('Password')).toHaveCount(0)
}

async function expectClean(page: Page, watch: Watch): Promise<void> {
  expect(await violationsOf(page)).toEqual([])
  expect(watch.foreignRequests).toEqual([])
  expect(watch.pageErrors).toEqual([])
}

test('an existing operator signs in through the company account and the code leaves the address', async ({
  browser,
}) => {
  const context = await browser.newContext()
  const watch = await watchContext(context, [api.origin, issuer.origin])
  const page = await context.newPage()
  issuer.signInAs(api.owner.email)
  const before = issuer.tokenRequests

  await openConsole(page)
  await page.getByRole('button', { name: SIGN_IN_BUTTON }).click()

  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
  expect(new URL(page.url()).search).toBe('')
  expect(issuer.tokenRequests).toBe(before + 1)
  const cookies = await context.cookies(api.origin)
  expect(cookies.map((cookie) => cookie.name)).not.toContain('ayumi_sso')
  await expectClean(page, watch)

  await page.goBack()
  await expect(page).not.toHaveURL(/[?&]code=/)
  await context.close()
})

test('an address without an operator account is refused in plain words', async ({ browser }) => {
  const context = await browser.newContext()
  const watch = await watchContext(context, [api.origin, issuer.origin])
  const page = await context.newPage()
  issuer.signInAs('stranger@example.org')

  await openConsole(page)
  await page.getByRole('button', { name: SIGN_IN_BUTTON }).click()

  await expect(page.getByText(/this e-mail address has no operator account/)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  expect(new URL(page.url()).search).toBe('')
  await expectClean(page, watch)
  await context.close()
})

test('a cancelled company sign-in returns to the sign-in screen', async ({ browser }) => {
  const context = await browser.newContext()
  const watch = await watchContext(context, [api.origin, issuer.origin])
  const page = await context.newPage()
  issuer.cancelNextSignIn()
  const before = issuer.tokenRequests

  await openConsole(page)
  await page.getByRole('button', { name: SIGN_IN_BUTTON }).click()

  await expect(page.getByText(/was cancelled or did not finish/)).toBeVisible()
  expect(issuer.tokenRequests).toBe(before)
  await expectClean(page, watch)
  await context.close()
})

test('a password is refused for an operator other than the recovery owner while password sign-in is off', async ({
  request,
}) => {
  const response = await request.post(`${api.origin}/v1/admin/auth/login`, {
    headers: { Origin: api.origin },
    data: { email: api.owner.email, password: api.owner.password },
  })
  expect(response.status()).toBe(401)
})
