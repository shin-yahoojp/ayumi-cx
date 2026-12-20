import type { PushCampaign, PushReport, PushTest } from '@ayumi-cx/core'
import { describe, expect, it, vi } from 'vitest'
import type { LogFields, Logger } from '../../src/kernel/ports/logger.js'
import type { PushGateway, PushMessage, PushOutcome } from '../../src/kernel/ports/push-gateway.js'
import { createPushWorker } from '../../src/modules/push/worker.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import { createVisitor, uniqueId } from '../support/ingestion.js'
import type { TestVisitor } from '../support/ingestion.js'

const PUSH_ENVIRONMENT = {
  AYUMI_PUSH_FCM_PROJECT_ID: 'example-push',
  AYUMI_PUSH_CREDENTIALS: 'gcp',
  AYUMI_PUBLISH_APPROVAL: 'off',
}

const TOKEN_A = `token-a:${'A'.repeat(140)}`
const TOKEN_B = `token-b:${'B'.repeat(140)}`

function definition(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    platforms: ['ios', 'android'],
    audience: 'all',
    segments: { include: [], includeMode: 'any', exclude: [] },
    content: { title: 'Spring sale', body: 'Ten percent off this week.', link: 'https://example.com/sale' },
    sendAt: null,
    frequency: { maxMessages: 1, windowHours: 24 },
    ...overrides,
  }
}

interface FakeGateway extends PushGateway {
  readonly messages: PushMessage[]
}

function fakeGateway(answer: (message: PushMessage) => PushOutcome = () => ({ kind: 'sent' })): FakeGateway {
  const messages: PushMessage[] = []
  return {
    messages,
    send(message) {
      messages.push(message)
      return Promise.resolve(answer(message))
    },
  }
}

interface LogLine {
  event: string
  fields: LogFields
}

function recordingLogger(lines: LogLine[]): Logger {
  const write = (event: string, fields: LogFields = {}) => {
    lines.push({ event, fields })
  }
  const logger: Logger = { debug: write, info: write, warn: write, error: write, child: () => logger }
  return logger
}

function worker(test: TestApplication, gateway: PushGateway, logger: Logger = test.deps.logger) {
  const tokenKey = test.secrets.tokenKeys[0]
  if (tokenKey === undefined) throw new Error('no token key')
  return createPushWorker({
    config: test.config,
    clock: test.clock,
    random: test.random,
    logger,
    push: test.deps.repositories.push,
    profiles: test.deps.repositories.profiles,
    auditLog: test.deps.auditLog,
    keys: { pushField: test.secrets.keys.pushField, pushReceipt: test.secrets.keys.pushReceipt },
    tokenKey,
    gateway,
    sleep: (ms) => {
      test.clock.advance(ms)
      return Promise.resolve()
    },
  })
}

async function pushApplication(environment: Record<string, string> = {}): Promise<TestApplication> {
  return createTestApplication({ environment: { ...PUSH_ENVIRONMENT, ...environment } })
}

async function registeredVisitor(test: TestApplication, token: string, platform: 'ios' | 'android' = 'ios') {
  const visitor = createVisitor(test, { platform })
  expect((await visitor.send([visitor.sessionStart()])).status).toBe(200)
  const response = await register(visitor, token)
  expect(response.status).toBe(204)
  return visitor
}

function register(visitor: TestVisitor, token: string | null): Promise<Response> {
  return visitor.post('/v1/push/devices', { visitorId: visitor.visitorId, token })
}

async function owner(test: TestApplication) {
  return test.operator(await test.signIn({ role: 'owner' }))
}

async function created(
  test: TestApplication,
  overrides: Record<string, unknown> = {},
): Promise<PushCampaign> {
  const requests = await owner(test)
  const response = await requests.post('/v1/admin/push-campaigns', {
    name: 'Spring',
    definition: definition(overrides),
  })
  expect(response.status).toBe(201)
  return ((await response.json()) as { pushCampaign: PushCampaign }).pushCampaign
}

async function published(
  test: TestApplication,
  overrides: Record<string, unknown> = {},
): Promise<PushCampaign> {
  const campaign = await created(test, overrides)
  const requests = await owner(test)
  const response = await requests.post(`/v1/admin/push-campaigns/${campaign.id}/publish`, {
    version: campaign.version,
  })
  expect(response.status).toBe(200)
  return ((await response.json()) as { pushCampaign: PushCampaign }).pushCampaign
}

