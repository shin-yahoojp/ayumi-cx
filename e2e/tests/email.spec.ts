import { expect, test } from '@playwright/test'
import { startApi } from '../support/api-process.js'
import { signInWithPassword } from '../support/console.js'

test('review a subscriber email in the console and approve the saved draft', async ({ page }) => {
  const api = await startApi({
    mfa: 'optional',
    approval: 'off',
    allowedOrigin: 'https://shop.example.com',
    email: true,
  })
  try {
    await signInWithPassword(page, api.origin, api.owner)
    await page.getByRole('link', { name: 'Email campaigns' }).click()
    await expect(page.getByText('sender@example.org')).toBeVisible()
    await page.getByLabel('Subject').fill('December news')
    await page.getByRole('textbox', { name: /^Message/ }).fill('News for subscribers')
    await page.getByRole('button', { name: 'Save draft' }).click()
    await expect(page.getByRole('heading', { name: 'December news' })).toBeVisible()
    await page.getByRole('button', { name: 'Approve delivery' }).click()
    await expect(page.getByText('Approved for delivery', { exact: false })).toBeVisible()
    await page.reload()
    await expect(page.getByText('Approved for delivery', { exact: false })).toBeVisible()
  } finally {
    await api.stop()
  }
})
