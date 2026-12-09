import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { randomPassword, runPushWorkerOnce, startApi, type ApiProcess } from '../support/api-process.js'
import { inviteOperator, redeemInvitation, signInWithPassword } from '../support/console.js'
import { startFakeFcm, type FakeFcm } from '../support/fake-fcm.js'
import { startFakeSts, type FakeSts } from '../support/fake-sts.js'

const PROJECT_ID = 'example-push'
const AUDIENCE =
  '//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi-pool/providers/ayumi-aws'
const AWS_SECRET = `examplesecret${randomBytes(8).toString('hex')}`
const TOKEN_KEPT = `kept-${randomBytes(24).toString('hex')}`
const TOKEN_GONE = `gone-${randomBytes(24).toString('hex')}`

interface AppDevice {
  readonly platform: 'ios' | 'android'
  readonly clientKey: string
  readonly visitorId: string
  readonly sessionId: string
}

let directory: string
let sts: FakeSts
let fcm: FakeFcm
let api: ApiProcess
const iosKey = `ck_ios_${randomBytes(16).toString('hex')}`
const androidKey = `ck_android_${randomBytes(16).toString('hex')}`

test.beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'ayumi-e2e-push-'))
  sts = await startFakeSts({ audience: AUDIENCE, forbidden: [AWS_SECRET] })
  fcm = await startFakeFcm({
    projectId: PROJECT_ID,
    accessToken: sts.accessToken,
    outcomes: { [TOKEN_KEPT]: 'sent', [TOKEN_GONE]: 'unregistered' },
  })
  api = await startApi({
    mfa: 'optional',
    approval: 'required',
    allowedOrigin: 'https://shop.example.com',
    environment: {
      AYUMI_STORAGE: 'sqlite',
      AYUMI_SQLITE_PATH: join(directory, 'ayumi.sqlite'),
      AYUMI_CLIENT_KEY_IOS: iosKey,
      AYUMI_CLIENT_KEY_ANDROID: androidKey,
      AYUMI_PUSH_FCM_PROJECT_ID: PROJECT_ID,
      AYUMI_PUSH_CREDENTIALS: 'aws',
      AYUMI_PUSH_WIF_AUDIENCE: AUDIENCE,
      AYUMI_PUSH_TICK_MINUTES: '15',
      AYUMI_PUSH_FCM_ORIGIN: fcm.origin,
      AYUMI_PUSH_STS_ORIGIN: sts.origin,
      AWS_REGION: 'us-east-1',
      AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
      AWS_SECRET_ACCESS_KEY: AWS_SECRET,
    },
  })
})

test.afterAll(async () => {
  await api.stop()
  await fcm.stop()
  await sts.stop()
  rmSync(directory, { recursive: true, force: true })
})

function appDevice(platform: 'ios' | 'android'): AppDevice {
  return {
    platform,
    clientKey: platform === 'ios' ? iosKey : androidKey,
    visitorId: randomUUID(),
    sessionId: randomUUID(),
  }
}

