import { expect, test, type CDPSession, type Page } from '@playwright/test'
import { startApi, type ApiProcess } from '../support/api-process.js'
import { signInWithPassword } from '../support/console.js'
import { violationsOf, watchContext } from '../support/watch.js'

let api: ApiProcess

test.beforeAll(async () => {
  api = await startApi({
    mfa: 'required',
    approval: 'off',
    allowedOrigin: 'https://shop.example.com',
    publicHost: 'localhost',
  })
})

test.afterAll(async () => {
  await api.stop()
})

interface VirtualAuthenticator {
  readonly cdp: CDPSession
  readonly authenticatorId: string
}

async function addVirtualAuthenticator(page: Page): Promise<VirtualAuthenticator> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  return { cdp, authenticatorId }
}

async function storedCredentials(authenticator: VirtualAuthenticator) {
  const { credentials } = await authenticator.cdp.send('WebAuthn.getCredentials', {
    authenticatorId: authenticator.authenticatorId,
  })
  return credentials
}

async function storeRecoveryCodes(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Recovery codes' })).toBeVisible()
  const codes = (await page.getByRole('textbox', { name: 'All recovery codes' }).inputValue())
    .split(/\s+/)
    .filter((code) => code !== '')
  expect(codes).toHaveLength(10)
  await page.getByRole('checkbox', { name: 'I have stored the recovery codes in a safe place' }).check()
  await page.getByRole('button', { name: 'Continue' }).click()
}

test('an operator registers a passkey, signs in with it and confirms a sensitive action with it', async ({
  browser,
}) => {
  const context = await browser.newContext()
  const watch = await watchContext(context, [api.origin])
  const page = await context.newPage()
  const authenticator = await addVirtualAuthenticator(page)

  await signInWithPassword(page, api.origin, api.owner)
  await expect(page.getByRole('heading', { name: 'Set up the second factor' })).toBeVisible()
  await page.getByRole('textbox', { name: /^Name of the passkey/ }).fill('Virtual key')
  await page.getByRole('button', { name: 'Register a passkey' }).click()
  await storeRecoveryCodes(page)
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
  const [registered] = await storedCredentials(authenticator)
  expect(registered?.rpId).toBe('localhost')

  await page.getByRole('button', { name: /^Account menu for/ }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

  await signInWithPassword(page, api.origin, api.owner)
  await expect(page.getByRole('heading', { name: 'Second factor' })).toBeVisible()
  await page.getByRole('button', { name: 'Confirm with a passkey' }).click()
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
  const [used] = await storedCredentials(authenticator)
  expect(used?.signCount).toBeGreaterThan(registered?.signCount ?? 0)

  await page.goto(`${api.origin}/admin/#/account`)
  const passkeys = page.getByRole('table', { name: 'Passkeys' })
  await expect(passkeys.getByText('Virtual key')).toBeVisible()
  await expect(passkeys.getByRole('button', { name: /Delete passkey/ })).toHaveCount(0)

  let refusedOnce = false
  await page.route('**/v1/admin/auth/mfa/recovery-codes', async (route) => {
    if (refusedOnce) {
      await route.continue()
      return
    }
    refusedOnce = true
    await route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'reauth_required', message: 'Re-authentication is required', requestId: 'e2e-reauth' },
      }),
    })
  })
  await page.getByRole('button', { name: 'Create new recovery codes' }).click()
  await page
    .getByRole('alertdialog', { name: 'Create new recovery codes' })
    .getByRole('button', { name: 'Create new codes' })
    .click()
  const prompt = page.getByRole('dialog', { name: 'Confirm it is you' })
  await expect(prompt).toBeVisible()
  await expect(prompt.getByLabel(/Code from your authenticator app/)).toHaveCount(0)
  await prompt.getByLabel('Password').fill(api.owner.password)
  await prompt.getByRole('button', { name: 'Confirm with a passkey' }).click()
  await expect(prompt).toBeHidden()
  await storeRecoveryCodes(page)
  const [reauthenticated] = await storedCredentials(authenticator)
  expect(reauthenticated?.signCount).toBeGreaterThan(used?.signCount ?? 0)

  expect(await violationsOf(page)).toEqual([])
  expect(watch.foreignRequests).toEqual([])
  expect(watch.pageErrors).toEqual([])
  await context.close()
})