describe('push device registration', () => {
  it('answers 404 while push is not configured and writes nothing', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test, { platform: 'ios' })
    test.store.resetCalls()
    expect((await register(visitor, TOKEN_A)).status).toBe(404)
    expect(test.store.writes()).toBe(0)
  })

  it('refuses the web, an unknown visitor and a malformed token', async () => {
    const test = await pushApplication()
    const web = createVisitor(test, { platform: 'web' })
    expect((await register(web, TOKEN_A)).status).toBe(403)
    const unknown = createVisitor(test, { platform: 'ios' })
    test.store.resetCalls()
    expect((await register(unknown, TOKEN_A)).status).toBe(409)
    expect(test.store.writes()).toBe(0)
    expect((await register(unknown, 'short')).status).toBe(400)
  })

  it('stores the token encrypted, skips a repeat within a day and moves a token to its new visitor', async () => {
    const test = await pushApplication()
    const first = await registeredVisitor(test, TOKEN_A)
    const stored = await test.deps.repositories.push.device(first.visitorId)
    expect(stored?.value.t.startsWith('t1.')).toBe(true)
    expect(JSON.stringify(stored)).not.toContain(TOKEN_A)
    expect(test.logs.some((line) => JSON.stringify(line).includes(TOKEN_A))).toBe(false)
    test.store.resetCalls()
    expect((await register(first, TOKEN_A)).status).toBe(204)
    expect(test.store.writes()).toBe(0)
    const second = await registeredVisitor(test, TOKEN_A)
    expect(await test.deps.repositories.push.device(first.visitorId)).toBeNull()
    expect(await test.deps.repositories.push.device(second.visitorId)).not.toBeNull()
    expect(await test.deps.repositories.push.guardCounts()).toEqual({ ios: 1, android: 0 })
  })

  it('removes the registration with a null token', async () => {
    const test = await pushApplication()
    const visitor = await registeredVisitor(test, TOKEN_A)
    expect((await register(visitor, null)).status).toBe(204)
    expect(await test.deps.repositories.push.device(visitor.visitorId)).toBeNull()
    expect(await test.deps.repositories.push.guardCounts()).toEqual({ ios: 0, android: 0 })
  })

  it('refuses a new device beyond the environment cap', async () => {
    const test = await pushApplication({ AYUMI_PUSH_MAX_DEVICES: '1' })
    await registeredVisitor(test, TOKEN_A)
    const visitor = createVisitor(test, { platform: 'android' })
    await visitor.send([visitor.sessionStart()])
    const response = await register(visitor, TOKEN_B)
    expect(response.status).toBe(409)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('limit_exceeded')
  })

  it('limits registrations per client key and visitor', async () => {
    const test = await pushApplication()
    const visitor = await registeredVisitor(test, TOKEN_A)
    expect((await register(visitor, TOKEN_B)).status).toBe(204)
    expect((await register(visitor, TOKEN_A)).status).toBe(204)
    expect((await register(visitor, TOKEN_B)).status).toBe(429)
  })

  it('answers 503 and keeps no partial index when the store fails', async () => {
    const test = await pushApplication()
    const visitor = createVisitor(test, { platform: 'ios' })
    await visitor.send([visitor.sessionStart()])
    test.store.failNext('put', { when: (call) => call.pk?.startsWith('PUSH_DEVICE#') === true })
    expect((await register(visitor, TOKEN_A)).status).toBe(503)
    expect(await test.deps.repositories.push.device(visitor.visitorId)).toBeNull()
  })
})

