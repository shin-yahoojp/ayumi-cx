import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { PushSettingsCard } from '../../src/features/push/push-settings.js'
import { apiError, json, renderWithApp, type FakeApi } from '../support/index.js'

const PUSH_ID = 'psh_01j9k2m3n4p5q6r7s8t9v0w1d1'
const TEST_ID = 'tst_01j9k2m3n4p5q6r7s8t9v0w1e1'
const OPERATOR_ID = 'opr_01j9k2m3n4p5q6r7s8t9v0w1x3'
const VISITOR_ID = 'visitor-0000000001'
const NOW = '2026-12-01T00:00:00.000Z'

function pushCampaign(overrides: Record<string, unknown> = {}) {
  return {
    id: PUSH_ID,
    name: 'Winter sale',
    status: 'draft',
    definition: {
      platforms: ['ios', 'android'],
      audience: 'all',
      segments: { include: [], includeMode: 'any', exclude: [] },
      content: { title: 'Sale starts today', body: 'Ten percent off\nall week' },
      sendAt: null,
      frequency: { maxMessages: 1, windowHours: 24 },
    },
    definitionHash: 'a'.repeat(64),
    editors: [OPERATOR_ID],
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: OPERATOR_ID,
    updatedBy: OPERATOR_ID,
    version: 1,
    ...overrides,
  }
}

function summary() {
  return {
    id: PUSH_ID,
    name: 'Winter sale',
    status: 'scheduled',
    platforms: ['ios'],
    dueAt: NOW,
    updatedAt: NOW,
    updatedBy: OPERATOR_ID,
    version: 2,
  }
}

function pushTest(status: string) {
  return {
    id: TEST_ID,
    pushCampaignId: PUSH_ID,
    platform: 'ios',
    status,
    requestedAt: NOW,
    requestedBy: OPERATOR_ID,
  }
}

function serveEditor(api: FakeApi, tests: unknown[] = []) {
  api.on(
    'GET',
    '/push-campaigns/:id',
    json({ pushCampaign: pushCampaign(), registeredDevices: { ios: 3, android: 2 } }),
  )
  api.on('GET', '/push-campaigns/:id/tests', json({ tests }))
  api.on('GET', '/segments', json({ items: [], nextCursor: null }))
}

describe('Push notifications', () => {
  it('lists push notifications with their status and apps, and shows the navigation entry only when push is on', async () => {
    const { api } = renderWithApp('/push', { role: 'viewer', meta: { push: 'on' } })
    api.on('GET', '/push-campaigns', json({ items: [summary()], nextCursor: null }))
    const link = await screen.findByRole('link', { name: 'Winter sale' })
    expect(link).toHaveAttribute('href', `/push/${PUSH_ID}`)
    const row = link.closest('tr')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText('Will be sent')).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText('iOS')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: 'Push notifications' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: 'New push notification' })).not.toBeInTheDocument()
  })

  it('hides the navigation entry while push is not set up', async () => {
    const { api } = renderWithApp('/push', { role: 'viewer', meta: { push: 'off' } })
    api.on('GET', '/push-campaigns', json({ items: [], nextCursor: null }))
    expect(await screen.findByText('No push notifications yet')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Push notifications' })).not.toBeInTheDocument()
  })

  it('shows the draft with a preview and the registered devices', async () => {
    const { api } = renderWithApp(`/push/${PUSH_ID}`, { role: 'publisher' })
    serveEditor(api)
    expect(await screen.findByRole('heading', { level: 1, name: 'Winter sale' })).toBeInTheDocument()
    expect(screen.getByText(/3 iOS devices and 2 Android devices are registered now/)).toBeInTheDocument()
    const preview = screen.getByLabelText('Preview')
    expect(within(preview).getByText('Sale starts today')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ask for approval' })).toBeInTheDocument()
  })

  it('queues a test send for one visitor and lists it with the test badge', async () => {
    const { api, user } = renderWithApp(`/push/${PUSH_ID}`, { role: 'publisher' })
    serveEditor(api)
    api.once('POST', '/push-campaigns/:id/test', json({ test: pushTest('queued') }, 202))
    await screen.findByRole('heading', { level: 1, name: 'Winter sale' })
    api.on('GET', '/push-campaigns/:id/tests', json({ tests: [pushTest('queued')] }))
    await user.type(screen.getByLabelText('Visitor id of the test device'), VISITOR_ID)
    await user.click(screen.getByRole('button', { name: 'Send a test' }))
    expect(
      await screen.findByText('The test is queued and is sent within the next few minutes.'),
    ).toBeInTheDocument()
    expect(api.requestsTo('POST', '/push-campaigns/:id/test')[0]?.body).toEqual({ visitorId: VISITOR_ID })
    expect(await screen.findByText('Test')).toBeInTheDocument()
    expect(screen.getByText('Waiting')).toBeInTheDocument()
  })

  it('explains a refused test send in plain words', async () => {
    const { api, user } = renderWithApp(`/push/${PUSH_ID}`, { role: 'publisher' })
    serveEditor(api)
    api.once('POST', '/push-campaigns/:id/test', apiError(409, 'invalid_state'))
    await screen.findByRole('heading', { level: 1, name: 'Winter sale' })
    await user.type(screen.getByLabelText('Visitor id of the test device'), VISITOR_ID)
    await user.click(screen.getByRole('button', { name: 'Send a test' }))
    expect(
      await screen.findByText('That visitor has no registered device for the apps of this notification.'),
    ).toBeInTheDocument()
  })

  it('does not offer the test send without the publish permission', async () => {
    const { api } = renderWithApp(`/push/${PUSH_ID}`, { role: 'editor' })
    serveEditor(api)
    await screen.findByRole('heading', { level: 1, name: 'Winter sale' })
    expect(screen.queryByRole('button', { name: 'Send a test' })).not.toBeInTheDocument()
    await waitFor(() => {
      expect(api.requestsTo('GET', '/push-campaigns/:id/tests')).toEqual([])
    })
  })
})

describe('Push settings', () => {
  const configured = {
    configured: true,
    projectId: 'shop-app-1',
    credentials: 'aws',
    tickMinutes: 1,
    dailyLimit: 50000,
    maxDevices: 200000,
  } as const

  it('says that push is not set up', () => {
    renderWithApp(
      <PushSettingsCard
        settings={{ configured: false, tickMinutes: 1, dailyLimit: 50000, maxDevices: 200000 }}
      />,
      { role: 'admin' },
    )
    expect(screen.getByText(/Push notifications are not set up/)).toBeInTheDocument()
  })

  it('warns when the sender has not checked for more than two hours', async () => {
    const { api } = renderWithApp(
      <PushSettingsCard settings={configured} now={() => Date.parse('2026-12-01T03:00:00.000Z')} />,
      { role: 'admin' },
    )
    api.on(
      'GET',
      '/push/status',
      json({
        devices: { ios: 4, android: 5 },
        today: { day: '20261201', examined: 9, limit: 50000 },
        heartbeatAt: NOW,
      }),
    )
    expect(await screen.findByText(/The sender has not checked for more than two hours/)).toBeInTheDocument()
    expect(screen.getByText('shop-app-1')).toBeInTheDocument()
  })
})
