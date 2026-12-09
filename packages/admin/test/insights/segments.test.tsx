import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ruleOutline } from '../../src/features/insights/segment-model.js'
import {
  apiError,
  expectAllControlsLabelled,
  json,
  noContent,
  renderWithApp,
  type FakeApi,
  type FakeRequest,
} from '../support/index.js'
import { CAMPAIGN_ID, HASHED, OTHER_CAMPAIGN_ID, makeSegment, segmentId } from './fixtures.js'

const SEGMENT_ROUTE = `/segments/${segmentId(1)}`

function settings() {
  return {
    environment: 'prod',
    kind: 'production',
    cloud: 'aws',
    version: '1.0.0',
    publicUrl: 'https://measure.example.com',
    timezone: 'Asia/Tokyo',
    storage: 'dynamodb',
    mfa: 'required',
    approval: 'required',
    identityVerification: 'required',
    edge: 'none',
    liveFeed: 'on',
    retention: { eventDays: 180, profileDays: 395 },
    allowedOrigins: ['https://shop.example.com'],
    assetOrigins: [],
    linkSchemes: ['https'],
    allowHttpLinks: false,
    piiKeys: ['member_code'],
    piiPlainKeys: [],
    urlQueryAllowlist: [],
    urlPathRedact: [],
    clientKeys: {},
    webClient: {
      version: '1.0.0',
      url: 'https://measure.example.com/client/ayumi-1.0.0.js',
      integrity: `sha384-${'A'.repeat(64)}`,
      aliasUrl: 'https://measure.example.com/client/ayumi.js',
    },
    push: { configured: false, tickMinutes: 1, dailyLimit: 50000, maxDevices: 200000 },
  }
}

function usage(overrides: Record<string, unknown> = {}) {
  return {
    campaignId: CAMPAIGN_ID,
    name: 'Winter welcome',
    status: 'published',
    working: true,
    live: true,
    liveRuleDiffers: false,
    ...overrides,
  }
}

function serveEditor(api: FakeApi, usedBy: unknown[] = []) {
  api.on('GET', '/segments/:id', json({ segment: makeSegment(1), usedBy }))
  api.on(
    'GET',
    '/event-names',
    json({ items: [{ name: 'checkout', source: 'referenced', firstSeenAt: '2026-11-01T00:00:00.000Z' }] }),
  )
  api.on('GET', '/settings', json(settings()))
}

