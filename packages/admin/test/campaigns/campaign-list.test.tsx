import { act, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiError, json, renderWithApp, type FakeApi } from '../support/index.js'
import { campaignIdOf, makeCampaign, makeSummary } from './fixtures.js'

const COUNTERS = {
  exposures: 0,
  impressions: 0,
  clicks: 0,
  dismissals: 0,
  conversions: 0,
  exposedProfiles: 0,
  clickedProfiles: 0,
}

const LIVE = {
  definitionHash: 'a'.repeat(64),
  experimentRevision: 2,
  publishedAt: '2026-11-20T00:00:00.000Z',
  publishedBy: 'opr_01j9k2m3n4p5q6r7s8t9v0w1x3',
}

function reportRow(index: number, exposed: number, clicked: number) {
  return {
    campaignId: campaignIdOf(index),
    name: `Campaign ${index}`,
    status: 'published',
    revision: 2,
    startedAt: '2026-11-20T00:00:00.000Z',
    variants: { ...COUNTERS, exposedProfiles: exposed, clickedProfiles: clicked, conversions: 3 },
    holdout: { ...COUNTERS },
    holdoutBasisPoints: 1000,
  }
}

function serveFigures(api: FakeApi, items: unknown[] = []) {
  api.on('GET', '/analytics/campaigns', json({ items, nextCursor: null }))
}

