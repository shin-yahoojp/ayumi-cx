import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { precedingRange } from '../../src/features/insights/dashboard.js'
import { holdoutDifference } from '../../src/features/insights/live-campaigns.js'
import {
  apiError,
  expectAllControlsLabelled,
  json,
  renderWithApp,
  type FakeApi,
  type FakeRequest,
} from '../support/index.js'
import { CAMPAIGN_ID } from './fixtures.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

interface DayValues {
  events: number
  sessions: number
  newProfiles: number
}

function overviewOf(request: FakeRequest, days: readonly DayValues[]) {
  return json({
    from: request.query.get('from'),
    to: request.query.get('to'),
    timezone: 'Asia/Tokyo',
    days: days.map((values, index) => ({
      day: `202612${String(index + 2).padStart(2, '0')}`,
      activeProfiles: values.newProfiles * 3,
      byEvent: {},
      ...values,
    })),
    topCustomEvents:
      days.length === 0
        ? []
        : [
            { name: 'signup', count: 20 },
            { name: '_other', count: 4 },
          ],
  })
}

const CURRENT_DAYS = [
  { events: 120, sessions: 50, newProfiles: 12 },
  { events: 80, sessions: 35, newProfiles: 8 },
]

function overview(request: FakeRequest) {
  return overviewOf(request, CURRENT_DAYS)
}

const counters = {
  exposures: 0,
  impressions: 0,
  clicks: 0,
  dismissals: 0,
  conversions: 0,
  exposedProfiles: 0,
  clickedProfiles: 0,
}

const liveRow = {
  campaignId: CAMPAIGN_ID,
  name: 'Winter welcome',
  status: 'published',
  revision: 2,
  startedAt: '2026-11-01T00:00:00.000Z',
  variants: { ...counters, exposedProfiles: 1200, clickedProfiles: 140, conversions: 33 },
  holdout: { ...counters, exposedProfiles: 130 },
  holdoutBasisPoints: 1000,
}

function serve(
  api: FakeApi,
  options: { live?: unknown[]; firstPublished?: boolean; campaigns?: unknown[] } = {},
) {
  api.on('GET', '/analytics/overview', overview)
  api.on('GET', '/analytics/campaigns', json({ items: options.live ?? [liveRow], nextCursor: null }))
  api.on(
    'GET',
    '/installation',
    json({
      platforms: { web: { lastAcceptedAt: '2026-12-03T00:00:00.000Z', clientVersion: '1.0.0' } },
      firstCampaignPublished: options.firstPublished ?? false,
    }),
  )
  api.on('GET', '/campaigns', json({ items: options.campaigns ?? [], nextCursor: null }))
}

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

function measureValue(measure: string): string | null | undefined {
  return document.querySelector(`[data-measure-value="${measure}"]`)?.textContent
}

