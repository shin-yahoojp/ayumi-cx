import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FEED_POLL_MS, FEED_WATCH_RENEW_MS } from '../../src/features/insights/event-feed.js'
import { apiError, expectAllControlsLabelled, json, renderWithApp, type FakeApi } from '../support/index.js'
import { CAMPAIGN_ID, VARIANT_A, VISITOR_ID, storedEvent } from './fixtures.js'

const UNTIL = '2026-12-04T10:10:00.000Z'

function serve(api: FakeApi) {
  api.on('POST', '/feed/watch', json({ until: UNTIL }))
  api.on(
    'GET',
    '/feed',
    json({
      items: [
        storedEvent(1),
        storedEvent(2, {
          type: 'custom',
          name: 'checkout',
          page: undefined,
          screen: { name: 'Cart' },
          platform: 'ios',
        }),
        storedEvent(3, {
          type: 'campaign_impression',
          page: undefined,
          campaign: { campaignId: CAMPAIGN_ID, arm: VARIANT_A, revision: 2, applied: false },
        }),
      ],
      nextCursor: null,
    }),
  )
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('Live event feed', () => {
  it('watches and polls only while the screen is open, marking timer requests as background', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const { api, router } = renderWithApp('/events', { role: 'analyst' })
      serve(api)
      api.on('GET', '/segments', json({ items: [], nextCursor: null }))
      await advance(50)
      const watches = () => api.requestsTo('POST', '/feed/watch')
      const polls = () => api.requestsTo('GET', '/feed')
      expect(watches()).toHaveLength(1)
      expect(watches()[0]?.headers.get('X-Ayumi-Background')).toBeNull()
      expect(watches()[0]?.body).toBeUndefined()
      expect(polls()).toHaveLength(1)
      expect(polls()[0]?.headers.get('X-Ayumi-Background')).toBeNull()

      await advance(FEED_POLL_MS)
      expect(polls()).toHaveLength(2)
      expect(polls()[1]?.headers.get('X-Ayumi-Background')).toBe('1')

      await advance(FEED_WATCH_RENEW_MS - FEED_POLL_MS)
      expect(watches()).toHaveLength(2)
      expect(watches()[1]?.headers.get('X-Ayumi-Background')).toBe('1')
      expect(polls().length).toBeGreaterThanOrEqual(FEED_WATCH_RENEW_MS / FEED_POLL_MS)
      expect(
        polls().every((request, index) => index === 0 || request.headers.get('X-Ayumi-Background') === '1'),
      ).toBe(true)

      await act(async () => {
        await router.navigate('/segments')
      })
      for (let turn = 0; turn < 200 && !screen.queryByRole('heading', { name: 'Segments' }); turn += 1) {
        await act(async () => {
          await new Promise((resolve) => setImmediate(resolve))
        })
        await advance(5)
      }
      expect(screen.getByRole('heading', { name: 'Segments' })).toBeInTheDocument()
      const watchCount = watches().length
      const pollCount = polls().length
      await advance(3 * FEED_WATCH_RENEW_MS)
      expect(watches()).toHaveLength(watchCount)
      expect(polls()).toHaveLength(pollCount)
    } finally {
      vi.useRealTimers()
    }
  })

  it('labels the view as a sample and shows events without visitor identifiers', async () => {
    const { api, container } = renderWithApp('/events', { role: 'editor' })
    serve(api)
    expect(await screen.findByText('Sample')).toBeInTheDocument()
    expect(screen.getByText('This is a sample, collected only while this screen is open')).toBeInTheDocument()
    const table = await screen.findByRole('table', { name: 'Recent events' })
    expect(within(table).getByText('/products')).toBeInTheDocument()
    expect(within(table).getByText('checkout')).toBeInTheDocument()
    expect(within(table).getByText('Cart')).toBeInTheDocument()
    expect(within(table).getByText('Not applied')).toBeInTheDocument()
    expect(table.textContent).not.toContain('3f0e2a52')
    expectAllControlsLabelled(container)
  })

  it('filters by type and name and refuses an invalid name', async () => {
    const { api, user } = renderWithApp('/events', { role: 'analyst' })
    serve(api)
    await screen.findByRole('table', { name: 'Recent events' })
    await user.type(screen.getByLabelText(/^Custom event name/), '9 bad')
    await user.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(screen.getByText(/Use a letter first/)).toBeInTheDocument()
    expect(api.requestsTo('GET', '/feed').every((request) => !request.query.has('name'))).toBe(true)

    await user.clear(screen.getByLabelText(/^Custom event name/))
    await user.type(screen.getByLabelText(/^Custom event name/), 'checkout')
    await user.selectOptions(screen.getByLabelText('Type'), 'custom')
    await user.click(screen.getByRole('button', { name: 'Apply filters' }))
    await vi.waitFor(() => {
      const last = api.requestsTo('GET', '/feed').at(-1)
      expect(last?.query.get('type')).toBe('custom')
      expect(last?.query.get('name')).toBe('checkout')
      expect(last?.headers.get('X-Ayumi-Background')).toBeNull()
    })
  })

  it('shows the empty state', async () => {
    const { api } = renderWithApp('/events', { role: 'analyst' })
    api.on('POST', '/feed/watch', json({ until: UNTIL }))
    api.on('GET', '/feed', json({ items: [], nextCursor: null }))
    expect(await screen.findByText('No events in the sample')).toBeInTheDocument()
  })

  it('says in Japanese that nothing has arrived, or that nothing matches the filter', async () => {
    const { api, user } = renderWithApp('/events', { role: 'analyst', language: 'ja' })
    api.on('POST', '/feed/watch', json({ until: UNTIL }))
    api.on('GET', '/feed', json({ items: [], nextCursor: null }))
    expect(await screen.findByText('まだイベントは届いていません')).toBeInTheDocument()
    expect(screen.getByText('サイトやアプリを操作すると、数秒でここに表示されます。')).toBeInTheDocument()
    await user.type(screen.getByLabelText(/^カスタムイベント名/), 'checkout')
    await user.click(screen.getByRole('button', { name: '絞り込む' }))
    expect(await screen.findByText('条件に合うイベントはまだありません')).toBeInTheDocument()
    expect(screen.getByText('条件に合うイベントが届くと、数秒でここに表示されます。')).toBeInTheDocument()
    expect(screen.queryByText('まだイベントは届いていません')).not.toBeInTheDocument()
  })

  it('keeps the English empty state the same with a filter', async () => {
    const { api, user } = renderWithApp('/events', { role: 'analyst' })
    api.on('POST', '/feed/watch', json({ until: UNTIL }))
    api.on('GET', '/feed', json({ items: [], nextCursor: null }))
    await screen.findByText('No events in the sample')
    await user.selectOptions(screen.getByLabelText('Type'), 'custom')
    await user.click(screen.getByRole('button', { name: 'Apply filters' }))
    await vi.waitFor(() => {
      expect(api.requestsTo('GET', '/feed').at(-1)?.query.get('type')).toBe('custom')
    })
    expect(await screen.findByText('No events in the sample')).toBeInTheDocument()
    expect(
      screen.getByText('Use the site or app now; events appear here within a few seconds.'),
    ).toBeInTheDocument()
  })

  it('reports a failed start and retries', async () => {
    const { api, user } = renderWithApp('/events', { role: 'analyst' })
    api.once('POST', '/feed/watch', apiError(503, 'unavailable'))
    serve(api)
    expect(await screen.findByText('The live view could not be started.')).toBeInTheDocument()
    expect(api.requestsTo('GET', '/feed')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('table', { name: 'Recent events' })).toBeInTheDocument()
  })

  it('shows the error state when the feed cannot be read', async () => {
    const { api } = renderWithApp('/events', { role: 'analyst' })
    api.on('POST', '/feed/watch', json({ until: UNTIL }))
    api.on('GET', '/feed', apiError(403, 'forbidden'))
    expect(await screen.findByText('You do not have permission to do this.')).toBeInTheDocument()
  })

  it('is not available to a viewer', async () => {
    const { api } = renderWithApp('/events', { role: 'viewer' })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
    expect(api.requestsTo('POST', '/feed/watch')).toHaveLength(0)
    expect(screen.queryByRole('link', { name: 'Events' })).not.toBeInTheDocument()
  })

  it('writes Japanese text', async () => {
    const { api } = renderWithApp('/events', { role: 'analyst', language: 'ja' })
    serve(api)
    expect(await screen.findByText('一部だけ')).toBeInTheDocument()
    expect(await screen.findByRole('table', { name: '最近のイベント' })).toBeInTheDocument()
  })

  function detailValue(details: HTMLElement, label: string): string | null {
    const term = within(details).getByText(label, { selector: 'dt' })
    return term.nextElementSibling?.textContent ?? null
  }

  function serveFixedValues(api: FakeApi) {
    api.on('POST', '/feed/watch', json({ until: UNTIL }))
    api.on(
      'GET',
      '/feed',
      json({
        items: [
          storedEvent(1),
          storedEvent(4, {
            type: 'campaign_exposure',
            page: undefined,
            campaign: {
              campaignId: CAMPAIGN_ID,
              arm: 'holdout',
              revision: 2,
              reason: 'navigation',
              renderError: 'occupied',
              applied: true,
            },
          }),
        ],
        nextCursor: null,
      }),
    )
  }

  it('names event types and fixed values in Japanese, keeping the internal type name beside it', async () => {
    const { api, user } = renderWithApp('/events', { role: 'analyst', language: 'ja' })
    serveFixedValues(api)
    const table = await screen.findByRole('table', { name: '最近のイベント' })
    expect(within(table).getByText('ページの表示')).toBeInTheDocument()
    expect(within(table).getByText('page_view')).toHaveClass('font-mono')
    expect(screen.getByRole('option', { name: 'ページの表示(page_view)' })).toBeInTheDocument()
    expect(within(table).getAllByText('Web')).toHaveLength(2)
    await user.click(within(table).getByRole('button', { name: '「お知らせの対象になった」の詳細を開く' }))
    const details = await screen.findByRole('dialog')
    expect(within(details).getByText('表示しないグループ')).toBeInTheDocument()
    expect(detailValue(details, '集計の回')).toBe('2 回目')
    expect(detailValue(details, '集計に入れた')).toBe('はい')
    expect(detailValue(details, 'プラットフォーム')).toBe('Web')
    expect(within(details).getByText('ページや画面を移って閉じた')).toBeInTheDocument()
    expect(within(details).getByText('同じ位置にほかのメッセージが出ていた')).toBeInTheDocument()
    expect(within(details).queryByText('holdout')).not.toBeInTheDocument()
  })

  it('keeps the internal names in English', async () => {
    const { api, user } = renderWithApp('/events', { role: 'analyst' })
    serveFixedValues(api)
    const table = await screen.findByRole('table', { name: 'Recent events' })
    expect(within(table).getByText('page_view')).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'page_view' })).toBeInTheDocument()
    await user.click(within(table).getByRole('button', { name: /campaign_exposure/ }))
    const details = await screen.findByRole('dialog')
    expect(within(details).getByText('holdout')).toHaveClass('font-mono')
    expect(within(details).getByText('navigation')).toBeInTheDocument()
    expect(within(details).getByText('occupied')).toBeInTheDocument()
    expect(detailValue(details, 'Revision')).toBe('2')
    expect(detailValue(details, 'Platform')).toBe('web')
  })

  describe('pause, new rows and the side panel', () => {
    const fakeTimers = () =>
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const settle = async () => {
      for (let turn = 0; turn < 20; turn += 1) {
        await act(async () => {
          await new Promise((resolve) => setImmediate(resolve))
        })
        await advance(5)
      }
    }
    const stubWide = (finePointer = true) => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        media: query,
        matches: query.includes('pointer: fine')
          ? finePointer
          : Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0) <= 1440,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }))
    }
    beforeEach(() => {
      stubWide()
    })
    afterEach(() => {
      vi.unstubAllGlobals()
    })
    const rowsOf = () =>
      within(screen.getByRole('table', { name: 'Recent events' }))
        .getAllByRole('row')
        .slice(1)

    function serveGrowing(api: FakeApi) {
      api.on('POST', '/feed/watch', json({ until: UNTIL }))
      let call = 0
      api.on('GET', '/feed', () => {
        call += 1
        const items = Array.from({ length: Math.min(2 + call - 1, 4) }, (_, index) =>
          storedEvent(10 - index, {
            type: 'custom',
            name: `event${String(10 - index)}`,
            page: undefined,
            screen: { name: 'Cart' },
          }),
        )
        return json({ items, nextCursor: null })
      })
    }

    it('makes no request while paused and renews the watch and fetches at once on resume', async () => {
      fakeTimers()
      try {
        const { api } = renderWithApp('/events', { role: 'analyst' })
        serve(api)
        await advance(50)
        const watches = () => api.requestsTo('POST', '/feed/watch')
        const polls = () => api.requestsTo('GET', '/feed')
        expect(screen.getAllByRole('status').some((node) => node.textContent.includes('Receiving'))).toBe(
          true,
        )

        fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
        await advance(10)
        expect(screen.getAllByRole('status').some((node) => node.textContent.includes('Paused'))).toBe(true)
        const watchCount = watches().length
        const pollCount = polls().length
        await advance(2 * FEED_WATCH_RENEW_MS)
        expect(watches()).toHaveLength(watchCount)
        expect(polls()).toHaveLength(pollCount)

        fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
        await advance(50)
        expect(watches()).toHaveLength(watchCount + 1)
        expect(polls()).toHaveLength(pollCount + 1)
        await advance(FEED_WATCH_RENEW_MS)
        expect(watches()).toHaveLength(watchCount + 2)
        expect(polls().length).toBeGreaterThan(pollCount + 1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('applies a filter chosen while paused only when resuming', async () => {
      fakeTimers()
      try {
        const { api } = renderWithApp('/events', { role: 'analyst' })
        serve(api)
        await settle()
        const polls = () => api.requestsTo('GET', '/feed')
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
        await advance(10)
        const pollCount = polls().length
        fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'custom' } })
        fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
        await settle()
        expect(polls()).toHaveLength(pollCount)
        expect(screen.getByText('Resume to load the events for this filter.')).toBeInTheDocument()
        expect(screen.getByText(/^Updated \d{2}:\d{2}:\d{2}/)).toBeInTheDocument()
        expect(screen.getAllByRole('status').some((node) => node.textContent.includes('Paused'))).toBe(true)

        fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
        await settle()
        expect(polls()).toHaveLength(pollCount + 1)
        expect(polls().at(-1)?.query.get('type')).toBe('custom')
        expect(screen.getByRole('table', { name: 'Recent events' })).toBeInTheDocument()
      } finally {
        vi.useRealTimers()
      }
    })

    it('shows when the feed was last updated at every width', async () => {
      const { api } = renderWithApp('/events', { role: 'analyst' })
      serve(api)
      await screen.findByRole('table', { name: 'Recent events' })
      const updated = await screen.findByText(/^Updated \d{2}:\d{2}:\d{2} · every 5 seconds$/)
      expect(updated.className).not.toMatch(/hidden/)
    })

    it('marks arrivals in one status line and never makes the table a live region', async () => {
      fakeTimers()
      try {
        const { api } = renderWithApp('/events', { role: 'analyst' })
        serveGrowing(api)
        await settle()
        expect(screen.queryByText(/^New events:/)).not.toBeInTheDocument()
        await advance(FEED_POLL_MS)
        const line = screen.getByText('New events: 1')
        expect(line).toHaveAttribute('role', 'status')
        expect(screen.queryByRole('log')).not.toBeInTheDocument()
        expect(screen.getByRole('table', { name: 'Recent events' }).closest('[aria-live]')).toBeNull()
        await advance(FEED_POLL_MS)
        expect(screen.getByText('New events: 1')).toBeInTheDocument()
        await advance(FEED_POLL_MS)
        expect(screen.queryByText(/^New events:/)).not.toBeInTheDocument()
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps the rows still while the pointer is over the table and shows arrivals on request', async () => {
      fakeTimers()
      try {
        const { api } = renderWithApp('/events', { role: 'analyst' })
        serveGrowing(api)
        await settle()
        const table = screen.getByRole('table', { name: 'Recent events' })
        expect(rowsOf()).toHaveLength(2)
        fireEvent.pointerEnter(table, { pointerType: 'mouse' })
        await advance(FEED_POLL_MS)
        expect(rowsOf()).toHaveLength(2)
        expect(screen.getByRole('button', { name: 'Show 1 new events' })).toBeInTheDocument()
        await advance(FEED_POLL_MS)
        expect(rowsOf()).toHaveLength(2)
        expect(screen.getByRole('button', { name: 'Show 2 new events' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Show 2 new events' }))
        expect(rowsOf()).toHaveLength(4)
        fireEvent.pointerLeave(table, { pointerType: 'mouse' })
        expect(screen.queryByRole('button', { name: /^Show \d+ new events$/ })).not.toBeInTheDocument()
      } finally {
        vi.useRealTimers()
      }
    })

    it('leaves the side panel open when Escape closes a dialog above it', async () => {
      fakeTimers()
      try {
        const { api } = renderWithApp('/events', { role: 'analyst' })
        serveGrowing(api)
        api.on('GET', '/campaigns', (request) =>
          json({
            items: [],
            nextCursor: null,
            ...(request.query.get('counts') === 'true'
              ? { counts: { draft: 0, in_review: 0, published: 0, paused: 0 } }
              : {}),
          }),
        )
        await settle()
        const opener = screen.getByRole('button', { name: 'Show details of event10' })
        fireEvent.click(opener)
        expect(screen.getByLabelText('Event details')).toBeInTheDocument()
        fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
        const dialog = screen.getByRole('dialog', { name: 'Search and run' })
        fireEvent.keyDown(within(dialog).getByRole('combobox'), { key: 'Escape' })
        expect(screen.queryByRole('dialog', { name: 'Search and run' })).not.toBeInTheDocument()
        expect(screen.getByLabelText('Event details')).toBeInTheDocument()
        expect(opener).toHaveAttribute('aria-expanded', 'true')
      } finally {
        vi.useRealTimers()
      }
    })

    it('opens a row in a side panel with the whole event, keeps rows still and copies it as JSON', async () => {
      fakeTimers()
      const writeText = vi.fn((_text: string) => Promise.resolve())
      try {
        const { api } = renderWithApp('/events', { role: 'owner' })
        Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true })
        serveGrowing(api)
        await settle()
        const opener = screen.getByRole('button', { name: 'Show details of event10' })
        expect(opener).toHaveAttribute('aria-expanded', 'false')
        fireEvent.click(opener)
        expect(opener).toHaveAttribute('aria-expanded', 'true')
        const panel = screen.getByLabelText('Event details')
        expect(within(panel).getByRole('heading', { level: 2 })).toHaveTextContent('event10')
        expect(within(panel).getByText('Cart')).toBeInTheDocument()
        expect(within(panel).getByText(`v:${VISITOR_ID}`)).toBeInTheDocument()
        const profileLink = within(panel).getByRole('link', { name: 'Open profile' })
        expect(profileLink).toHaveAttribute('href', '/profiles')
        expect(profileLink.getAttribute('href')).not.toContain(VISITOR_ID)

        await advance(FEED_POLL_MS)
        expect(rowsOf()).toHaveLength(2)
        expect(screen.getByRole('button', { name: 'Show 1 new events' })).toBeInTheDocument()

        await act(async () => {
          fireEvent.click(within(panel).getByRole('button', { name: 'Copy as JSON' }))
          await Promise.resolve()
        })
        expect(writeText).toHaveBeenCalledTimes(1)
        const copied: unknown = JSON.parse(writeText.mock.calls[0]?.[0] ?? 'null')
        expect(copied).toMatchObject({ type: 'custom', name: 'event10' })

        fireEvent.keyDown(opener, { key: 'Escape' })
        expect(screen.queryByLabelText('Event details')).not.toBeInTheDocument()
        expect(rowsOf()).toHaveLength(3)
        expect(opener).toHaveFocus()
      } finally {
        vi.useRealTimers()
      }
    })

    it('shows the time of day only in the first column and no profile link without profile access', async () => {
      const { api } = renderWithApp('/events', { role: 'editor' })
      serve(api)
      const table = await screen.findByRole('table', { name: 'Recent events' })
      const first = within(table).getAllByRole('rowheader')[0]
      expect(first?.textContent).toMatch(/^\d{2}:\d{2}:\d{2}$/)
      expect(within(table).getByText('custom')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Show details of page_view' }))
      expect(screen.getByLabelText('Event details')).toBeInTheDocument()
      expect(screen.queryByRole('link', { name: 'Open profile' })).not.toBeInTheDocument()
    })

    it('writes every time of the side panel in the operator own time zone, naming the zone', async () => {
      vi.stubEnv('TZ', 'Asia/Tokyo')
      try {
        const { api } = renderWithApp('/events', { role: 'analyst', meta: { timezone: 'UTC' } })
        api.on('POST', '/feed/watch', json({ until: UNTIL }))
        api.on(
          'GET',
          '/feed',
          json({
            items: [
              storedEvent(1, {
                occurredAt: '2026-12-03T14:58:35.973Z',
                receivedAt: '2026-12-03T14:58:36.008Z',
              }),
            ],
            nextCursor: null,
          }),
        )
        const table = await screen.findByRole('table', { name: 'Recent events' })
        expect(within(table).getAllByRole('rowheader')[0]).toHaveTextContent(/^23:58:36$/)
        expect(within(table).getAllByRole('rowheader')[0]?.querySelector('time')).toHaveAttribute(
          'datetime',
          expect.stringMatching(/^2026-12-03T14:58:36/),
        )
        fireEvent.click(screen.getByRole('button', { name: 'Show details of page_view' }))
        const panel = screen.getByLabelText('Event details')
        expect(panel).not.toHaveTextContent(/14:58/)
        expect(panel).toHaveTextContent('Dec 3, 2026, 23:58:36 GMT+9 ・')
        expect(within(panel).getByText('Dec 3, 2026, 23:58:35.973 GMT+9')).toBeInTheDocument()
        expect(within(panel).getByText('Dec 3, 2026, 23:58:36.008 GMT+9')).toBeInTheDocument()
        expect(panel.querySelector('time')?.textContent).toContain('GMT+9')
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it('writes the pause control and the state in Japanese', async () => {
      const { api } = renderWithApp('/events', { role: 'analyst', language: 'ja' })
      serve(api)
      expect(await screen.findByRole('button', { name: '一時停止' })).toBeInTheDocument()
      expect(screen.getAllByRole('status').some((node) => node.textContent.includes('受信中'))).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: '一時停止' }))
      expect(screen.getByRole('button', { name: '再開' })).toBeInTheDocument()
    })
  })
})