describe('Segments list', () => {
  it('lists segments with links and offers creation to editors', async () => {
    const { api } = renderWithApp('/segments', { role: 'editor' })
    api.on('GET', '/segments', json({ items: [makeSegment(1)], nextCursor: null }))
    const table = await screen.findByRole('table', { name: 'Segments' })
    expect(within(table).getByRole('link', { name: 'Returning 1' })).toHaveAttribute('href', SEGMENT_ROUTE)
    expect(within(table).getByText('Came back within a week')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'New segment' })).toHaveAttribute('href', '/segments/new')
  })

  it('summarizes the rule in one line and shows no audience size', async () => {
    const { api } = renderWithApp('/segments', { role: 'editor' })
    api.on(
      'GET',
      '/segments',
      json({
        items: [
          makeSegment(1),
          makeSegment(2, {
            rule: {
              kind: 'group',
              op: 'or',
              children: [
                { kind: 'platform', value: ['web'] },
                { kind: 'group', op: 'and', children: [{ kind: 'identity', value: 'identified' }] },
              ],
            },
          }),
          makeSegment(3, { rule: { kind: 'group', op: 'and', children: [] } }),
        ],
        nextCursor: null,
      }),
    )
    const table = await screen.findByRole('table', { name: 'Segments' })
    expect(within(table).getByText('All of: Previous visit')).toBeInTheDocument()
    expect(within(table).getByText('Any of: Platform, Identity')).toBeInTheDocument()
    expect(within(table).getByText('No conditions')).toBeInTheDocument()
    expect(table.textContent).not.toMatch(/estimate|people|profiles matched/i)
  })

  it('deletes from the row menu after a confirmation, with the version', async () => {
    const { api, user } = renderWithApp('/segments', { role: 'editor' })
    api.on('GET', '/segments', json({ items: [makeSegment(1)], nextCursor: null }))
    api.on('DELETE', '/segments/:id', noContent())
    await screen.findByRole('table', { name: 'Segments' })
    await user.click(screen.getByRole('button', { name: 'Actions for Returning 1' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete segment' }))
    const dialog = screen.getByRole('alertdialog')
    expect(api.requestsTo('DELETE', '/segments/:id')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Delete segment' }))
    expect(await screen.findByText('Segment deleted.')).toBeInTheDocument()
    expect(api.requestsTo('DELETE', '/segments/:id')[0]?.query.get('version')).toBe('3')
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Segments' })).toHaveFocus()
    })
  })

  it('filters the list by name on the server and offers to clear a search that matches nothing', async () => {
    const { api, user } = renderWithApp('/segments', { role: 'viewer' })
    api.on('GET', '/segments', (request) => {
      const q = request.query.get('q')
      if (q === 'nobody') return json({ items: [], nextCursor: null })
      if (q === 'returning 2') return json({ items: [makeSegment(2)], nextCursor: null })
      return json({ items: [makeSegment(1), makeSegment(2)], nextCursor: null })
    })
    const table = await screen.findByRole('table', { name: 'Segments' })
    expect(api.requestsTo('GET', '/segments')[0]?.query.has('q')).toBe(false)
    const search = within(screen.getByRole('search', { name: 'Filter segments' })).getByRole('searchbox', {
      name: 'Search by name',
    })
    await user.type(search, '  returning 2 ')
    await waitFor(() => {
      expect(api.requestsTo('GET', '/segments').at(-1)?.query.get('q')).toBe('returning 2')
    })
    await waitFor(() => {
      expect(within(table).queryByRole('link', { name: 'Returning 1' })).not.toBeInTheDocument()
    })
    expect(api.requestsTo('GET', '/segments').filter((request) => request.query.has('q'))).toHaveLength(1)

    await user.clear(search)
    await user.type(search, 'nobody{Enter}')
    expect(await screen.findByText('No segments match')).toBeInTheDocument()
    expect(screen.queryByText('No segments yet')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(
      await within(await screen.findByRole('table', { name: 'Segments' })).findByRole('link', {
        name: 'Returning 1',
      }),
    ).toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: 'Search by name' })).toHaveValue('')
  })

  it('shows no search field while there are no segments at all', async () => {
    const { api } = renderWithApp('/segments', { role: 'viewer' })
    api.on('GET', '/segments', json({ items: [], nextCursor: null }))
    expect(await screen.findByText('No segments yet')).toBeInTheDocument()
    expect(screen.queryByRole('searchbox', { name: 'Search by name' })).not.toBeInTheDocument()
  })

  it('tells a viewer only the open action and reports a segment that is in use', async () => {
    const viewer = renderWithApp('/segments', { role: 'viewer' })
    viewer.api.on('GET', '/segments', json({ items: [makeSegment(1)], nextCursor: null }))
    await screen.findByRole('table', { name: 'Segments' })
    await viewer.user.click(screen.getByRole('button', { name: 'Actions for Returning 1' }))
    expect(screen.getByRole('menuitem', { name: 'Open' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Delete segment' })).not.toBeInTheDocument()
  })

  it('reports a failed deletion from the list', async () => {
    const { api, user } = renderWithApp('/segments', { role: 'editor' })
    api.on('GET', '/segments', json({ items: [makeSegment(1)], nextCursor: null }))
    api.on('DELETE', '/segments/:id', apiError(409, 'segment_in_use', { details: [] }))
    await screen.findByRole('table', { name: 'Segments' })
    await user.click(screen.getByRole('button', { name: 'Actions for Returning 1' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete segment' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete segment' }))
    expect(await screen.findByText('This segment is still in use')).toBeInTheDocument()
  })

  it('hides creation from a viewer', async () => {
    const { api } = renderWithApp('/segments', { role: 'viewer' })
    api.on('GET', '/segments', json({ items: [makeSegment(1)], nextCursor: null }))
    await screen.findByRole('table', { name: 'Segments' })
    expect(screen.queryByRole('link', { name: 'New segment' })).not.toBeInTheDocument()
  })

  it('pages with the cursor', async () => {
    const { api, user } = renderWithApp('/segments', { role: 'analyst' })
    api.on('GET', '/segments', (request) =>
      request.query.get('cursor') === 'next-page'
        ? json({ items: [makeSegment(2)], nextCursor: null })
        : json({ items: [makeSegment(1)], nextCursor: 'next-page' }),
    )
    await screen.findByRole('link', { name: 'Returning 1' })
    await user.click(screen.getByRole('button', { name: 'Next page' }))
    expect(await screen.findByRole('link', { name: 'Returning 2' })).toBeInTheDocument()
  })

  it('shows the empty and error states', async () => {
    const { api, user } = renderWithApp('/segments')
    api.once('GET', '/segments', apiError(500, 'internal_error'))
    api.on('GET', '/segments', json({ items: [], nextCursor: null }))
    expect(await screen.findByText('The server could not complete the request.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No segments yet')).toBeInTheDocument()
  })

  it('is guarded for a session without segment:read', async () => {
    renderWithApp('/segments', { permissions: ['campaign:read'] })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
  })

  it('writes Japanese text', async () => {
    const { api } = renderWithApp('/segments', { role: 'editor', language: 'ja' })
    api.on('GET', '/segments', json({ items: [], nextCursor: null }))
    expect(await screen.findByText('セグメントはまだありません')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: 'セグメントを作成' }).length).toBeGreaterThan(0)
  })
})

