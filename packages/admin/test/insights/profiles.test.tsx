import { permissionsOf, type ProfileEraseResponse, type ProfileExportPage } from '@ayumi-cx/core'
import { act, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  TaskProtocolError,
  collectExport,
  runErasure,
  ERASURE_START,
} from '../../src/features/insights/profile-tasks.js'
import {
  apiError,
  expectAllControlsLabelled,
  json,
  renderWithApp,
  type FakeApi,
  type FakeResponse,
  type RenderAppResult,
} from '../support/index.js'
import { HANDLE, VISITOR_ID, makeLookup, storedEvent } from './fixtures.js'

const DEVICE = { visitorId: VISITOR_ID, linkedAt: '2026-11-02T00:00:00.000Z', merged: true }
const OTHER_DEVICE = {
  visitorId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
  linkedAt: '2026-11-05T00:00:00.000Z',
  merged: false,
}

function serveLookup(api: FakeApi) {
  api.on('POST', '/profiles/lookup', json(makeLookup()))
  api.on('POST', '/profiles/events', (request) =>
    (request.body as { cursor?: string }).cursor === 'history-2'
      ? json({ items: [storedEvent(9, { type: 'session_start', page: undefined })], nextCursor: null })
      : json({ items: [storedEvent(1)], nextCursor: 'history-2' }),
  )
}

async function lookUp(result: RenderAppResult, id = VISITOR_ID) {
  await result.user.type(await screen.findByRole('textbox', { name: /^Visitor id/ }), id)
  await result.user.click(screen.getByRole('button', { name: 'Look up' }))
  return screen.findByRole('region', { name: 'Profile' })
}

async function openTab(user: RenderAppResult['user'], name: string) {
  await user.click(screen.getByRole('tab', { name }))
}

async function chooseErase(user: RenderAppResult['user']) {
  await user.click(screen.getByRole('button', { name: 'More actions' }))
  await user.click(screen.getByRole('menuitem', { name: 'Erase profile' }))
}

async function confirmExport(user: RenderAppResult['user']) {
  const dialog = screen.getByRole('alertdialog', { name: 'Export this profile to a file?' })
  await user.type(within(dialog).getByLabelText('Type export to confirm'), 'export')
  await user.click(within(dialog).getByRole('button', { name: 'Export as a file' }))
}

function captureDownloads() {
  const blobs: Blob[] = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:export'
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  return { blobs, click }
}

