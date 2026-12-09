import { expect, type Page } from '@playwright/test'
import { totpCode, totpStep } from '@ayumi-cx/core'
import type { Operator } from './api-process.js'

export interface CampaignDraft {
  readonly name: string
  readonly html: string
  readonly css: string
  readonly pathPrefix?: string
  readonly scrollPercent?: number
}

export async function signInWithPassword(page: Page, apiOrigin: string, operator: Operator): Promise<void> {
  await page.goto(`${apiOrigin}/admin/`)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await page.getByLabel('E-mail address').fill(operator.email)
  await page.getByLabel('Password').fill(operator.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

async function fillCodeEditor(page: Page, label: string, text: string): Promise<void> {
  const editor = page.getByRole('textbox', { name: label, exact: true })
  await editor.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Delete')
  await editor.fill(text)
  await expect(editor).toHaveText(text.replace(/\n/g, ''))
}

async function addPageRule(page: Page, pathPrefix: string): Promise<void> {
  const include = page.getByRole('group', { name: 'Show only on', exact: true })
  await include.getByRole('button', { name: 'Add rule' }).click()
  const rule = include.getByRole('group', { name: 'Rule 1', exact: true })
  await expect(rule.getByRole('combobox', { name: 'Compare' })).toHaveValue('path')
  await expect(rule.getByRole('combobox', { name: 'Condition' })).toHaveValue('starts_with')
  await rule.getByRole('textbox', { name: 'Value' }).fill(pathPrefix)
}

async function chooseScrollTrigger(page: Page, percent: number): Promise<void> {
  await page.getByRole('radio', { name: /^After scrolling/ }).check()
  await page.getByRole('textbox', { name: 'Percent of the page scrolled' }).fill(String(percent))
}

export async function createCampaign(page: Page, apiOrigin: string, draft: CampaignDraft): Promise<string> {
  await page.goto(`${apiOrigin}/admin/#/campaigns/new`)
  await page
    .getByRole('dialog', { name: 'Templates' })
    .getByRole('button', { name: 'Start from blank' })
    .click()
  await expect(page.getByRole('heading', { name: 'New campaign', level: 1 })).toBeVisible()
  await page.getByRole('textbox', { name: /^Name/ }).fill(draft.name)
  await page.getByRole('textbox', { name: 'Share of visitors (%)' }).fill('100')
  await fillCodeEditor(page, 'HTML of Variant A', draft.html)
  await page
    .locator('label')
    .filter({ has: page.getByRole('radio', { name: 'CSS', exact: true }) })
    .click()
  await fillCodeEditor(page, 'CSS of Variant A', draft.css)
  if (draft.pathPrefix !== undefined) await addPageRule(page, draft.pathPrefix)
  if (draft.scrollPercent !== undefined) await chooseScrollTrigger(page, draft.scrollPercent)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForURL(/#\/campaigns\/cmp_[A-Za-z0-9_-]+$/)
  const id = new URL(page.url()).hash.replace('#/campaigns/', '')
  return id
}

export async function confirmLifecycle(page: Page, button: string, dialogTitle: string): Promise<void> {
  await page.getByRole('toolbar', { name: 'Campaign actions' }).getByRole('button', { name: button }).click()
  const dialog = page.getByRole('alertdialog', { name: dialogTitle })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: button }).click()
  await expect(dialog).toBeHidden()
  if (button === 'Publish' || button === 'Approve and publish') {
    const published = page.getByRole('dialog', { name: 'Published.' })
    await expect(published).toBeVisible()
    await published.getByRole('button', { name: 'Close' }).click()
    await expect(published).toBeHidden()
  }
}

export async function expectCampaignStatus(
  page: Page,
  status: 'Draft' | 'In review' | 'Published',
): Promise<void> {
  await expect(page.getByRole('img', { name: new RegExp(`^Progress: now ${status}\\.`) })).toBeVisible()
}

export async function enrollSecondFactor(page: Page): Promise<string[]> {
  await expect(page.getByRole('heading', { name: 'Set up the second factor' })).toBeVisible()
  await page.getByRole('button', { name: 'Set up an authenticator app instead' }).click()
  await page.getByRole('button', { name: 'Show the setup code' }).click()
  const key = page.getByRole('textbox', { name: 'Key for manual entry' })
  await expect(key).not.toHaveValue('')
  const secret = (await key.inputValue()).replace(/\s+/g, '')
  await page
    .getByRole('textbox', { name: 'Code shown by the app' })
    .fill(await totpCode(secret, totpStep(Date.now())))
  await page.getByRole('button', { name: 'Confirm' }).click()
  await expect(page.getByRole('heading', { name: 'Recovery codes' })).toBeVisible()
  const codes = (await page.getByRole('textbox', { name: 'All recovery codes' }).inputValue())
    .split(/\s+/)
    .filter((code) => code !== '')
  expect(codes).toHaveLength(10)
  await page.getByRole('checkbox', { name: 'I have stored the recovery codes in a safe place' }).check()
  await page.getByRole('button', { name: 'Continue' }).click()
  return codes
}

export async function inviteOperator(page: Page, email: string, role: string): Promise<string> {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Team' }).click()
  await page.getByRole('button', { name: 'Invite operator' }).click()
  const dialog = page.getByRole('dialog', { name: 'Invite an operator' })
  await dialog.getByRole('textbox', { name: /^E-mail address/ }).fill(email)
  await dialog.getByRole('combobox', { name: /^Role/ }).selectOption({ label: role })
  await dialog.getByRole('button', { name: 'Create invitation' }).click()
  const linkDialog = page.getByRole('dialog', { name: 'Invitation link' })
  const link = linkDialog.getByRole('textbox', { name: 'Link' })
  await expect(link).toHaveValue(/#\/redeem\?token=/)
  const value = await link.inputValue()
  await linkDialog.getByRole('button', { name: 'Close' }).click()
  return value
}

export async function redeemInvitation(page: Page, link: string, password: string): Promise<void> {
  await page.goto(link)
  await expect(page.getByRole('heading', { name: 'Accept your invitation' })).toBeVisible()
  await page.getByRole('textbox', { name: /^New password/ }).fill(password)
  await page.getByRole('textbox', { name: /^Repeat the new password/ }).fill(password)
  await page.getByRole('button', { name: 'Set password' }).click()
  await expect(page.getByText('Your password is set. Sign in to continue.')).toBeVisible()
}
