import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wantCounts } from '../../src/features/campaigns/query-keys.js'
import { makeSummary } from '../campaigns/fixtures.js'
import { apiError, json, renderWithApp, type FakeApi, type FakeRequest } from '../support/index.js'

const COUNTS = { draft: 4, in_review: 1, published: 3, paused: 2 }

function stubViewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const minimum = Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0)
    return {
      media: query,
      matches: width >= minimum,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }
  })
}

function serveCounts(api: FakeApi, counts = COUNTS) {
  api.on('GET', '/campaigns', (request) =>
    json({
      items: [makeSummary(1)],
      nextCursor: null,
      ...(request.query.get('counts') === 'true' ? { counts } : {}),
    }),
  )
}

function countRequests(api: FakeApi): FakeRequest[] {
  return api.requestsTo('GET', '/campaigns').filter((request) => request.query.get('counts') === 'true')
}

async function campaignsLink() {
  const navigation = await screen.findByRole('navigation', { name: 'Main' })
  return within(navigation).getByRole('link', { name: 'Campaigns' })
}

beforeEach(() => {
  stubViewport(1440)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Published count in the navigation', () => {
  it('shows the count from one request when the shell opens', async () => {
    const { api } = renderWithApp('/somewhere-else', { role: 'viewer' })
    serveCounts(api)
    const link = await campaignsLink()
    await waitFor(() => {
      expect(link).toHaveAccessibleDescription('3 published')
    })
    expect(link).toHaveTextContent('Campaigns3 published')
    expect(countRequests(api).map((request) => request.query.toString())).toEqual(['limit=1&counts=true'])
    expect(api.requestsTo('GET', '/campaigns')).toHaveLength(1)
  })

  it('writes the count in Japanese', async () => {
    const { api } = renderWithApp('/somewhere-else', { role: 'viewer', language: 'ja' })
    serveCounts(api)
    const navigation = await screen.findByRole('navigation', { name: 'メイン' })
    const link = within(navigation).getByRole('link', { name: 'お知らせ' })
    await waitFor(() => {
      expect(link).toHaveAccessibleDescription('公開中 3')
    })
  })

  it('asks for nothing and shows no count without campaign:read', async () => {
    const { api } = renderWithApp('/somewhere-else', { permissions: ['segment:read'] })
    await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    expect(screen.queryByRole('link', { name: 'Campaigns' })).not.toBeInTheDocument()
    expect(screen.queryByText(/published/)).not.toBeInTheDocument()
    expect(api.requestsTo('GET', '/campaigns')).toHaveLength(0)
  })

  it('shows no number, not even 0, when the count cannot be loaded, and does not ask again', async () => {
    const { api, router } = renderWithApp('/somewhere-else', { role: 'viewer' })
    api.on('GET', '/campaigns', apiError(503, 'unavailable'))
    const link = await campaignsLink()
    await waitFor(() => {
      expect(countRequests(api)).toHaveLength(1)
    })
    await router.navigate('/another-place')
    await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    expect(link).not.toHaveAccessibleDescription()
    expect(screen.queryByText(/published/)).not.toBeInTheDocument()
    expect(countRequests(api)).toHaveLength(1)
  })

  it('takes the count from the list when the shell opens on the list, without a request of its own', async () => {
    const { api } = renderWithApp('/campaigns', { role: 'viewer' })
    serveCounts(api)
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    const link = await campaignsLink()
    await waitFor(() => {
      expect(link).toHaveAccessibleDescription('3 published')
    })
    expect(countRequests(api)).toHaveLength(1)
    expect(countRequests(api)[0]?.query.get('limit')).not.toBe('1')
  })

  it('keeps the count of the list after leaving it, without asking again', async () => {
    const { api, router } = renderWithApp('/campaigns', { role: 'viewer' })
    serveCounts(api)
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    const link = await campaignsLink()
    await waitFor(() => {
      expect(link).toHaveAccessibleDescription('3 published')
    })
    await router.navigate('/another-place')
    await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    expect(link).toHaveAccessibleDescription('3 published')
    expect(countRequests(api)).toHaveLength(1)
  })

  it('asks for nothing while the navigation is collapsed to icons between 768 and 1279 pixels', async () => {
    stubViewport(1024)
    const { api } = renderWithApp('/somewhere-else', { role: 'viewer' })
    serveCounts(api)
    const link = await campaignsLink()
    await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    expect(countRequests(api)).toHaveLength(0)
    expect(screen.queryByText(/published/)).not.toBeInTheDocument()
    expect(document.getElementById(link.getAttribute('aria-describedby') ?? '')).not.toBeNull()
  })

  it('asks only when an operator who collapsed the navigation expands it', async () => {
    window.localStorage.setItem('ayumi.admin.nav', 'collapsed')
    const { api, user } = renderWithApp('/somewhere-else', { role: 'viewer' })
    serveCounts(api)
    await campaignsLink()
    await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    expect(countRequests(api)).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Account menu for Mika Operator' }))
    await user.click(screen.getByRole('button', { name: 'Expand the navigation' }))
    const link = await campaignsLink()
    await waitFor(() => {
      expect(link).toHaveAccessibleDescription('3 published')
    })
    expect(countRequests(api)).toHaveLength(1)
    window.localStorage.clear()
  })

  it('asks once more outside the list after the counts were marked out of date', async () => {
    const { api, router, runtime } = renderWithApp('/somewhere-else', { role: 'viewer' })
    serveCounts(api)
    const link = await campaignsLink()
    await waitFor(() => {
      expect(link).toHaveAccessibleDescription('3 published')
    })
    wantCounts(runtime.queryClient)
    serveCounts(api, { ...COUNTS, published: 4 })
    await router.navigate('/another-place')
    await waitFor(() => {
      expect(link).toHaveAccessibleDescription('4 published')
    })
    expect(countRequests(api)).toHaveLength(2)
  })

  it('points the description of the link at an element even while the number is unknown', async () => {
    const { api } = renderWithApp('/somewhere-else', { role: 'viewer' })
    api.on('GET', '/campaigns', apiError(503, 'unavailable'))
    const link = await campaignsLink()
    await waitFor(() => {
      expect(countRequests(api)).toHaveLength(1)
    })
    expect(document.getElementById(link.getAttribute('aria-describedby') ?? '')).not.toBeNull()
  })

  it('asks when the drawer first opens on a narrow screen, and only then', async () => {
    stubViewport(390)
    const { api, user } = renderWithApp('/somewhere-else', { role: 'viewer' })
    serveCounts(api)
    await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    expect(countRequests(api)).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    const drawer = await screen.findByRole('dialog', { name: 'Main' })
    await within(drawer).findByText('3 published')
    await user.click(within(drawer).getByRole('button', { name: 'Close menu' }))
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    await within(await screen.findByRole('dialog', { name: 'Main' })).findByText('3 published')
    expect(countRequests(api)).toHaveLength(1)
  })
})