describe('profile tasks', () => {
  it('assembles an export from pages and merges devices', async () => {
    const emailSubscription = {
      address: 'reader@example.org',
      status: 'unsubscribed' as const,
      observedAt: '2026-12-03T00:00:00.000Z',
    }
    const pages: ProfileExportPage[] = [
      {
        emailSubscription,
        profile: makeLookup().profile,
        devices: [DEVICE],
        events: [storedEvent(1)],
        nextCursor: 'p2',
      },
      { devices: [DEVICE, OTHER_DEVICE], events: [storedEvent(2), storedEvent(3)], nextCursor: 'p3' },
      { events: [], nextCursor: null },
    ]
    const cursors: (string | null)[] = []
    const progress: number[] = []
    const document = await collectExport(
      (cursor) => {
        cursors.push(cursor)
        return Promise.resolve(pages[cursors.length - 1] as ProfileExportPage)
      },
      { now: () => new Date('2026-12-04T00:00:00.000Z'), onProgress: (entry) => progress.push(entry.events) },
    )
    expect(cursors).toEqual([null, 'p2', 'p3'])
    expect(progress).toEqual([1, 3, 3])
    expect(document.emailSubscription).toEqual(emailSubscription)
    expect(document.format).toBe('ayumi-profile-export')
    expect(document.exportedAt).toBe('2026-12-04T00:00:00.000Z')
    expect(document.profile?.id).toBe(`v:${VISITOR_ID}`)
    expect(document.devices).toEqual([DEVICE, OTHER_DEVICE])
    expect(document.events.map((event) => event.id)).toEqual([
      storedEvent(1).id,
      storedEvent(2).id,
      storedEvent(3).id,
    ])
  })

  it('stops an export whose cursor repeats', async () => {
    await expect(
      collectExport(() => Promise.resolve({ events: [], nextCursor: 'same' }), { now: () => new Date() }),
    ).rejects.toBeInstanceOf(TaskProtocolError)
  })

  it('runs an erasure to the end and resumes from a saved position', async () => {
    const answers: ProfileEraseResponse[] = [
      { done: false, cursor: 'e2', erased: 4 },
      { done: true, cursor: null, erased: 1 },
    ]
    const cursors: (string | null)[] = []
    const seen: number[] = []
    const result = await runErasure(
      (cursor) => {
        cursors.push(cursor)
        return Promise.resolve(answers[cursors.length - 1] as ProfileEraseResponse)
      },
      { cursor: 'e1', erased: 10, pages: 2, done: false },
      { onProgress: (progress) => seen.push(progress.erased) },
    )
    expect(cursors).toEqual(['e1', 'e2'])
    expect(seen).toEqual([14, 15])
    expect(result).toEqual({ cursor: null, erased: 15, pages: 4, done: true })
  })

  it('refuses an erasure answer that is unfinished without a cursor or makes no progress', async () => {
    await expect(
      runErasure(() => Promise.resolve({ done: false, cursor: null, erased: 0 }), ERASURE_START, {
        onProgress: () => undefined,
      }),
    ).rejects.toBeInstanceOf(TaskProtocolError)
    await expect(
      runErasure(() => Promise.resolve({ done: false, cursor: 'stuck', erased: 0 }), ERASURE_START, {
        onProgress: () => undefined,
      }),
    ).rejects.toBeInstanceOf(TaskProtocolError)
  })
})