describe('push campaigns', () => {
  it('answers 404 on every push route while push is not configured', async () => {
    const test = await createTestApplication()
    const requests = await owner(test)
    expect((await requests.get('/v1/admin/push-campaigns')).status).toBe(404)
    expect((await requests.get('/v1/admin/push/status')).status).toBe(404)
  })

  it('refuses content with a template marker and keeps the draft editable', async () => {
    const test = await pushApplication()
    const requests = await owner(test)
    const bad = await requests.post('/v1/admin/push-campaigns', {
      name: 'Bad',
      definition: definition({ content: { title: 'Hi {{name}}', body: 'Body' } }),
    })
    expect(bad.status).toBe(400)
    const campaign = await created(test)
    const updated = await requests.put(`/v1/admin/push-campaigns/${campaign.id}`, {
      name: 'Renamed',
      definition: definition(),
      version: campaign.version,
    })
    expect(updated.status).toBe(200)
    const read = await requests.get(`/v1/admin/push-campaigns/${campaign.id}`)
    const body = (await read.json()) as { pushCampaign: PushCampaign; registeredDevices: unknown }
    expect(body.pushCampaign.name).toBe('Renamed')
    expect(body.registeredDevices).toEqual({ ios: 0, android: 0 })
  })

  it('needs approval when approval is required', async () => {
    const test = await pushApplication({ AYUMI_PUBLISH_APPROVAL: 'required' })
    const campaign = await created(test)
    const requests = await owner(test)
    const response = await requests.post(`/v1/admin/push-campaigns/${campaign.id}/publish`, {
      version: campaign.version,
    })
    expect(response.status).toBe(409)
  })

  it('sends once to every device, caps the next send and reports the totals', async () => {
    const test = await pushApplication()
    await registeredVisitor(test, TOKEN_A)
    await registeredVisitor(test, TOKEN_B, 'android')
    const campaign = await published(test)
    expect(campaign.status).toBe('scheduled')
    const gateway = fakeGateway()
    await worker(test, gateway).tick()
    expect(gateway.messages.map((message) => message.token).sort()).toEqual([TOKEN_A, TOKEN_B])
    expect(gateway.messages[0]?.data.ayumi_link).toBe('https://example.com/sale')
    expect(gateway.messages[0]?.collapseId).toBe(campaign.id)
    const requests = await owner(test)
    const report = (await (
      await requests.get(`/v1/admin/analytics/push-campaigns/${campaign.id}`)
    ).json()) as PushReport
    expect(report.status).toBe('sent')
    expect(report.totals.sent).toBe(2)
    expect(report.totals.examined).toBe(2)

    const next = await published(test)
    const again = fakeGateway()
    await worker(test, again).tick()
    expect(again.messages).toHaveLength(0)
    const capped = (await (
      await requests.get(`/v1/admin/analytics/push-campaigns/${next.id}`)
    ).json()) as PushReport
    expect(capped.totals.capped).toBe(2)
    expect(capped.status).toBe('sent')
  })

  it('removes a device whose token is unregistered and fails a send whose payload is refused', async () => {
    const test = await pushApplication()
    const gone = await registeredVisitor(test, TOKEN_A)
    await published(test, { platforms: ['ios'] })
    await worker(
      test,
      fakeGateway(() => ({ kind: 'unregistered' })),
    ).tick()
    expect(await test.deps.repositories.push.device(gone.visitorId)).toBeNull()
    expect(await test.deps.repositories.push.guardCounts()).toEqual({ ios: 0, android: 0 })

    await registeredVisitor(test, TOKEN_B)
    const refused = await published(test, {
      platforms: ['ios'],
      frequency: { maxMessages: 5, windowHours: 1 },
    })
    await worker(
      test,
      fakeGateway(() => ({ kind: 'invalid_argument' })),
    ).tick()
    const stored = await test.deps.repositories.push.getCampaign(refused.id)
    expect(stored?.campaign.status).toBe('failed')
    expect(stored?.campaign.send?.failureReason).toBe('invalid_message')
  })

  it('fails a refused send and logs where the refusal came from', async () => {
    const test = await pushApplication()
    const visitor = await registeredVisitor(test, TOKEN_A)
    const campaign = await published(test, { platforms: ['ios'] })
    const lines: LogLine[] = []
    await worker(
      test,
      fakeGateway(() => ({ kind: 'not_authorized', detail: 'fcm 403 PERMISSION_DENIED' })),
      recordingLogger(lines),
    ).tick()
    const stored = await test.deps.repositories.push.getCampaign(campaign.id)
    expect(stored?.campaign.status).toBe('failed')
    expect(stored?.campaign.send?.failureReason).toBe('not_authorized')
    expect(lines.filter((line) => line.event === 'push_send_not_authorized')).toEqual([
      {
        event: 'push_send_not_authorized',
        fields: { pushCampaignId: campaign.id, detail: 'fcm 403 PERMISSION_DENIED' },
      },
    ])
    expect(JSON.stringify(lines)).not.toContain(visitor.visitorId)
  })

  it('lets one tick work at a time, so an overlapping tick sends nothing', async () => {
    const test = await pushApplication()
    await registeredVisitor(test, TOKEN_A)
    const first = await published(test, { platforms: ['ios'], frequency: { maxMessages: 5, windowHours: 1 } })
    const second = await published(test, {
      platforms: ['ios'],
      frequency: { maxMessages: 5, windowHours: 1 },
    })
    const titles: string[] = []
    let release = (): void => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const gateway: PushGateway = {
      async send(message) {
        titles.push(message.title)
        await held
        return { kind: 'sent' }
      },
    }
    const running = worker(test, gateway).tick()
    await vi.waitFor(() => {
      expect(titles).toHaveLength(1)
    })
    expect(await worker(test, gateway).tick()).toEqual({ tests: 0, sends: 0 })
    expect(titles).toHaveLength(1)
    release()
    await running
    expect(titles).toHaveLength(2)
    const sent = await Promise.all(
      [first.id, second.id].map((id) => test.deps.repositories.push.getCampaign(id)),
    )
    expect(sent.map((stored) => stored?.campaign.status)).toEqual(['sent', 'sent'])
    expect((await test.deps.repositories.push.workerLease())?.value.leaseUntil).toBe(0)
    expect(await worker(test, fakeGateway()).tick()).toEqual({ tests: 0, sends: 0 })
  })

  it('stops a send between slices', async () => {
    const test = await pushApplication()
    await registeredVisitor(test, TOKEN_A)
    const campaign = await published(test)
    const stored = await test.deps.repositories.push.getCampaign(campaign.id)
    if (stored === null) throw new Error('missing')
    await test.deps.repositories.push.commitCampaign({ ...stored.campaign, status: 'sending' })
    const requests = await owner(test)
    const current = await test.deps.repositories.push.getCampaign(campaign.id)
    const stop = await requests.post(`/v1/admin/push-campaigns/${campaign.id}/stop`, {
      version: current?.campaign.version,
    })
    expect(stop.status).toBe(200)
    const gateway = fakeGateway()
    await worker(test, gateway).tick()
    expect(gateway.messages).toHaveLength(0)
  })

  it('sends a test to one visitor without reports and limits tests per hour', async () => {
    const test = await pushApplication()
    const visitor = await registeredVisitor(test, TOKEN_A)
    const campaign = await created(test)
    const requests = await owner(test)
    const queued = await requests.post(`/v1/admin/push-campaigns/${campaign.id}/test`, {
      visitorId: visitor.visitorId,
    })
    expect(queued.status).toBe(202)
    const gateway = fakeGateway()
    await worker(test, gateway).tick()
    expect(gateway.messages).toHaveLength(1)
    expect(gateway.messages[0]?.data.ayumi).toBeUndefined()
    const listed = (await (await requests.get(`/v1/admin/push-campaigns/${campaign.id}/tests`)).json()) as {
      tests: PushTest[]
    }
    expect(listed.tests[0]?.status).toBe('sent')
    const unknown = await requests.post(`/v1/admin/push-campaigns/${campaign.id}/test`, {
      visitorId: uniqueId('dddddddd'),
    })
    expect(unknown.status).toBe(409)
    for (let index = 1; index < 10; index += 1) {
      expect(
        (
          await requests.post(`/v1/admin/push-campaigns/${campaign.id}/test`, {
            visitorId: visitor.visitorId,
          })
        ).status,
      ).toBe(202)
    }
    expect(
      (await requests.post(`/v1/admin/push-campaigns/${campaign.id}/test`, { visitorId: visitor.visitorId }))
        .status,
    ).toBe(429)
  })

  it('logs why a test send was not sent without the visitor or the token', async () => {
    const test = await pushApplication()
    const visitor = await registeredVisitor(test, TOKEN_A)
    const campaign = await created(test)
    const requests = await owner(test)
    await requests.post(`/v1/admin/push-campaigns/${campaign.id}/test`, { visitorId: visitor.visitorId })
    const lines: LogLine[] = []
    const refused = fakeGateway(() => ({ kind: 'not_authorized', detail: 'google 403 unauthorized_client' }))
    await worker(test, refused, recordingLogger(lines)).tick()
    const listed = (await (await requests.get(`/v1/admin/push-campaigns/${campaign.id}/tests`)).json()) as {
      tests: PushTest[]
    }
    expect(listed.tests[0]?.status).toBe('not_sent')
    const logged = lines.filter((line) => line.event === 'push_test_not_sent')
    expect(logged).toEqual([
      {
        event: 'push_test_not_sent',
        fields: { reason: 'not_authorized', detail: 'google 403 unauthorized_client' },
      },
    ])
    expect(JSON.stringify(lines)).not.toContain(visitor.visitorId)
    expect(JSON.stringify(lines)).not.toContain(TOKEN_A)
  })

  it('logs a test send that waited too long', async () => {
    const test = await pushApplication()
    const visitor = await registeredVisitor(test, TOKEN_A)
    const campaign = await created(test)
    const requests = await owner(test)
    await requests.post(`/v1/admin/push-campaigns/${campaign.id}/test`, { visitorId: visitor.visitorId })
    test.clock.advance(2 * 60 * 60 * 1000)
    const lines: LogLine[] = []
    const gateway = fakeGateway()
    await worker(test, gateway, recordingLogger(lines)).tick()
    expect(gateway.messages).toHaveLength(0)
    expect(lines.filter((line) => line.event === 'push_test_not_sent')).toEqual([
      { event: 'push_test_not_sent', fields: { reason: 'too_late', detail: undefined } },
    ])
  })

  it('reports the device counts and the heartbeat', async () => {
    const test = await pushApplication()
    await registeredVisitor(test, TOKEN_A)
    await worker(test, fakeGateway()).tick()
    const requests = await owner(test)
    const status = (await (await requests.get('/v1/admin/push/status')).json()) as {
      devices: unknown
      heartbeatAt?: string
    }
    expect(status.devices).toEqual({ ios: 1, android: 0 })
    expect(status.heartbeatAt).toBeDefined()
  })
})