function stubViewport(width: number, finePointer = true) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const minimum = Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0)
    return {
      media: query,
      matches: query.includes('pointer: fine') ? finePointer : width >= minimum,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Campaigns list', () => {
  it('shows a loading state, then the campaigns with status, platforms, trigger, allocation and figures', async () => {
    const { api } = renderWithApp('/campaigns', { role: 'viewer' })
    api.on(
      'GET',
      '/campaigns',
      json({
        items: [makeSummary(1), makeSummary(2, { hasUnpublishedChanges: true, live: LIVE })],
        nextCursor: null,
      }),
    )
    serveFigures(api, [reportRow(2, 1284, 212)])
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    const table = await screen.findByRole('table', { name: 'Campaigns' })
    expect(within(table).getByRole('link', { name: 'Campaign 1' })).toHaveAttribute(
      'href',
      '/campaigns/cmp_01j9k2m3n4p5q6r7s8t9v0w101',
    )
    expect(within(table).getByText('Draft')).toBeInTheDocument()
    expect(within(table).getByText('Published')).toBeInTheDocument()
    expect(within(table).getByText('Unpublished changes')).toBeInTheDocument()
    expect(within(table).getAllByText('Web, iOS · Immediately')).toHaveLength(2)
    expect(within(table).getAllByText('90 / holdout 10')).toHaveLength(2)
    expect(within(table).getAllByRole('img', { name: 'Variants 90%, holdout 10%' })).toHaveLength(2)
    expect(await within(table).findByText('1,284')).toBeInTheDocument()
    expect(within(table).getByText('16.5%')).toBeInTheDocument()
    expect(
      within(table).getByText('Not published yet · figures appear once it is published'),
    ).toBeInTheDocument()
    expect(api.requestsTo('GET', '/analytics/campaigns')).toHaveLength(1)
  })

  it('writes a holdout share that is not a whole percent as it is', async () => {
    const { api } = renderWithApp('/campaigns', { role: 'viewer' })
    api.on(
      'GET',
      '/campaigns',
      json({
        items: [makeSummary(1, { holdout: 40 }), makeSummary(3, { holdout: 1050 })],
        nextCursor: null,
      }),
    )
    serveFigures(api)
    const table = await screen.findByRole('table', { name: 'Campaigns' })
    expect(within(table).getByText('99.6 / holdout 0.4')).toBeInTheDocument()
    expect(within(table).getByText('89.5 / holdout 10.5')).toBeInTheDocument()
    expect(within(table).getByRole('img', { name: 'Variants 99.60%, holdout 0.40%' })).toBeInTheDocument()
  })

  it('draws the message position of each row and an empty page when no variant is enabled', async () => {
    const { api } = renderWithApp('/campaigns', { role: 'viewer' })
    api.on(
      'GET',
      '/campaigns',
      json({
        items: [
          makeSummary(1, { position: 'top' }),
          makeSummary(3, { position: null }),
          makeSummary(5, { position: 'bottom-right' }),
        ],
        nextCursor: null,
      }),
    )
    serveFigures(api)
    const table = await screen.findByRole('table', { name: 'Campaigns' })
    const boxes = Array.from(table.querySelectorAll('tbody tr')).map((row) =>
      Array.from(row.querySelectorAll('svg rect.stroke-line-strong')).map(
        (rect) => `${rect.getAttribute('x')},${rect.getAttribute('y')}`,
      ),
    )
    expect(boxes).toEqual([['6,9'], [], ['40,30']])
  })

  it('makes the whole selection cell a target by wrapping the checkbox in a label', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'viewer' })
    api.on('GET', '/campaigns', json({ items: [makeSummary(1)], nextCursor: null }))
    serveFigures(api)
    const checkbox = await screen.findByRole('checkbox', { name: 'Select Campaign 1 for export' })
    const label = checkbox.closest('label')
    expect(label).not.toBeNull()
    await user.click(label as HTMLElement)
    expect(checkbox).toBeChecked()
  })

  it('has no empty tab panel behind the status tabs', async () => {
    const { api } = renderWithApp('/campaigns', { role: 'viewer' })
    api.on('GET', '/campaigns', json({ items: [makeSummary(1)], nextCursor: null }))
    serveFigures(api)
    await screen.findByRole('link', { name: 'Campaign 1' })
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Draft' })).not.toHaveAttribute('aria-controls')
  })

  it('does not claim that a row has no exposure when the figures came in several pages', async () => {
    const { api } = renderWithApp('/campaigns', { role: 'viewer' })
    api.on('GET', '/campaigns', json({ items: [makeSummary(2, { live: LIVE })], nextCursor: null }))
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: 'more' }))
    expect(await screen.findByText('Figures are in the report')).toBeInTheDocument()
    expect(screen.queryByText(/Nothing displayed yet/)).not.toBeInTheDocument()
  })

  it('says in words why a row has no figures', async () => {
    const { api } = renderWithApp('/campaigns', { role: 'viewer' })
    api.on(
      'GET',
      '/campaigns',
      json({
        items: [
          makeSummary(2, { live: LIVE }),
          makeSummary(4, { live: LIVE }),
          makeSummary(6, { live: LIVE, status: 'paused' }),
        ],
        nextCursor: null,
      }),
    )
    serveFigures(api, [reportRow(2, 0, 0), reportRow(4, 12, 3)])
    await screen.findByRole('link', { name: 'Campaign 2' })
    expect(await screen.findByText(/^Nothing displayed yet · published /)).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.getByText('The rate appears from 30 exposed profiles')).toBeInTheDocument()
    expect(screen.getByText('Nothing displayed yet')).toBeInTheDocument()
  })

  it('says so when the figures cannot be loaded or may not be read', async () => {
    const failing = renderWithApp('/campaigns', { role: 'viewer' })
    failing.api.on('GET', '/campaigns', json({ items: [makeSummary(2, { live: LIVE })], nextCursor: null }))
    failing.api.on('GET', '/analytics/campaigns', apiError(500, 'internal'))
    expect(
      await screen.findByText('The figures could not be loaded', {}, { timeout: 4000 }),
    ).toBeInTheDocument()
    failing.unmount()

    const denied = renderWithApp('/campaigns', { permissions: ['campaign:read'] })
    denied.api.on('GET', '/campaigns', json({ items: [makeSummary(2, { live: LIVE })], nextCursor: null }))
    expect(await screen.findByText('Figures need the analytics permission')).toBeInTheDocument()
    expect(denied.api.requestsTo('GET', '/analytics/campaigns')).toHaveLength(0)
  })

  it('shows the empty state', async () => {
    const { api } = renderWithApp('/campaigns')
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
    serveFigures(api)
    expect(await screen.findByText('No campaigns yet')).toBeInTheDocument()
  })

  it('shows the error state and retries', async () => {
    const { api, user } = renderWithApp('/campaigns')
    api.once('GET', '/campaigns', apiError(503, 'unavailable'))
    api.on('GET', '/campaigns', json({ items: [makeSummary(1)], nextCursor: null }))
    serveFigures(api)
    expect(await screen.findByText('The service is temporarily unavailable.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('link', { name: 'Campaign 1' })).toBeInTheDocument()
  })

  it('pages with the cursor', async () => {
    const { api, user } = renderWithApp('/campaigns')
    api.on('GET', '/campaigns', (request) =>
      request.query.get('cursor') === 'next-1'
        ? json({ items: [makeSummary(3)], nextCursor: null })
        : json({ items: [makeSummary(1)], nextCursor: 'next-1' }),
    )
    serveFigures(api)
    await screen.findByRole('link', { name: 'Campaign 1' })
    await user.click(screen.getByRole('button', { name: 'Next page' }))
    expect(await screen.findByRole('link', { name: 'Campaign 3' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Previous page' }))
    expect(await screen.findByRole('link', { name: 'Campaign 1' })).toBeInTheDocument()
  })

  it('filters by status and searches by name, resetting the pagination', async () => {
    const { api, user } = renderWithApp('/campaigns')
    api.on('GET', '/campaigns', (request) => {
      if (request.query.get('status') === 'paused') {
        return json({ items: [makeSummary(5, { status: 'paused', name: 'Paused one' })], nextCursor: null })
      }
      if (request.query.get('q') === 'nothing') return json({ items: [], nextCursor: null })
      return json({ items: [makeSummary(1)], nextCursor: 'next-1' })
    })
    serveFigures(api)
    await screen.findByRole('link', { name: 'Campaign 1' })
    await user.click(screen.getByRole('tab', { name: 'Paused' }))
    expect(await screen.findByRole('link', { name: 'Paused one' })).toBeInTheDocument()
    const lastStatus = api.requestsTo('GET', '/campaigns').at(-1)
    expect(lastStatus?.query.get('status')).toBe('paused')
    expect(lastStatus?.query.get('cursor')).toBeNull()
    await user.click(screen.getByRole('tab', { name: 'All' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search by name' }), 'nothing')
    expect(await screen.findByText('No campaigns match')).toBeInTheDocument()
    expect(api.requestsTo('GET', '/campaigns').at(-1)?.query.get('q')).toBe('nothing')
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(await screen.findByRole('link', { name: 'Campaign 1' })).toBeInTheDocument()
    expect(api.requestsTo('GET', '/analytics/campaigns')).toHaveLength(1)
  })

  it('waits until typing stops before searching', async () => {
    const { api, user } = renderWithApp('/campaigns')
    api.on('GET', '/campaigns', json({ items: [makeSummary(1)], nextCursor: null }))
    serveFigures(api)
    await screen.findByRole('link', { name: 'Campaign 1' })
    await user.type(screen.getByRole('searchbox', { name: 'Search by name' }), 'spring')
    expect(api.requestsTo('GET', '/campaigns')).toHaveLength(1)
    await waitFor(() => {
      expect(api.requestsTo('GET', '/campaigns')).toHaveLength(2)
    })
    expect(api.requestsTo('GET', '/campaigns').at(-1)?.query.get('q')).toBe('spring')
  })

  it('shows the count of each status tab but archived from counts', async () => {
    const counts = { draft: 2, in_review: 0, published: 3, paused: 1 }
    const { api } = renderWithApp('/campaigns')
    api.on('GET', '/campaigns', json({ items: [makeSummary(1)], nextCursor: null, counts }))
    serveFigures(api)
    await screen.findByRole('link', { name: 'Campaign 1' })
    expect(screen.getByRole('tab', { name: 'Draft 2' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'In review 0' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Published 3' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Paused 1' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Archived' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'All 6' })).toBeInTheDocument()
  })

  it('shows no counts before any have been received', async () => {
    const { api } = renderWithApp('/campaigns')
    api.on('GET', '/campaigns', json({ items: [makeSummary(1)], nextCursor: null }))
    serveFigures(api)
    await screen.findByRole('link', { name: 'Campaign 1' })
    expect(screen.getByRole('tab', { name: 'Draft' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'All' })).toBeInTheDocument()
  })

  it('asks for counts only with the first request and keeps them across tabs, search and pages', async () => {
    const counts = { draft: 2, in_review: 0, published: 3, paused: 1 }
    const { api, user } = renderWithApp('/campaigns')
    api.on('GET', '/campaigns', (request) => {
      const withCounts = request.query.get('counts') === 'true' ? { counts } : {}
      if (request.query.get('cursor') === 'next-1') return json({ items: [makeSummary(3)], nextCursor: null })
      if (request.query.get('status') === 'paused') {
        return json({ items: [makeSummary(5, { status: 'paused', name: 'Paused one' })], nextCursor: null })
      }
      return json({ items: [makeSummary(1)], nextCursor: 'next-1', ...withCounts })
    })
    serveFigures(api)
    await screen.findByRole('link', { name: 'Campaign 1' })
    expect(api.requestsTo('GET', '/campaigns')[0]?.query.get('counts')).toBe('true')
    await user.click(screen.getByRole('tab', { name: 'Paused 1' }))
    expect(await screen.findByRole('link', { name: 'Paused one' })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'All 6' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search by name' }), 'campaign')
    await waitFor(() => {
      expect(api.requestsTo('GET', '/campaigns').at(-1)?.query.get('q')).toBe('campaign')
    })
    await user.click(await screen.findByRole('button', { name: 'Next page' }))
    expect(await screen.findByRole('link', { name: 'Campaign 3' })).toBeInTheDocument()
    const later = api.requestsTo('GET', '/campaigns').slice(1)
    expect(later.length).toBeGreaterThanOrEqual(3)
    expect(later.map((request) => request.query.get('counts'))).toEqual(later.map(() => null))
    expect(screen.getByRole('tab', { name: 'Draft 2' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'All 6' })).toBeInTheDocument()
  })

  it('does not ask for counts when switching tabs after reopening a list that came from the cache', async () => {
    const counts = { draft: 2, in_review: 0, published: 3, paused: 1 }
    const { api, user, router } = renderWithApp('/campaigns')
    api.on('GET', '/campaigns', (request) => {
      const withCounts = request.query.get('counts') === 'true' ? { counts } : {}
      return json({ items: [makeSummary(1)], nextCursor: null, ...withCounts })
    })
    api.on('GET', '/segments', json({ items: [], nextCursor: null }))
    serveFigures(api)
    await screen.findByRole('link', { name: 'Campaign 1' })
    await act(() => router.navigate('/segments'))
    await screen.findByRole('heading', { level: 1, name: 'Segments' })
    await act(() => router.navigate('/campaigns'))
    await screen.findByRole('link', { name: 'Campaign 1' })
    expect(api.requestsTo('GET', '/campaigns')).toHaveLength(1)
    await user.click(screen.getByRole('tab', { name: 'Draft 2' }))
    await waitFor(() => {
      expect(api.requestsTo('GET', '/campaigns')).toHaveLength(2)
    })
    expect(api.requestsTo('GET', '/campaigns').map((request) => request.query.get('counts'))).toEqual([
      'true',
      null,
    ])
  })

  it('asks for the counts again after a lifecycle action from the row menu', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'owner' })
    const summary = makeSummary(1)
    let archived = false
    api.on('GET', '/campaigns', (request) => {
      const counts = { draft: archived ? 0 : 1, in_review: 0, published: 0, paused: 0 }
      const items = archived ? [] : [summary]
      return json({ items, nextCursor: null, ...(request.query.get('counts') === 'true' ? { counts } : {}) })
    })
    serveFigures(api)
    api.on('POST', '/campaigns/:id/archive', () => {
      archived = true
      return json({ campaign: makeCampaign({ id: summary.id, status: 'archived', version: 2 }) })
    })
    expect(await screen.findByRole('tab', { name: 'Draft 1' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Actions for Campaign 1' }))
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Archive' }))
    expect(await screen.findByRole('tab', { name: 'Draft 0' })).toBeInTheDocument()
    const requests = api.requestsTo('GET', '/campaigns')
    expect(requests.map((request) => request.query.get('counts'))).toEqual(['true', 'true'])
  })

  it('offers create and import only with the matching permissions', async () => {
    const viewer = renderWithApp('/campaigns', { role: 'viewer' })
    viewer.api.on('GET', '/campaigns', json({ items: [makeSummary(1)], nextCursor: null }))
    serveFigures(viewer.api)
    await screen.findByRole('link', { name: 'Campaign 1' })
    expect(screen.queryByRole('link', { name: 'New campaign' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Import' })).not.toBeInTheDocument()
    viewer.unmount()

    const editor = renderWithApp('/campaigns', { role: 'editor' })
    editor.api.on('GET', '/campaigns', json({ items: [makeSummary(1)], nextCursor: null }))
    serveFigures(editor.api)
    await screen.findByRole('link', { name: 'Campaign 1' })
    expect(screen.getByRole('link', { name: 'New campaign' })).toHaveAttribute('href', '/campaigns/new')
    expect(screen.getByRole('button', { name: 'Import' })).toBeInTheDocument()
    editor.unmount()

    const admin = renderWithApp('/campaigns', { permissions: ['campaign:read'] })
    admin.api.on('GET', '/campaigns', json({ items: [makeSummary(1)], nextCursor: null }))
    await screen.findByRole('link', { name: 'Campaign 1' })
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('offers the export line only while a row is selected', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'viewer' })
    api.on('GET', '/campaigns', json({ items: [makeSummary(1), makeSummary(2)], nextCursor: null }))
    serveFigures(api)
    await screen.findByRole('link', { name: 'Campaign 1' })
    expect(screen.queryByRole('button', { name: 'Export' })).not.toBeInTheDocument()
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'Select Campaign 1 for export' }))
    expect(screen.getByText('1 selected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }))
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(screen.queryByRole('button', { name: 'Export' })).not.toBeInTheDocument()
  })

  it('is listed in the navigation in Japanese', async () => {
    const { api } = renderWithApp('/campaigns', { role: 'analyst', language: 'ja' })
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
    serveFigures(api)
    const nav = await screen.findByRole('navigation', { name: 'メイン' })
    expect(within(nav).getByRole('link', { name: 'お知らせ' })).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByText('お知らせはまだありません')).toBeInTheDocument()
  })

  it('is guarded for a session without campaign:read', async () => {
    renderWithApp('/campaigns', { permissions: ['segment:read'] })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
  })

  it('handles a 403 from the server', async () => {
    const { api } = renderWithApp('/campaigns')
    api.on('GET', '/campaigns', apiError(403, 'forbidden'))
    serveFigures(api)
    expect(await screen.findByText('You do not have permission to do this.')).toBeInTheDocument()
  })

  it('archives from the row menu after a confirmation', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'owner' })
    const summary = makeSummary(1)
    api.on('GET', '/campaigns', json({ items: [summary], nextCursor: null }))
    serveFigures(api)
    api.on('POST', '/campaigns/:id/archive', () =>
      json({ campaign: makeCampaign({ id: summary.id, status: 'archived', version: 2 }) }),
    )
    await screen.findByRole('link', { name: 'Campaign 1' })
    await user.click(screen.getByRole('button', { name: 'Actions for Campaign 1' }))
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }))
    const confirm = await screen.findByRole('alertdialog')
    expect(api.requestsTo('POST', '/campaigns/:id/archive')).toHaveLength(0)
    await user.click(within(confirm).getByRole('button', { name: 'Archive' }))
    await waitFor(() => {
      expect(api.requestsTo('POST', '/campaigns/:id/archive')).toHaveLength(1)
    })
    expect(api.requestsTo('POST', '/campaigns/:id/archive')[0]?.body).toEqual({ version: summary.version })
  })

  it('reads the list again after a row action fails because the campaign changed', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'owner' })
    api.on('GET', '/campaigns', (request) =>
      json({
        items: [makeSummary(1)],
        nextCursor: null,
        ...(request.query.get('counts') === 'true'
          ? { counts: { draft: 1, in_review: 0, published: 0, paused: 0 } }
          : {}),
      }),
    )
    serveFigures(api)
    api.on('POST', '/campaigns/:id/archive', apiError(409, 'version_conflict'))
    await screen.findByRole('link', { name: 'Campaign 1' })
    await user.click(screen.getByRole('button', { name: 'Actions for Campaign 1' }))
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }))
    const confirm = await screen.findByRole('alertdialog')
    await user.click(within(confirm).getByRole('button', { name: 'Archive' }))
    await waitFor(() => {
      expect(api.requestsTo('GET', '/campaigns')).toHaveLength(2)
    })
    expect(api.requestsTo('GET', '/campaigns').map((request) => request.query.get('counts'))).toEqual([
      'true',
      'true',
    ])
  })
})