describe('Profiles', () => {
  it('looks a visitor up without putting the id into the URL or the router state', async () => {
    const result = renderWithApp('/profiles', { role: 'analyst' })
    serveLookup(result.api)
    const region = await lookUp(result, `  ${VISITOR_ID} `)
    const [request] = result.api.requestsTo('POST', '/profiles/lookup')
    expect(request?.body).toEqual({ subject: { visitorId: VISITOR_ID } })
    expect(request?.path).toBe('/profiles/lookup')
    expect([...(request?.query.keys() ?? [])]).toEqual([])
    const location = result.router.state.location
    expect(location.pathname).toBe('/profiles')
    expect(location.search).toBe('')
    expect(location.hash).toBe('')
    expect(location.state).toBeNull()
    expect(JSON.stringify(result.router.state)).not.toContain(VISITOR_ID)
    for (const sent of result.api.requests) expect(sent.path).not.toContain(VISITOR_ID)

    await openTab(result.user, 'Properties')
    const properties = within(region).getByRole('table', { name: 'Properties' })
    const email = within(properties).getByRole('rowheader', { name: 'email' }).closest('tr') as HTMLElement
    expect(within(email).getByText('Pseudonymized value')).toBeInTheDocument()
    expect(properties.textContent).not.toContain('k1.')
    const plan = within(properties).getByRole('rowheader', { name: 'plan' }).closest('tr') as HTMLElement
    expect(within(plan).getByText('Server')).toBeInTheDocument()
    expect(within(plan).getByText('trial')).toBeInTheDocument()
    await openTab(result.user, 'Overview')

    const counters = within(region).getByRole('table', { name: 'Event counters' })
    expect(within(counters).getByRole('rowheader', { name: 'custom:purchase' })).toBeInTheDocument()
    const segments = within(region).getByRole('table', { name: 'Segment memberships' })
    expect(within(segments).getByText('Does not match')).toBeInTheDocument()
    await openTab(result.user, 'Campaign states')
    const campaigns = within(region).getByRole('table', { name: 'Campaign states' })
    expect(within(campaigns).getByRole('rowheader', { name: /Winter welcome/ })).toBeInTheDocument()

    expect(result.api.requestsTo('POST', '/profiles/events')).toHaveLength(0)
    await openTab(result.user, 'Events')
    expect(await within(region).findByRole('table', { name: 'History' })).toBeInTheDocument()
    expect(result.api.requestsTo('POST', '/profiles/events')[0]?.body).toEqual({ handle: HANDLE, limit: 50 })
    expect(within(region).queryByRole('heading', { name: 'Data-subject requests' })).not.toBeInTheDocument()
    expectAllControlsLabelled(result.container)
  })

  it('looks up the visitor of an event opened from the live feed and leaves no id in the history', async () => {
    const result = renderWithApp('/events', { role: 'analyst' })
    result.api.on('POST', '/feed/watch', json({ until: '2026-12-04T10:10:00.000Z' }))
    result.api.on('GET', '/feed', json({ items: [storedEvent(1)], nextCursor: null }))
    serveLookup(result.api)
    await result.user.click(await screen.findByRole('button', { name: 'Show details of page_view' }))
    await result.user.click(screen.getByRole('link', { name: 'Open profile' }))
    const region = await screen.findByRole('region', { name: 'Profile' })
    expect(within(region).getByText(`v:${VISITOR_ID}`)).toBeInTheDocument()
    expect(result.api.requestsTo('POST', '/profiles/lookup').map((request) => request.body)).toEqual([
      { subject: { visitorId: VISITOR_ID } },
    ])
    expect(screen.getByRole('textbox', { name: /^Visitor id/ })).toHaveValue(VISITOR_ID)
    const location = result.router.state.location
    expect(location.pathname).toBe('/profiles')
    expect(location.search).toBe('')
    expect(location.state).toBeNull()
  })

  it('ignores router state that is not a valid subject', async () => {
    const result = renderWithApp('/events', { role: 'analyst' })
    result.api.on('POST', '/feed/watch', json({ until: '2026-12-04T10:10:00.000Z' }))
    result.api.on('GET', '/feed', json({ items: [], nextCursor: null }))
    await screen.findByText('Use the site or app now; events appear here within a few seconds.')
    await act(() => result.router.navigate('/profiles', { state: { visitorId: 'not a visitor id' } }))
    expect(await screen.findByRole('heading', { name: 'Look up a profile' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /^Visitor id/ })).toHaveValue('')
    expect(result.api.requestsTo('POST', '/profiles/lookup')).toHaveLength(0)
  })

  it('keeps the lookup field small after a lookup and gives a two-column detail', async () => {
    const result = renderWithApp('/profiles', { role: 'admin' })
    serveLookup(result.api)
    expect(await screen.findByRole('heading', { name: 'Look up a profile' })).toBeInTheDocument()
    const region = await lookUp(result)
    expect(screen.queryByRole('heading', { name: 'Look up a profile' })).not.toBeInTheDocument()
    expect(screen.getByRole('form', { name: 'Look up a profile' })).toBeInTheDocument()
    expect(within(region).getByRole('heading', { name: 'Summary' })).toBeInTheDocument()
    expect(within(region).getByText(`v:${VISITOR_ID}`)).toHaveClass('font-mono')
    expect(
      within(region)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Overview', 'Properties', 'Events', 'Campaign states'])
  })

  it('copies the profile id', async () => {
    const result = renderWithApp('/profiles', { role: 'analyst' })
    serveLookup(result.api)
    const region = await lookUp(result)
    await result.user.click(within(region).getByRole('button', { name: 'Copy the profile id' }))
    expect(await window.navigator.clipboard.readText()).toBe(`v:${VISITOR_ID}`)
    expect(await screen.findByText('Copied to the clipboard.')).toBeInTheDocument()
  })

  it('offers the export as a plain button and the erasure only inside the menu', async () => {
    const result = renderWithApp('/profiles', { role: 'admin' })
    serveLookup(result.api)
    const region = await lookUp(result)
    expect(within(region).getByRole('button', { name: 'Export as a file' })).toBeInTheDocument()
    expect(within(region).queryByRole('button', { name: 'Erase profile' })).not.toBeInTheDocument()
    await result.user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getByRole('menuitem', { name: 'Erase profile' })).toHaveClass('text-danger')
  })

  it('looks a user up by user id', async () => {
    const result = renderWithApp('/profiles', { role: 'analyst' })
    serveLookup(result.api)
    await result.user.click(await screen.findByRole('radio', { name: 'User id' }))
    await result.user.type(screen.getByRole('textbox', { name: /^User id/ }), ' user-123 ')
    await result.user.click(screen.getByRole('button', { name: 'Look up' }))
    await screen.findByRole('region', { name: 'Profile' })
    expect(result.api.requestsTo('POST', '/profiles/lookup')[0]?.body).toEqual({
      subject: { userId: 'user-123' },
    })
    expect(JSON.stringify(result.router.state)).not.toContain('user-123')
  })

  it('refuses a malformed visitor id without sending it', async () => {
    const result = renderWithApp('/profiles', { role: 'analyst' })
    await result.user.type(await screen.findByRole('textbox', { name: /^Visitor id/ }), 'Not An Id')
    await result.user.click(screen.getByRole('button', { name: 'Look up' }))
    expect(screen.getByText(/Enter a visitor id/)).toBeInTheDocument()
    expect(result.api.requestsTo('POST', '/profiles/lookup')).toHaveLength(0)
  })

  it('says when no profile exists and when the lookup fails', async () => {
    const result = renderWithApp('/profiles', { role: 'analyst' })
    result.api.once('POST', '/profiles/lookup', apiError(404, 'not_found'))
    result.api.once('POST', '/profiles/lookup', apiError(503, 'unavailable'))
    await result.user.type(await screen.findByRole('textbox', { name: /^Visitor id/ }), VISITOR_ID)
    await result.user.click(screen.getByRole('button', { name: 'Look up' }))
    expect(await screen.findByText('No profile found')).toBeInTheDocument()
    await result.user.click(screen.getByRole('button', { name: 'Look up' }))
    expect(await screen.findByText('The lookup did not complete.')).toBeInTheDocument()
  })

  it('pages through the history and explains an expired lookup', async () => {
    const result = renderWithApp('/profiles', { role: 'analyst' })
    serveLookup(result.api)
    const region = await lookUp(result)
    await openTab(result.user, 'Events')
    await within(region).findByRole('table', { name: 'History' })
    await openTab(result.user, 'Overview')
    await openTab(result.user, 'Events')
    expect(within(region).getByRole('table', { name: 'History' })).toBeInTheDocument()
    expect(result.api.requestsTo('POST', '/profiles/events')).toHaveLength(1)
    await result.user.click(within(region).getByRole('button', { name: 'Next page' }))
    expect(await within(region).findByText('session_start')).toBeInTheDocument()
    expect(result.api.requestsTo('POST', '/profiles/events').at(-1)?.body).toEqual({
      handle: HANDLE,
      limit: 50,
      cursor: 'history-2',
    })
    result.api.on('POST', '/profiles/events', apiError(400, 'validation_failed'))
    await result.user.click(within(region).getByRole('button', { name: 'Previous page' }))
    expect(await within(region).findByText(/This lookup has expired/)).toBeInTheDocument()
  })

  it('shows identified profiles with their devices', async () => {
    const result = renderWithApp('/profiles', { role: 'analyst' })
    const lookup = makeLookup({ linked: true, devices: [DEVICE], moreDevices: true })
    lookup.profile = { ...lookup.profile, id: `u:k1.${'B'.repeat(43)}`, kind: 'identified' }
    result.api.on('POST', '/profiles/lookup', json(lookup))
    result.api.on('POST', '/profiles/events', json({ items: [], nextCursor: null }))
    const region = await lookUp(result)
    expect(
      within(region).getByText('The visitor id you entered is linked to this identified profile.'),
    ).toBeInTheDocument()
    const devices = within(region).getByRole('table', { name: 'Linked devices' })
    expect(within(devices).getByRole('rowheader', { name: VISITOR_ID })).toBeInTheDocument()
    expect(within(region).getByText(/More devices are linked/)).toBeInTheDocument()
    await openTab(result.user, 'Events')
    expect(await within(region).findByText('No stored events.')).toBeInTheDocument()
  })

  it('exports every page as one download', async () => {
    const { blobs, click } = captureDownloads()
    const result = renderWithApp('/profiles', { role: 'admin' })
    serveLookup(result.api)
    result.api.on('POST', '/profiles/export', (request) => {
      const cursor = (request.body as { cursor?: string }).cursor
      if (cursor === undefined)
        return json({
          profile: makeLookup().profile,
          devices: [],
          events: [storedEvent(1)],
          nextCursor: 'x2',
        })
      return json({ events: [storedEvent(2)], nextCursor: null })
    })
    const region = await lookUp(result)
    await result.user.click(within(region).getByRole('button', { name: 'Export as a file' }))
    await confirmExport(result.user)
    expect(await within(region).findByText('Export downloaded with 2 events.')).toBeInTheDocument()
    expect(click).toHaveBeenCalledTimes(1)
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('ayumi-profile-export.json')
    const exported = JSON.parse(await (blobs[0] as Blob).text()) as {
      events: { id: string }[]
      profile: { id: string }
    }
    expect(exported.profile.id).toBe(`v:${VISITOR_ID}`)
    expect(exported.events.map((event) => event.id)).toEqual([storedEvent(1).id, storedEvent(2).id])
    expect(result.api.requestsTo('POST', '/profiles/export').map((request) => request.body)).toEqual([
      { handle: HANDLE },
      { handle: HANDLE, cursor: 'x2' },
    ])
  })

  it('asks for a typed confirmation that names the consequences before exporting', async () => {
    const { click } = captureDownloads()
    const result = renderWithApp('/profiles', { role: 'admin' })
    serveLookup(result.api)
    const region = await lookUp(result)
    await result.user.click(within(region).getByRole('button', { name: 'Export as a file' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Export this profile to a file?' })
    expect(within(dialog).getByText(/is saved to this device/)).toBeInTheDocument()
    expect(within(dialog).getByText(/pseudonymized and plain property values/)).toBeInTheDocument()
    expect(within(dialog).getByText(/Deleting the file is up to you/)).toBeInTheDocument()
    const confirm = within(dialog).getByRole('button', { name: 'Export as a file' })
    expect(confirm).toBeDisabled()
    await result.user.type(within(dialog).getByLabelText('Type export to confirm'), 'expor')
    expect(confirm).toBeDisabled()
    await result.user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(result.api.requestsTo('POST', '/profiles/export')).toHaveLength(0)
    expect(click).not.toHaveBeenCalled()
  })

  it('reports a failed export without downloading a partial file', async () => {
    const { click } = captureDownloads()
    const result = renderWithApp('/profiles', { role: 'admin' })
    serveLookup(result.api)
    result.api.once('POST', '/profiles/export', json({ events: [storedEvent(1)], nextCursor: 'x2' }))
    result.api.on('POST', '/profiles/export', apiError(503, 'unavailable'))
    const region = await lookUp(result)
    await result.user.click(within(region).getByRole('button', { name: 'Export as a file' }))
    await confirmExport(result.user)
    expect(await within(region).findByText('The export did not complete.')).toBeInTheDocument()
    expect(click).not.toHaveBeenCalled()
  })

  it('erases after a typed confirmation and resumes after a failed page', async () => {
    const result = renderWithApp('/profiles', { role: 'admin' })
    serveLookup(result.api)
    result.api.once('POST', '/profiles/erase', json({ done: false, cursor: 'erase-2', erased: 10 }))
    result.api.once('POST', '/profiles/erase', apiError(503, 'unavailable'))
    await lookUp(result)
    await chooseErase(result.user)
    const dialog = screen.getByRole('alertdialog', { name: 'Erase this profile?' })
    expect(within(dialog).getByText(/cannot be undone/)).toBeInTheDocument()
    expect(within(dialog).getByText(/Aggregated counts are not changed/)).toBeInTheDocument()
    expect(within(dialog).getByText(/point-in-time recovery/)).toBeInTheDocument()
    const confirm = within(dialog).getByRole('button', { name: 'Erase profile' })
    expect(confirm).toBeDisabled()
    await result.user.type(within(dialog).getByLabelText('Type erase to confirm'), 'eras')
    expect(confirm).toBeDisabled()
    await result.user.type(within(dialog).getByLabelText('Type erase to confirm'), 'e')
    await result.user.click(confirm)

    expect(await screen.findByText('The erasure stopped before it finished.')).toBeInTheDocument()
    expect(screen.getByText(/Completed so far: 1 pages, 10 records deleted/)).toBeInTheDocument()
    await result.user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getByRole('menuitem', { name: 'Erase profile' })).toBeDisabled()
    await result.user.keyboard('{Escape}')

    result.api.once('POST', '/profiles/erase', json({ done: false, cursor: 'erase-3', erased: 3 }))
    result.api.once('POST', '/profiles/erase', json({ done: true, cursor: null, erased: 2 }))
    await result.user.click(screen.getByRole('button', { name: 'Resume erasure' }))
    expect(await screen.findByText('Profile erased')).toBeInTheDocument()
    expect(
      screen.getByText('15 records were deleted. A new lookup of the same id finds nothing.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Profile' })).not.toBeInTheDocument()
    expect(result.api.requestsTo('POST', '/profiles/erase').map((request) => request.body)).toEqual([
      { handle: HANDLE },
      { handle: HANDLE, cursor: 'erase-2' },
      { handle: HANDLE, cursor: 'erase-2' },
      { handle: HANDLE, cursor: 'erase-3' },
    ])
  })

  it('asks for a new lookup when the handle expired during an erasure', async () => {
    const result = renderWithApp('/profiles', { role: 'owner' })
    serveLookup(result.api)
    result.api.on('POST', '/profiles/erase', apiError(400, 'validation_failed'))
    const region = await lookUp(result)
    await chooseErase(result.user)
    const dialog = screen.getByRole('alertdialog')
    await result.user.type(within(dialog).getByLabelText('Type erase to confirm'), 'erase')
    await result.user.click(within(dialog).getByRole('button', { name: 'Erase profile' }))
    expect(await screen.findByText('The erasure stopped before it finished.')).toBeInTheDocument()
    expect(screen.getByText(/This lookup has expired/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Resume erasure' })).not.toBeInTheDocument()
    await result.user.click(within(region).getByRole('button', { name: 'Look up again' }))
    expect(result.api.requestsTo('POST', '/profiles/lookup')).toHaveLength(2)
  })

  it('names the export retention in the erasure dialog while export is set up', async () => {
    const result = renderWithApp('/profiles', { role: 'admin' })
    serveLookup(result.api)
    result.api.on(
      'GET',
      '/export/status',
      json({ configured: true, retentionDays: 14, missed: [], missedErasures: [] }),
    )
    await lookUp(result)
    expect(result.api.requestsTo('GET', '/export/status')).toHaveLength(0)
    await chooseErase(result.user)
    const dialog = screen.getByRole('alertdialog', { name: 'Erase this profile?' })
    expect(await within(dialog).findByText(/stay in the export store for 14 days/)).toBeInTheDocument()
    expect(within(dialog).getByText(/up to about one more day/)).toBeInTheDocument()
    expect(
      within(dialog).getByText(/The next export writes a file that records this erasure/),
    ).toBeInTheDocument()
  })

  it('says nothing about export in the erasure dialog while export is not set up', async () => {
    const result = renderWithApp('/profiles', { role: 'admin' })
    serveLookup(result.api)
    await lookUp(result)
    await chooseErase(result.user)
    const dialog = screen.getByRole('alertdialog', { name: 'Erase this profile?' })
    await vi.waitFor(() => {
      expect(result.api.requestsTo('GET', '/export/status')).toHaveLength(1)
    })
    expect(within(dialog).getByText(/point-in-time recovery/)).toBeInTheDocument()
    await vi.waitFor(() => {
      expect(within(dialog).queryByText(/export store/)).not.toBeInTheDocument()
    })
  })

  it('says that exported rows may stay when the export status cannot be read', async () => {
    const result = renderWithApp('/profiles', { role: 'admin' })
    serveLookup(result.api)
    result.api.on('GET', '/export/status', apiError(500, 'internal_error'))
    await lookUp(result)
    await chooseErase(result.user)
    const dialog = screen.getByRole('alertdialog', { name: 'Erase this profile?' })
    await vi.waitFor(() => {
      expect(result.api.requestsTo('GET', '/export/status')).toHaveLength(1)
    })
    expect(
      within(dialog).getByText(/Whether export for analytics is set up could not be checked/),
    ).toBeInTheDocument()
  })

  it('says nothing about export in the erasure dialog while the export status is still loading', async () => {
    const result = renderWithApp('/profiles', { role: 'admin' })
    serveLookup(result.api)
    let answer: (response: FakeResponse) => void = () => undefined
    result.api.on(
      'GET',
      '/export/status',
      () =>
        new Promise<FakeResponse>((resolve) => {
          answer = resolve
        }),
    )
    await lookUp(result)
    await chooseErase(result.user)
    const dialog = screen.getByRole('alertdialog', { name: 'Erase this profile?' })
    await vi.waitFor(() => {
      expect(result.api.requestsTo('GET', '/export/status')).toHaveLength(1)
    })
    expect(within(dialog).getByText(/point-in-time recovery/)).toBeInTheDocument()
    expect(within(dialog).queryByText(/could not be checked/)).not.toBeInTheDocument()
    expect(within(dialog).queryByText(/export store/)).not.toBeInTheDocument()

    answer(json({ configured: true, retentionDays: 14, missed: [], missedErasures: [] }))
    expect(await within(dialog).findByText(/stay in the export store for 14 days/)).toBeInTheDocument()
    expect(within(dialog).queryByText(/could not be checked/)).not.toBeInTheDocument()
  })

  it('says that exported rows may stay when the operator may not read the export status', async () => {
    const permissions = permissionsOf('admin').filter((permission) => permission !== 'settings:read')
    const result = renderWithApp('/profiles', { permissions })
    serveLookup(result.api)
    await lookUp(result)
    await chooseErase(result.user)
    const dialog = screen.getByRole('alertdialog', { name: 'Erase this profile?' })
    expect(
      within(dialog).getByText(/Whether export for analytics is set up could not be checked/),
    ).toBeInTheDocument()
    expect(result.api.requestsTo('GET', '/export/status')).toHaveLength(0)
  })

  it('cancels the erasure dialog without calling the API', async () => {
    const result = renderWithApp('/profiles', { role: 'admin' })
    serveLookup(result.api)
    await lookUp(result)
    await chooseErase(result.user)
    await result.user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(result.api.requestsTo('POST', '/profiles/erase')).toHaveLength(0)
  })

  it.each(['viewer', 'editor', 'publisher'] as const)('is not available to the %s role', async (role) => {
    renderWithApp('/profiles', { role })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Profiles' })).not.toBeInTheDocument()
  })

  it('writes Japanese text', async () => {
    const result = renderWithApp('/profiles', { role: 'admin', language: 'ja' })
    serveLookup(result.api)
    await result.user.type(await screen.findByRole('textbox', { name: /^訪問者 ID/ }), VISITOR_ID)
    await result.user.click(screen.getByRole('button', { name: '調べる' }))
    await screen.findByRole('region', { name: 'プロフィール' })
    await result.user.click(screen.getByRole('button', { name: 'その他の操作' }))
    await result.user.click(screen.getByRole('menuitem', { name: 'プロフィールを消去' }))
    expect(screen.getByLabelText('確認のため 消去 と入力してください')).toBeInTheDocument()
  })
})