describe('Dashboard', () => {
  it('is the first screen and shows totals, charts and live campaigns', async () => {
    const { api, router, container } = renderWithApp('/', { role: 'viewer' })
    serve(api)
    expect(await screen.findByRole('heading', { name: 'Dashboard', level: 1 })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/dashboard')
    expect(await screen.findByRole('tab', { name: /^Events/, selected: true })).toBeInTheDocument()
    expect(measureValue('events')).toBe('200')
    expect(measureValue('sessions')).toBe('85')
    expect(measureValue('newProfiles')).toBe('20')
    expect(screen.getByRole('tabpanel')).toContainElement(
      screen.getByRole('group', { name: 'Events per day' }),
    )
    expect(screen.getAllByRole('group', { name: /per day/ })).toHaveLength(1)
    expect(screen.getByText(/-day period · Reporting time zone Asia\/Tokyo/)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Events, Other custom events: 4/ })).toBeInTheDocument()
    expect(screen.getByText('1 kinds · 24 in total')).toBeInTheDocument()

    const table = await screen.findByRole('table', { name: 'Live campaigns' })
    expect(within(table).getByRole('link', { name: 'Report for Winter welcome' })).toHaveAttribute(
      'href',
      `/reports/${CAMPAIGN_ID}`,
    )
    expect(within(table).getByRole('rowheader', { name: /Winter welcome/ })).toBeInTheDocument()
    expect(within(table).getByText('1,200')).toBeInTheDocument()
    expect(within(table).getByText('Holdout 130')).toBeInTheDocument()
    expect(within(table).getByText('Published')).toBeInTheDocument()
    expect(within(table).getByText('11.7%')).toBeInTheDocument()
    expect(within(table).getByText('2.8%')).toBeInTheDocument()
    expect(within(table).getByText('+2.8 pt')).toHaveClass('text-success')
    expect(within(table).getByText('Holdout: 0.0%')).toBeInTheDocument()
    expect(screen.getByText('Approximate')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /All campaigns/ })).toHaveAttribute('href', '/campaigns')

    const [current, previous] = api.requestsTo('GET', '/analytics/overview')
    expect(current?.query.get('from')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(current?.query.get('to')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(previous?.query.get('to')).toBe(
      precedingRange({ from: current?.query.get('from') ?? '', to: current?.query.get('to') ?? '' }).to,
    )
    expect(api.requestsTo('GET', '/analytics/overview')).toHaveLength(2)
    expect(api.requestsTo('GET', '/analytics/campaigns')).toHaveLength(1)
    expect(api.requestsTo('GET', '/installation')).toHaveLength(0)
    expect(screen.queryByText('Getting started')).not.toBeInTheDocument()
    expectAllControlsLabelled(container)
  })

  it('takes the preceding period of the same length', () => {
    expect(precedingRange({ from: '2026-12-02', to: '2026-12-08' })).toEqual({
      from: '2026-11-25',
      to: '2026-12-01',
    })
    expect(precedingRange({ from: '2026-03-01', to: '2026-03-01' })).toEqual({
      from: '2026-02-28',
      to: '2026-02-28',
    })
    expect(precedingRange({ from: '2026-01-01', to: '2026-04-03' })).toEqual({
      from: '2025-09-30',
      to: '2025-12-31',
    })
  })

  it('changes the period with a preset', async () => {
    const { api, user } = renderWithApp('/dashboard', { role: 'analyst' })
    serve(api)
    await screen.findByRole('group', { name: 'Events per day' })
    expect(screen.getByRole('radio', { name: 'Last 7 days' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: '30 days' }))
    await vi.waitFor(() => {
      expect(api.requestsTo('GET', '/analytics/overview')).toHaveLength(4)
    })
    const [first, , second, previous] = api.requestsTo('GET', '/analytics/overview')
    expect(first?.query.get('to')).toBe(second?.query.get('to'))
    expect(second?.query.get('from')).not.toBe(first?.query.get('from'))
    expect(previous?.query.get('to')).toBe(
      precedingRange({ from: second?.query.get('from') ?? '', to: second?.query.get('to') ?? '' }).to,
    )
    expect(screen.getByRole('checkbox', { name: 'Compare with the previous 30 days' })).toBeChecked()
    expect(screen.getByText(/30-day period/)).toBeInTheDocument()

    expect(screen.queryByRole('group', { name: 'Custom range' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: 'Custom range…' }))
    const custom = screen.getByRole('group', { name: 'Custom range' })
    expect(within(custom).getByLabelText('From')).toHaveValue(second?.query.get('from'))
    expect(within(custom).queryByRole('button')).not.toBeInTheDocument()
  })

  it('compares each measure with the preceding period and can stop asking for it', async () => {
    const { api, user } = renderWithApp('/dashboard', { role: 'viewer' })
    api.on('GET', '/analytics/overview', (request) => {
      const isCurrent = Date.parse(request.query.get('to') ?? '') > Date.now() - 3 * 86_400_000
      return isCurrent
        ? overview(request)
        : overviewOf(request, [
            { events: 100, sessions: 0, newProfiles: 25 },
            { events: 60, sessions: 0, newProfiles: 15 },
          ])
    })
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    const events = await screen.findByRole('tab', { name: /^Events/ })
    expect(await within(events).findByText('+25.0%')).toHaveClass('text-success')
    expect(within(events).getByText('Previous 7 days: 160')).toBeInTheDocument()
    const sessions = screen.getByRole('tab', { name: /^Sessions/ })
    expect(within(sessions).getByText('Previous 7 days: 0')).toBeInTheDocument()
    expect(within(sessions).queryByText(/%/)).not.toBeInTheDocument()
    const profiles = screen.getByRole('tab', { name: /^New profiles/ })
    expect(within(profiles).getByText('−50.0%')).toHaveClass('text-danger')
    expect(
      screen.getByRole('group', { name: 'Events per day' }).querySelector('.text-chart-ref'),
    ).not.toBeNull()

    await user.click(screen.getByRole('checkbox', { name: 'Compare with the previous 7 days' }))
    expect(within(events).getByText('Total for 7 days')).toBeInTheDocument()
    expect(within(events).queryByText(/Previous/)).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Events per day' }).querySelector('.text-chart-ref')).toBeNull()
    await user.click(screen.getByRole('radio', { name: '90 days' }))
    await vi.waitFor(() => {
      expect(api.requestsTo('GET', '/analytics/overview')).toHaveLength(3)
    })
    expect(await screen.findAllByText('Total for 90 days')).toHaveLength(3)
    expect(api.requestsTo('GET', '/analytics/overview')).toHaveLength(3)
  })

  it('shows no change from the old period while a new period is loading', async () => {
    const { api, user } = renderWithApp('/dashboard', { role: 'viewer' })
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    api.on('GET', '/analytics/overview', async (request) => {
      calls += 1
      if (calls > 2) await gate
      const isCurrent = Date.parse(request.query.get('to') ?? '') > Date.now() - 3 * 86_400_000
      return isCurrent
        ? overview(request)
        : overviewOf(request, [
            { events: 100, sessions: 0, newProfiles: 25 },
            { events: 60, sessions: 0, newProfiles: 15 },
          ])
    })
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    const events = await screen.findByRole('tab', { name: /^Events/ })
    expect(await within(events).findByText('+25.0%')).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: '90 days' }))
    expect(within(events).queryByText('+25.0%')).not.toBeInTheDocument()
    expect(within(events).queryByText(/^Previous \d+ days: /)).not.toBeInTheDocument()
    expect(within(events).getByText('Loading the previous 90 days…')).toBeInTheDocument()
    expect(events.closest('section')).toHaveAttribute('aria-busy', 'true')
    release()
    expect(await within(events).findByText('+25.0%')).toBeInTheDocument()
    expect(events.closest('section')).not.toHaveAttribute('aria-busy')
  })

  it('says when the preceding period could not be loaded', async () => {
    const { api } = renderWithApp('/dashboard', { role: 'viewer' })
    api.once('GET', '/analytics/overview', overview)
    api.on('GET', '/analytics/overview', apiError(503, 'unavailable'))
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    const events = await screen.findByRole('tab', { name: /^Events/ })
    expect(await within(events).findByText('The previous 7 days could not be loaded.')).toBeInTheDocument()
    expect(measureValue('events')).toBe('200')
  })

  it('switches the chart with the measure tabs and the arrow keys', async () => {
    const { api, user } = renderWithApp('/dashboard', { role: 'viewer' })
    serve(api)
    const events = await screen.findByRole('tab', { name: /^Events/ })
    expect(events).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('tab', { name: /^Sessions/ })).toHaveAttribute('tabindex', '-1')
    expect(document.querySelector('[data-measure-value="events"]')).toHaveClass('md:text-[48px]')
    expect(document.querySelector('[data-measure-value="sessions"]')).toHaveClass('text-[26px]')
    await user.click(screen.getByRole('tab', { name: /^Sessions/ }))
    expect(screen.getByRole('tab', { name: /^Sessions/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('group', { name: 'Sessions per day' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Events per day' })).not.toBeInTheDocument()
    expect(document.querySelector('[data-measure-value="sessions"]')).toHaveClass('md:text-[48px]')
    await user.keyboard('{ArrowRight}')
    const profiles = screen.getByRole('tab', { name: /^New profiles/ })
    expect(document.activeElement).toBe(profiles)
    expect(profiles).toHaveAttribute('aria-selected', 'true')
    const chart = screen.getByRole('group', { name: 'Active and new profiles per day' })
    expect(within(chart).getAllByRole('img', { name: /^Active profiles, / })).toHaveLength(2)
    expect(within(chart).getAllByRole('img', { name: /^New profiles, / })).toHaveLength(2)
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', profiles.id)
    await user.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(events)
    await user.keyboard('{End}')
    expect(document.activeElement).toBe(profiles)
    await user.keyboard('{Home}{ArrowLeft}')
    expect(document.activeElement).toBe(profiles)
  })

  it('offers each chart as a table', async () => {
    const { api, user } = renderWithApp('/dashboard', { role: 'viewer' })
    serve(api)
    await screen.findByRole('group', { name: 'Events per day' })
    const buttons = screen.getAllByRole('button', { name: 'Show as table' })
    expect(buttons).toHaveLength(2)
    await user.click(buttons[0] as HTMLElement)
    const daily = screen.getByRole('table', { name: 'Events per day' })
    expect(
      within(daily)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Category', 'This period', 'Previous 7 days'])
    expect(within(daily).getAllByRole('row')).toHaveLength(3)
    await user.click(buttons[1] as HTMLElement)
    const table = screen.getByRole('table', { name: 'Top custom events' })
    expect(within(table).getByRole('rowheader', { name: 'signup' })).toBeInTheDocument()
  })

  it('shows the difference from the holdout only above the floors', async () => {
    const row = (name: string, variants: object, holdout: object, holdoutBasisPoints = 1000) => ({
      ...liveRow,
      campaignId: `${CAMPAIGN_ID.slice(0, -2)}${String(name.length).padStart(2, '0')}`,
      name,
      variants: { ...counters, ...variants },
      holdout: { ...counters, ...holdout },
      holdoutBasisPoints,
    })
    const live = [
      row('A', { exposedProfiles: 932, clickedProfiles: 121, conversions: 17 }, {}, 0),
      row('BB', { exposedProfiles: 418, clickedProfiles: 37, conversions: 6 }, { exposedProfiles: 46 }),
      row('CCC', {}, {}),
      row('DDDD', { exposedProfiles: 12, clickedProfiles: 1 }, { exposedProfiles: 140 }),
      row('EEEEE', { exposedProfiles: 300 }, { exposedProfiles: 100 }),
      row('FFFFFF', { exposedProfiles: 1000, conversions: 10 }, { exposedProfiles: 100, conversions: 2 }),
    ]
    const { api } = renderWithApp('/dashboard', { role: 'viewer' })
    serve(api, { live })
    const table = await screen.findByRole('table', { name: 'Live campaigns' })
    const rows = within(table).getAllByRole('row').slice(1)
    const cell = (index: number) => rows[index]?.querySelectorAll('td')[4]?.textContent
    expect(cell(0)).toBe('No holdout group')
    expect(within(rows[0] as HTMLElement).getByText('No holdout')).toBeInTheDocument()
    expect(cell(1)).toBe('54 more holdout profiles needed to compare')
    expect(cell(2)).toBe('No impressions yet')
    expect(cell(3)).toBe('88 more exposed profiles needed to compare')
    expect(within(rows[3] as HTMLElement).getAllByText('12 profiles · a rate is shown from 30')).toHaveLength(
      2,
    )
    expect(cell(4)).toBe('No conversions in either group yet')
    expect(within(rows[5] as HTMLElement).getByText('−1.0 pt')).toHaveClass('text-danger')
    expect(within(rows[5] as HTMLElement).getByText('Holdout: 2.0%')).toBeInTheDocument()
    expect(table.textContent).not.toMatch(/significant/i)
  })

  it('applies the floors of the holdout difference at their edges', () => {
    const base = { ...liveRow, holdoutBasisPoints: 500 }
    const at = (variants: number, holdout: number, conversions = 5) =>
      holdoutDifference({
        ...base,
        status: 'published',
        variants: { ...counters, exposedProfiles: variants, conversions },
        holdout: { ...counters, exposedProfiles: holdout, conversions: 1 },
      })
    expect(at(100, 100)).toEqual({ kind: 'difference', points: 4, holdoutRate: 0.01 })
    expect(at(100, 99)).toEqual({ kind: 'holdout-short', missing: 1 })
    expect(at(99, 100)).toEqual({ kind: 'variants-short', missing: 1 })
    expect(at(0, 0)).toEqual({ kind: 'no-impressions' })
    expect(holdoutDifference({ ...base, status: 'published', holdoutBasisPoints: 0 })).toEqual({
      kind: 'no-holdout',
    })
  })

  it('shows live campaigns as cards on a narrow screen', async () => {
    stubViewport(390)
    const { api } = renderWithApp('/dashboard', { role: 'viewer' })
    serve(api)
    const list = await screen.findByRole('list', { name: 'Live campaigns' })
    const card = within(list).getByRole('listitem')
    expect(within(card).getByText('Winter welcome')).toBeInTheDocument()
    expect(within(card).getByText('Difference from the holdout (conversion rate)')).toBeInTheDocument()
    expect(within(card).getByRole('link', { name: 'Report for Winter welcome' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: 'Live campaigns' })).not.toBeInTheDocument()
    expect(document.querySelector('[data-measure-value="events"]')).toHaveClass('text-[40px]')
  })

  it('shows the getting-started checklist until the first publication', async () => {
    const { api } = renderWithApp('/dashboard', { role: 'editor' })
    serve(api)
    const card = (await screen.findByRole('heading', { name: 'Getting started' })).closest(
      'section',
    ) as HTMLElement
    expect(await within(card).findByText('2 of 4 done. Next: Create a campaign.')).toBeInTheDocument()
    const items = within(card).getAllByRole('listitem')
    expect(items.map((item) => item.getAttribute('data-step'))).toEqual([
      'done',
      'done',
      'current',
      'upcoming',
    ])
    expect(items[2]).toHaveAttribute('aria-current', 'step')
    expect(within(items[0] as HTMLElement).getByText('(Done)')).toBeInTheDocument()
    expect(within(items[2] as HTMLElement).getByRole('link', { name: 'New campaign' })).toHaveAttribute(
      'href',
      '/campaigns/new',
    )
    expect(within(items[3] as HTMLElement).queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByRole('tablist', { name: 'Measures' })).toBeInTheDocument()
    expect(api.requestsTo('GET', '/campaigns')[0]?.query.get('limit')).toBe('1')
  })

  it('makes the checklist the main content while the range holds no events', async () => {
    const { api, user } = renderWithApp('/dashboard', { role: 'editor' })
    api.on('GET', '/analytics/overview', (request) =>
      overviewOf(request, [{ events: 0, sessions: 0, newProfiles: 0 }]),
    )
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    api.on('GET', '/installation', json({ platforms: {}, firstCampaignPublished: false }))
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
    expect(await screen.findByText('No data for this period yet')).toBeInTheDocument()
    expect(screen.getByText('0 of 4 done. Next: Install a client in your site or app.')).toBeInTheDocument()
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    expect(screen.getByText('No campaign is live.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open settings' })).toHaveAttribute('href', '/settings')
    expect(screen.queryByRole('button', { name: 'Check for events' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: '30 days' }))
    await screen.findByText(/30-day period/)
    expect(await screen.findByText('No data for this period yet')).toBeInTheDocument()
    expect(api.requestsTo('GET', '/installation')).toHaveLength(1)
  })

  it('checks again for the first event from the checklist', async () => {
    const { api, user } = renderWithApp('/dashboard', { role: 'editor' })
    api.on('GET', '/analytics/overview', (request) => overviewOf(request, []))
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    api.once(
      'GET',
      '/installation',
      json({
        platforms: { web: { lastRejectedAt: '2026-12-03T00:00:00.000Z' } },
        firstCampaignPublished: false,
      }),
    )
    api.on(
      'GET',
      '/installation',
      json({
        platforms: { web: { lastAcceptedAt: '2026-12-03T00:00:00.000Z' } },
        firstCampaignPublished: false,
      }),
    )
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
    expect(await screen.findByText('Waiting for events…')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Check for events' }))
    expect(await screen.findByText('2 of 4 done. Next: Create a campaign.')).toBeInTheDocument()
    expect(api.requestsTo('GET', '/installation')).toHaveLength(2)
    expect(screen.queryByText('Waiting for events…')).not.toBeInTheDocument()
  })

  it('hides the checklist after the first publication', async () => {
    const { api } = renderWithApp('/dashboard', { role: 'owner' })
    serve(api, { firstPublished: true })
    await screen.findByRole('table', { name: 'Live campaigns' })
    await vi.waitFor(() => {
      expect(api.requestsTo('GET', '/installation')).toHaveLength(1)
    })
    expect(screen.queryByText('Getting started')).not.toBeInTheDocument()
    const campaignRequests = api.requestsTo('GET', '/campaigns')
    expect(campaignRequests.filter((request) => request.query.get('counts') !== 'true')).toHaveLength(0)
    expect(document.querySelector('[data-navigation]')).toHaveAttribute('data-navigation', 'rail')
    expect(campaignRequests).toHaveLength(0)
  })

  it('shows empty and error states', async () => {
    const { api, user } = renderWithApp('/dashboard', { role: 'viewer' })
    api.once('GET', '/analytics/overview', apiError(503, 'unavailable'))
    api.on('GET', '/analytics/overview', (request) => overviewOf(request, []))
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    expect(await screen.findByText('The service is temporarily unavailable.')).toBeInTheDocument()
    expect(await screen.findByText('No campaign is live.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findAllByText('No data for this period.')).toHaveLength(2)
    expect(measureValue('events')).toBe('0')
  })

  it('is hidden from an operator without analytics:read', async () => {
    renderWithApp('/dashboard', { permissions: ['segment:read'] })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Dashboard' })).not.toBeInTheDocument()
  })

  it('writes Japanese text', async () => {
    const { api } = renderWithApp('/dashboard', { role: 'viewer', language: 'ja' })
    serve(api)
    expect(await screen.findByRole('heading', { name: 'ダッシュボード', level: 1 })).toBeInTheDocument()
    expect(await screen.findByRole('table', { name: '公開中のお知らせ' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^イベント数/ })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '前の 7 日と比べる' })).toBeChecked()
    expect(screen.getByRole('radio', { name: '直近 7 日' })).toBeChecked()
    expect(
      screen.getByText(
        /^(?:\d+年)?\d+月\d+日\(.\) – (?:\d+年)?\d+月\d+日\(.\)の 7 日間 ・ 集計用のタイムゾーン Asia\/Tokyo$/,
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '日ごとのイベント数' })).toBeInTheDocument()
    expect(screen.getByText('+2.8 ポイント')).toBeInTheDocument()
    expect(screen.getByText('表示しない人は 0.0%')).toBeInTheDocument()
  })
})