describe('Campaigns list side panel', () => {
  beforeEach(() => {
    stubViewport(1440)
  })

  function serve(api: FakeApi) {
    const summary = makeSummary(2, { name: 'Spring welcome', live: LIVE })
    api.on('GET', '/campaigns', json({ items: [makeSummary(1), summary, makeSummary(3)], nextCursor: null }))
    serveFigures(api, [reportRow(2, 1284, 212)])
    api.on('GET', '/campaigns/:id', () =>
      json({ campaign: makeCampaign({ id: summary.id, name: 'Spring welcome', status: 'published' }) }),
    )
    return summary
  }

  it('makes the whole row open the panel from the row itself, reaching no further than the row', async () => {
    const { api } = renderWithApp('/campaigns', { role: 'owner' })
    serve(api)
    const opener = await screen.findByRole('button', { name: 'Show summary of Spring welcome' })
    const row = opener.closest('tr')
    expect(row).toHaveClass('relative')
    expect(opener.className).not.toMatch(/vw|-inset-x/)
    expect(opener.className).toMatch(/after:inset-0/)
    expect(opener.className).not.toMatch(/(^|\s)absolute(\s|$)/)
    for (let node = opener.parentElement; node && node !== row; node = node.parentElement) {
      expect(node.className).not.toMatch(/(^|\s)(relative|absolute)(\s|$)/)
    }
    expect(opener.querySelector('svg')).not.toBeNull()
  })

  it('opens and closes with the mouse, returning the focus to the button', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'owner' })
    serve(api)
    const opener = await screen.findByRole('button', { name: 'Show summary of Spring welcome' })
    expect(opener).toHaveAttribute('aria-expanded', 'false')
    await user.click(opener)
    const panel = await screen.findByRole('complementary', { name: 'Summary of Spring welcome' })
    expect(opener).toHaveAttribute('aria-expanded', 'true')
    expect(opener).toHaveAttribute('aria-controls', panel.id)
    expect(await within(panel).findByText('Variant A')).toBeInTheDocument()
    expect(within(panel).getByText('1,284')).toBeInTheDocument()
    await user.click(within(panel).getByRole('button', { name: 'Close summary' }))
    expect(screen.queryByRole('complementary', { name: 'Summary of Spring welcome' })).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
    expect(opener).toHaveAttribute('aria-expanded', 'false')
  })

  it('draws the whole real message on a page skeleton in a sandboxed frame, 248 pixels wide', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'owner' })
    serve(api)
    await user.click(await screen.findByRole('button', { name: 'Show summary of Spring welcome' }))
    const panel = await screen.findByRole('complementary', { name: 'Summary of Spring welcome' })
    const frame = await within(panel).findByTitle('Preview of Spring welcome')
    if (!(frame instanceof HTMLIFrameElement)) throw new Error('no iframe')
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame).toHaveAttribute('tabindex', '-1')
    expect(frame.className).toContain('h-[480px] w-[864px]')
    expect(frame.className).toContain('scale-[0.287]')
    const document = frame.getAttribute('srcdoc') ?? ''
    expect(document).toContain('Hello friend')
    expect(document).toContain('<div class="ay-sk" aria-hidden="true">')
    expect(document).toContain('Content-Security-Policy')
    expect(document.indexOf('class="ay-sk"')).toBeLessThan(document.indexOf('ayumi-host'))
    const lifted = '<style>#ayumi-root[data-position][data-modal]>#ayumi-box{max-height:none}</style>'
    expect(document).toContain(`<div id="ayumi-host"><template shadowrootmode="open">${lifted}`)
    expect(document.indexOf(lifted)).toBeLessThan(document.indexOf('Hello friend'))
    expect(document.split(lifted)).toHaveLength(2)
  })

  it('places the progress before a rule and the results, and names the review step when approval is off', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'owner', meta: { approval: 'off' } })
    serve(api)
    await user.click(await screen.findByRole('button', { name: 'Show summary of Spring welcome' }))
    const panel = await screen.findByRole('complementary', { name: 'Summary of Spring welcome' })
    const progress = await within(panel).findByRole('img', { name: /^Progress: now Published/ })
    const results = within(panel).getByRole('heading', { name: 'Results' })
    const allocation = within(panel).getByRole('heading', { name: 'Allocation' })
    expect(progress.compareDocumentPosition(results) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(results.compareDocumentPosition(allocation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(progress.textContent).toContain('Review (approval off)')
    expect(within(panel).getByText('Profiles · whole revision')).toBeInTheDocument()
  })

  it('shows the status instead of the progress for a paused campaign', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'owner' })
    const summary = makeSummary(2, { name: 'Spring welcome', status: 'paused', live: LIVE })
    api.on('GET', '/campaigns', json({ items: [summary], nextCursor: null }))
    serveFigures(api)
    api.on('GET', '/campaigns/:id', () =>
      json({ campaign: makeCampaign({ id: summary.id, name: 'Spring welcome', status: 'paused' }) }),
    )
    await user.click(await screen.findByRole('button', { name: 'Show summary of Spring welcome' }))
    const panel = await screen.findByRole('complementary', { name: 'Summary of Spring welcome' })
    await within(panel).findByTitle('Preview of Spring welcome')
    expect(within(panel).queryByRole('img', { name: /^Progress/ })).not.toBeInTheDocument()
    expect(within(panel).getByText('Paused')).toBeInTheDocument()
  })

  it('opens with the keyboard, moves between rows with the arrow keys and asks once per campaign', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'owner' })
    serve(api)
    const first = await screen.findByRole('button', { name: 'Show summary of Campaign 1' })
    first.focus()
    await user.keyboard('{ArrowDown}')
    const second = screen.getByRole('button', { name: 'Show summary of Spring welcome' })
    expect(second).toHaveFocus()
    await user.keyboard('{Enter}')
    await screen.findByRole('complementary', { name: 'Summary of Spring welcome' })
    await waitFor(() => {
      expect(api.requestsTo('GET', '/campaigns/:id')).toHaveLength(1)
    })
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('complementary', { name: 'Summary of Spring welcome' })).not.toBeInTheDocument()
    await user.keyboard('{Enter}')
    await screen.findByRole('complementary', { name: 'Summary of Spring welcome' })
    expect(api.requestsTo('GET', '/campaigns/:id')).toHaveLength(1)
    await user.keyboard('{ArrowUp}')
    expect(first).toHaveFocus()
  })

  it('has no panel on a touch screen, whatever the width', async () => {
    stubViewport(1440, false)
    const { api } = renderWithApp('/campaigns', { role: 'owner' })
    serve(api)
    await screen.findByRole('link', { name: 'Spring welcome' })
    expect(screen.queryByRole('button', { name: /Show summary of/ })).not.toBeInTheDocument()
  })

  it('drops the panel of a row that leaves the list and does not reopen it when it comes back', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'owner' })
    const summary = makeSummary(2, { name: 'Spring welcome', live: LIVE })
    api.on('GET', '/campaigns', (request) =>
      request.query.get('status') === 'draft'
        ? json({ items: [makeSummary(1)], nextCursor: null })
        : json({ items: [makeSummary(1), summary], nextCursor: null }),
    )
    serveFigures(api)
    api.on('GET', '/campaigns/:id', () =>
      json({ campaign: makeCampaign({ id: summary.id, name: 'Spring welcome', status: 'published' }) }),
    )
    await user.click(await screen.findByRole('button', { name: 'Show summary of Spring welcome' }))
    await screen.findByRole('complementary', { name: 'Summary of Spring welcome' })
    await user.click(screen.getByRole('tab', { name: 'Draft' }))
    await waitFor(() => {
      expect(
        screen.queryByRole('complementary', { name: 'Summary of Spring welcome' }),
      ).not.toBeInTheDocument()
    })
    await user.click(screen.getByRole('tab', { name: 'All' }))
    await screen.findByRole('button', { name: 'Show summary of Spring welcome' })
    expect(screen.queryByRole('complementary', { name: 'Summary of Spring welcome' })).not.toBeInTheDocument()
  })

  it('pauses with the version of the list when the cached detail is older', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'owner' })
    const summary = makeSummary(2, { name: 'Spring welcome', live: LIVE, version: 5 })
    api.on('GET', '/campaigns', json({ items: [summary], nextCursor: null }))
    serveFigures(api)
    let reads = 0
    api.on('GET', '/campaigns/:id', () => {
      reads += 1
      return json({
        campaign: makeCampaign({
          id: summary.id,
          name: 'Spring welcome',
          status: 'published',
          version: reads === 1 ? 3 : 5,
        }),
      })
    })
    api.on('POST', '/campaigns/:id/pause', () =>
      json({ campaign: makeCampaign({ id: summary.id, status: 'paused', version: 6 }) }),
    )
    await user.click(await screen.findByRole('button', { name: 'Show summary of Spring welcome' }))
    const panel = await screen.findByRole('complementary', { name: 'Summary of Spring welcome' })
    await user.click(await within(panel).findByRole('button', { name: 'Pause' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(api.requestsTo('POST', '/campaigns/:id/pause')).toHaveLength(1)
    })
    expect(reads).toBe(2)
    expect(api.requestsTo('POST', '/campaigns/:id/pause')[0]?.body).toEqual({ version: 5 })
  })

  it('has no panel below 1280 pixels: the row opens the editor', async () => {
    stubViewport(1000)
    const { api } = renderWithApp('/campaigns', { role: 'owner' })
    serve(api)
    await screen.findByRole('link', { name: 'Spring welcome' })
    expect(screen.queryByRole('button', { name: /Show summary of/ })).not.toBeInTheDocument()
  })

  it('pauses a published campaign from the panel after a confirmation', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'owner' })
    const summary = serve(api)
    api.on('POST', '/campaigns/:id/pause', () =>
      json({ campaign: makeCampaign({ id: summary.id, status: 'paused', version: 4 }) }),
    )
    await user.click(await screen.findByRole('button', { name: 'Show summary of Spring welcome' }))
    const panel = await screen.findByRole('complementary', { name: 'Summary of Spring welcome' })
    await user.click(await within(panel).findByRole('button', { name: 'Pause' }))
    const confirm = await screen.findByRole('alertdialog')
    await user.click(within(confirm).getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(api.requestsTo('POST', '/campaigns/:id/pause')).toHaveLength(1)
    })
    expect(api.requestsTo('POST', '/campaigns/:id/pause')[0]?.body).toEqual({ version: 3 })
  })
})