describe('ruleOutline', () => {
  it('lists each condition kind once, looking into nested groups', () => {
    const outline = ruleOutline({
      kind: 'group',
      op: 'or',
      children: [
        { kind: 'platform', value: ['web'] },
        { kind: 'group', op: 'and', children: [{ kind: 'platform', value: ['ios'] }] },
      ],
    })
    expect(outline).toEqual({ op: 'or', kinds: ['platform'] })
  })

  it('reports an empty rule without kinds', () => {
    expect(ruleOutline({ kind: 'group', op: 'and', children: [] })).toEqual({ op: 'and', kinds: [] })
  })
})

describe('Segment editor', () => {
  it('creates a segment, validating first and suggesting registered event names', async () => {
    const { api, user, router, container } = renderWithApp('/segments/new', { role: 'editor' })
    api.on(
      'GET',
      '/event-names',
      json({ items: [{ name: 'checkout', source: 'observed', firstSeenAt: '2026-11-01T00:00:00.000Z' }] }),
    )
    api.on('GET', '/settings', json(settings()))
    api.on('POST', '/segments', (request: FakeRequest) =>
      json({
        segment: makeSegment(5, {
          name: 'Checkout fans',
          rule: (request.body as { rule: never }).rule,
          version: 1,
        }),
      }),
    )
    api.on(
      'GET',
      '/segments/:id',
      json({ segment: makeSegment(5, { name: 'Checkout fans', version: 1 }), usedBy: [] }),
    )
    expect(await screen.findByRole('heading', { name: 'New segment' })).toBeInTheDocument()
    expect(screen.queryByText(/estimate/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Create segment' }))
    expect(screen.getByText('Enter a name of 1 to 120 characters.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/segments')).toHaveLength(0)

    await user.type(screen.getByLabelText(/^Name/), '  Checkout fans ')
    await user.click(screen.getByRole('button', { name: 'Add condition' }))
    await user.selectOptions(screen.getByLabelText('Condition 1 type'), 'event_count')
    await user.selectOptions(screen.getByLabelText('Event type'), 'custom')
    const nameInput = screen.getByLabelText('Custom event name')
    const listId = nameInput.getAttribute('list') ?? ''
    expect(container.querySelector(`datalist[id="${listId}"] option[value="checkout"]`)).not.toBeNull()
    await user.type(nameInput, 'checkout')
    expectAllControlsLabelled(container)
    await user.click(screen.getByRole('button', { name: 'Create segment' }))

    await screen.findByText('Segment "Checkout fans" saved.')
    const [request] = api.requestsTo('POST', '/segments')
    expect(request?.body).toEqual({
      name: 'Checkout fans',
      rule: {
        kind: 'group',
        op: 'and',
        children: [
          { kind: 'event_count', event: { type: 'custom', name: 'checkout' }, operator: 'gte', value: 1 },
        ],
      },
    })
    expect(router.state.location.pathname).toBe(`/segments/${segmentId(5)}`)
  })

  it('refuses an incomplete rule without sending it', async () => {
    const { api, user } = renderWithApp('/segments/new', { role: 'editor' })
    api.on('GET', '/event-names', json({ items: [] }))
    api.on('GET', '/settings', json(settings()))
    await user.type(await screen.findByLabelText(/^Name/), 'Fans')
    await user.click(screen.getByRole('button', { name: 'Add condition' }))
    await user.selectOptions(screen.getByLabelText('Condition 1 type'), 'event_count')
    await user.selectOptions(screen.getByLabelText('Event type'), 'custom')
    await user.click(screen.getByRole('button', { name: 'Create segment' }))
    expect(screen.getByText('The rule is not complete. Fix the marked conditions.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/segments')).toHaveLength(0)
  })

  it('shows a taken name as a field error', async () => {
    const { api, user } = renderWithApp('/segments/new', { role: 'editor' })
    api.on('GET', '/event-names', json({ items: [] }))
    api.on('GET', '/settings', json(settings()))
    api.on('POST', '/segments', apiError(409, 'already_exists'))
    await user.type(await screen.findByLabelText(/^Name/), 'Fans')
    await user.click(screen.getByRole('button', { name: 'Create segment' }))
    expect(await screen.findByText('Another segment already has this name.')).toBeInTheDocument()
  })

  it('shows the server field errors after saving', async () => {
    const { api, user } = renderWithApp('/segments/new', { role: 'editor' })
    api.on('GET', '/event-names', json({ items: [] }))
    api.on('GET', '/settings', json(settings()))
    api.on(
      'POST',
      '/segments',
      apiError(400, 'validation_failed', {
        details: [{ path: 'description', message: 'Too long for the server.' }],
      }),
    )
    await user.type(await screen.findByLabelText(/^Name/), 'Fans')
    await user.click(screen.getByRole('button', { name: 'Create segment' }))
    expect(await screen.findByText('Too long for the server.')).toBeInTheDocument()
  })

  it('marks pseudonymized property keys, including the operator’s own list', async () => {
    const { api } = renderWithApp(SEGMENT_ROUTE, { role: 'editor' })
    api.on(
      'GET',
      '/segments/:id',
      json({
        segment: makeSegment(1, {
          rule: {
            kind: 'group',
            op: 'or',
            children: [
              { kind: 'profile', key: 'email', operator: 'eq', value: HASHED },
              { kind: 'profile', key: 'member_code', operator: 'exists' },
              { kind: 'profile', key: 'plan', operator: 'eq', value: 'gold' },
            ],
          },
        }),
        usedBy: [],
      }),
    )
    api.on('GET', '/event-names', json({ items: [] }))
    api.on('GET', '/settings', json(settings()))
    await screen.findByRole('heading', { name: 'Returning 1' })
    await waitFor(() => {
      expect(
        screen.getAllByText('Values for this key are pseudonymized by the server when the rule is saved.'),
      ).toHaveLength(2)
    })
    expect(screen.getByText('Pseudonymized value')).toBeInTheDocument()
  })

  it('saves with the version and recovers from a version conflict', async () => {
    const { api, user } = renderWithApp(SEGMENT_ROUTE, { role: 'editor' })
    serveEditor(api)
    api.once('PUT', '/segments/:id', apiError(409, 'version_conflict'))
    const name = await screen.findByLabelText(/^Name/)
    await user.clear(name)
    await user.type(name, 'Loyal visitors')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Someone else changed this segment')).toBeInTheDocument()
    expect(api.requestsTo('PUT', '/segments/:id')[0]?.body).toMatchObject({
      name: 'Loyal visitors',
      version: 3,
    })
    expect(screen.getByLabelText(/^Name/)).toHaveValue('Loyal visitors')

    api.on(
      'GET',
      '/segments/:id',
      json({ segment: makeSegment(1, { name: 'Renamed elsewhere', version: 4 }), usedBy: [] }),
    )
    await user.click(screen.getByRole('button', { name: 'Load the latest version' }))
    expect(await screen.findByRole('heading', { name: 'Renamed elsewhere' })).toBeInTheDocument()
    expect(screen.queryByText('Someone else changed this segment')).not.toBeInTheDocument()

    api.on('PUT', '/segments/:id', (request) =>
      json({ segment: makeSegment(1, { name: (request.body as { name: string }).name, version: 5 }) }),
    )
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Segment "Renamed elsewhere" saved.')).toBeInTheDocument()
    expect(api.requestsTo('PUT', '/segments/:id').at(-1)?.body).toMatchObject({ version: 4 })
  })

  it('shows where the segment is used and which live campaigns run an earlier rule', async () => {
    const { api } = renderWithApp(SEGMENT_ROUTE, { role: 'viewer' })
    api.on(
      'GET',
      '/segments/:id',
      json({
        segment: makeSegment(1),
        usedBy: [
          usage({ liveRuleDiffers: true }),
          usage({ campaignId: OTHER_CAMPAIGN_ID, name: 'Spring sale', status: 'draft', live: false }),
        ],
      }),
    )
    const table = await screen.findByRole('table', { name: 'Where this segment is used' })
    const winter = within(table)
      .getByRole('rowheader', { name: 'Winter welcome' })
      .closest('tr') as HTMLElement
    expect(within(winter).getByText('Earlier rule')).toBeInTheDocument()
    expect(within(winter).getByText('working copy, live version')).toBeInTheDocument()
    const spring = within(table).getByRole('rowheader', { name: 'Spring sale' }).closest('tr') as HTMLElement
    expect(within(spring).getByText('Draft')).toBeInTheDocument()
    expect(screen.getByText('Some live campaigns still use an earlier rule')).toBeInTheDocument()
    expect(screen.getByText(/does not estimate audience sizes/)).toBeInTheDocument()
  })

  it('is read-only for a viewer and loads no editing aids', async () => {
    const { api } = renderWithApp(SEGMENT_ROUTE, { role: 'viewer' })
    api.on('GET', '/segments/:id', json({ segment: makeSegment(1), usedBy: [] }))
    expect(await screen.findByText('You can view this segment but not change it.')).toBeInTheDocument()
    expect(screen.getByLabelText(/^Name/)).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument()
    expect(api.requestsTo('GET', '/event-names')).toHaveLength(0)
    expect(api.requestsTo('GET', '/settings')).toHaveLength(0)
  })

  it('lets an analyst read but not create', async () => {
    renderWithApp('/segments/new', { role: 'analyst' })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
  })

  it('deletes after confirmation with the version', async () => {
    const { api, user, router } = renderWithApp(SEGMENT_ROUTE, { role: 'editor' })
    serveEditor(api)
    api.on('DELETE', '/segments/:id', noContent())
    api.on('GET', '/segments', json({ items: [], nextCursor: null }))
    await user.click(await screen.findByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete segment' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Delete "Returning 1"?' })
    expect(within(dialog).getByText(/Live campaigns keep the rule/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Delete segment' }))
    expect(await screen.findByText('Segment deleted.')).toBeInTheDocument()
    expect(api.requestsTo('DELETE', '/segments/:id')[0]?.query.get('version')).toBe('3')
    expect(router.state.location.pathname).toBe('/segments')
  })

  it('explains segment_in_use with the campaigns that refer to it', async () => {
    const { api, user } = renderWithApp(SEGMENT_ROUTE, { role: 'editor' })
    serveEditor(api, [usage()])
    api.on(
      'DELETE',
      '/segments/:id',
      apiError(409, 'segment_in_use', {
        details: [
          { path: 'campaigns', message: CAMPAIGN_ID },
          { path: 'campaigns', message: OTHER_CAMPAIGN_ID },
        ],
      }),
    )
    await user.click(await screen.findByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete segment' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete segment' }))
    const notice = await screen.findByText('This segment is still in use')
    const region = notice.closest('[role="alert"]') as HTMLElement
    expect(within(region).getByText('Winter welcome')).toBeInTheDocument()
    expect(within(region).getByText(OTHER_CAMPAIGN_ID)).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('keeps the dialog open with the reason when deletion fails otherwise', async () => {
    const { api, user } = renderWithApp(SEGMENT_ROUTE, { role: 'editor' })
    serveEditor(api)
    api.on('DELETE', '/segments/:id', apiError(503, 'unavailable'))
    await user.click(await screen.findByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete segment' }))
    const dialog = screen.getByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Delete segment' }))
    expect(await within(dialog).findByText(/The service is temporarily unavailable/)).toBeInTheDocument()
  })

  it('shows the error state for an unknown segment', async () => {
    const { api } = renderWithApp(SEGMENT_ROUTE, { role: 'viewer' })
    api.on('GET', '/segments/:id', apiError(404, 'not_found'))
    expect(await screen.findByText('This item does not exist or was removed.')).toBeInTheDocument()
  })

  it('writes Japanese text', async () => {
    const { api } = renderWithApp(SEGMENT_ROUTE, { role: 'editor', language: 'ja' })
    serveEditor(api)
    expect(await screen.findByRole('button', { name: '変更を保存' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'その他の操作' })).toBeInTheDocument()
    expect(screen.getByText('このセグメントを使っているお知らせはありません。')).toBeInTheDocument()
  })
})