function postFromApp(device: AppDevice, path: string, fields: Record<string, unknown>): Promise<Response> {
  return fetch(`${api.origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({
      clientKey: device.clientKey,
      platform: device.platform,
      visitorId: device.visitorId,
      ...fields,
    }),
  })
}

function sendEvent(device: AppDevice, event: Record<string, unknown>): Promise<Response> {
  const now = new Date().toISOString()
  return postFromApp(device, '/v1/events', {
    clientVersion: '1.0.0',
    clientTime: now,
    events: [{ timestamp: now, sessionId: device.sessionId, ...event }],
  })
}

async function register(device: AppDevice, token: string): Promise<void> {
  expect((await sendEvent(device, { id: randomUUID(), type: 'session_start' })).status).toBe(200)
  expect((await postFromApp(device, '/v1/push/devices', { token })).status).toBe(204)
}

function counter(page: Page, label: string) {
  return page
    .locator('dt')
    .filter({ hasText: new RegExp(`^${label}$`) })
    .locator('xpath=following-sibling::dd[1]')
}

test('push: two operators approve a notification, the worker sends it through the fakes, and opens are counted once', async ({
  browser,
}) => {
  const kept = appDevice('ios')
  const gone = appDevice('android')
  await test.step('two app devices register after their first events', async () => {
    await register(kept, TOKEN_KEPT)
    await register(gone, TOKEN_GONE)
  })

  const ownerContext = await browser.newContext()
  const owner = await ownerContext.newPage()
  const editorContext = await browser.newContext()
  const editor = await editorContext.newPage()
  const editorAccount = { email: 'editor@example.com', password: randomPassword() }

  await test.step('the owner signs in and invites an editor', async () => {
    await signInWithPassword(owner, api.origin, api.owner)
    await expect(
      owner.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Push notifications' }),
    ).toBeVisible()
    const link = await inviteOperator(owner, editorAccount.email, 'Editor')
    await redeemInvitation(editor, link, editorAccount.password)
    await signInWithPassword(editor, api.origin, editorAccount)
    await expect(editor.getByRole('heading', { name: 'Check who issued your credentials' })).toBeVisible()
    await editor.getByRole('button', { name: 'Continue' }).click()
    await expect(editor.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
  })

  const pushId = await test.step('the editor writes the notification and asks for approval', async () => {
    await editor.goto(`${api.origin}/admin/#/push/new`)
    await expect(editor.getByRole('heading', { name: 'New push notification', level: 1 })).toBeVisible()
    await editor.getByRole('textbox', { name: /^Name/ }).fill('Winter sale')
    await editor.getByRole('textbox', { name: /^Title/ }).fill('Sale starts today')
    await editor.getByRole('textbox', { name: /^Text/ }).fill('Ten percent off all week')
    await editor.getByRole('button', { name: 'Save', exact: true }).click()
    await editor.waitForURL(/#\/push\/psh_[A-Za-z0-9_-]+$/)
    const id = new URL(editor.url()).hash.replace('#/push/', '')
    await expect(editor.getByText(/1 iOS devices and 1 Android devices are registered now/)).toBeVisible()
    await editor.getByRole('button', { name: 'Ask for approval' }).click()
    await expect(editor.getByText('Waiting for approval')).toBeVisible()
    await expect(editor.getByRole('button', { name: 'Approve and send' })).toHaveCount(0)
    return id
  })

  await test.step('the owner approves it', async () => {
    await owner.goto(`${api.origin}/admin/#/push/${pushId}`)
    await owner.getByRole('button', { name: 'Approve and send' }).click()
    const dialog = owner.getByRole('alertdialog', { name: 'Send this notification?' })
    await dialog.getByRole('button', { name: 'Approve and send' }).click()
    await expect(owner.getByText('Will be sent')).toBeVisible()
  })

  await test.step('one run of the worker sends exactly one message per device with the federated token', async () => {
    const run = await runPushWorkerOnce(api)
    expect(run.code, run.output).toBe(0)
    expect(run.output).not.toContain(AWS_SECRET)
    expect(run.output).not.toContain(TOKEN_KEPT)
    expect(sts.problems).toEqual([])
    expect(sts.exchanges()).toBeGreaterThan(0)
    expect(fcm.messages.map((message) => message.token).sort()).toEqual([TOKEN_GONE, TOKEN_KEPT].sort())
    for (const message of fcm.messages) {
      expect(message.authorization).toBe(`Bearer ${sts.accessToken}`)
      expect(message.title).toBe('Sale starts today')
      expect(message.body).toBe('Ten percent off all week')
      expect(message.data.ayumi).toMatch(/\S/)
    }
    const again = await runPushWorkerOnce(api)
    expect(again.code, again.output).toBe(0)
    expect(fcm.messages).toHaveLength(2)
  })

  await test.step('the refused registration is gone and the report adds up', async () => {
    await owner.reload()
    await expect(owner.getByText('Sent', { exact: true })).toBeVisible()
    await expect(owner.getByText(/1 iOS devices and 0 Android devices are registered now/)).toBeVisible()
    await expect(counter(owner, 'Accepted for delivery')).toHaveText('1')
    await expect(counter(owner, 'Registrations removed because the app was removed')).toHaveText('1')
    await expect(counter(owner, 'Opened')).toHaveText('0')
  })

  await test.step('an open counts once, a replay does not count again', async () => {
    const token = fcm.messages.find((message) => message.token === TOKEN_KEPT)?.data.ayumi
    expect(token).toBeDefined()
    const open = { id: randomUUID(), type: 'push_open', token }
    expect((await sendEvent(kept, open)).status).toBe(200)
    expect((await sendEvent(kept, open)).status).toBe(200)
    await expect(async () => {
      await owner.reload()
      await expect(counter(owner, 'Opened')).toHaveText('1', { timeout: 1000 })
    }).toPass()
  })

  await ownerContext.close()
  await editorContext.close()
})
