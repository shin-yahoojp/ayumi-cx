import { installationSnippet } from '@ayumi-cx/core'
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ExportSection, exportDelayHours } from '../../src/features/operations/export-status.js'
import { checkWebClientIntegrity, sha384Integrity } from '../../src/features/operations/integrity.js'
import { snippetFor } from '../../src/features/operations/settings.js'
import { apiError, json, noContent, renderWithApp } from '../support/index.js'
import { settings } from './fixtures.js'

const CLIENT_FILE = 'export const ayumi = "release 1.0.0";\n'

async function integrityOf(text: string): Promise<string> {
  return sha384Integrity(new TextEncoder().encode(text).buffer)
}

function serveClientFile(body: string, status = 200) {
  return vi
    .spyOn(window, 'fetch')
    .mockImplementation(() =>
      Promise.resolve(new Response(body, { status, headers: { 'Content-Type': 'text/javascript' } })),
    )
}

function registerSettings(
  api: ReturnType<typeof renderWithApp>['api'],
  response = settings(),
  installation: unknown = { platforms: {}, firstCampaignPublished: false },
) {
  api.on('GET', '/settings', json(response))
  api.on('GET', '/installation', json(installation))
  api.on('GET', '/event-names', json({ items: [] }))
}

describe('Settings', () => {
  it('shows the effective configuration read-only', async () => {
    const fetchSpy = serveClientFile(CLIENT_FILE)
    const integrity = await integrityOf(CLIENT_FILE)
    const { api } = renderWithApp('/settings', { role: 'admin' })
    registerSettings(api, settings({ webClient: { ...settings().webClient, integrity } }))
    expect(await screen.findByRole('heading', { name: 'Configuration' })).toBeInTheDocument()
    expect(screen.getByText('prod (production)')).toBeInTheDocument()
    expect(screen.getByText('aws · ap-northeast-1')).toBeInTheDocument()
    expect(screen.getByText('Events 90 days, profiles 395 days')).toBeInTheDocument()
    expect(screen.getByText('https://shop.example.com')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Public URL' })).not.toBeInTheDocument()
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('shows the installation snippets exactly as Core returns them', async () => {
    serveClientFile(CLIENT_FILE)
    const response = settings()
    const { api } = renderWithApp('/settings')
    registerSettings(api, response)
    await screen.findByRole('heading', { name: 'Installation' })
    const web = installationSnippet('web', {
      endpoint: 'http://localhost:3000',
      clientKeys: response.clientKeys,
      webClient: { url: response.webClient.url, integrity: response.webClient.integrity },
    })
    const ios = installationSnippet('ios', {
      endpoint: 'http://localhost:3000',
      clientKeys: response.clientKeys,
    })
    const webSection = screen.getByRole('region', { name: 'Web' })
    expect(within(webSection).getByLabelText(`Installation code (${web.fileName})`)).toHaveValue(web.code)
    const iosSection = screen.getByRole('region', { name: 'iOS' })
    expect(within(iosSection).getByLabelText(`Installation code (${ios.fileName})`)).toHaveValue(ios.code)
    expect(screen.queryByRole('region', { name: 'Android' })).not.toBeInTheDocument()
    const unset = screen.getByRole('table', { name: 'Platforms without a client key' })
    expect(within(unset).getByRole('rowheader', { name: 'Android' })).toBeInTheDocument()
    expect(within(unset).getAllByText('No client key is configured for this platform.')).toHaveLength(1)
    expect(snippetFor('web', response)).toEqual({ ok: true, ...web })
  })

  it('shows the Flutter snippet with the iOS and Android keys, without a key or status of its own', async () => {
    serveClientFile(CLIENT_FILE)
    const response = settings()
    const { api } = renderWithApp('/settings')
    registerSettings(api, response)
    const section = await screen.findByRole('region', { name: 'Flutter' })
    const flutter = installationSnippet('flutter', {
      endpoint: 'http://localhost:3000',
      clientKeys: { ios: response.clientKeys.ios ?? '' },
    })
    expect(within(section).getByLabelText(`Installation code (${flutter.fileName})`)).toHaveValue(
      flutter.code,
    )
    expect(flutter.code).toContain(`iosClientKey: '${response.clientKeys.ios ?? ''}'`)
    expect(within(section).getByText(/runs on iOS and Android/)).toBeInTheDocument()
    expect(within(section).queryByLabelText('Client key')).not.toBeInTheDocument()
    expect(within(section).queryByText('No request received yet')).not.toBeInTheDocument()
  })

  it('lists Flutter among the platforms without a key when iOS and Android have none', async () => {
    serveClientFile(CLIENT_FILE)
    const response = settings({ clientKeys: { web: settings().clientKeys.web ?? '' } })
    const { api } = renderWithApp('/settings')
    registerSettings(api, response)
    const table = await screen.findByRole('table', { name: 'Platforms without a client key' })
    expect(within(table).getAllByRole('row')).toHaveLength(4)
    expect(within(table).getByText('No client key is configured for iOS or Android.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Flutter' })).not.toBeInTheDocument()
    expect(snippetFor('flutter', response)).toBeNull()
  })

  it('puts the safety items first with their present state', async () => {
    serveClientFile(CLIENT_FILE)
    const { api } = renderWithApp('/settings', { role: 'admin' })
    registerSettings(api, settings({ approval: 'off' }))
    await screen.findByRole('heading', { name: 'Configuration' })
    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)
    expect(headings[0]).toBe('Safety')
    const safety = screen.getByRole('region', { name: 'Safety' })
    expect(within(safety).getByText('Second factor')).toBeInTheDocument()
    expect(within(safety).getByText('Campaign approval')).toBeInTheDocument()
    expect(within(safety).getByText('Off')).toBeInTheDocument()
    expect(within(safety).getByText('User identity verification')).toBeInTheDocument()
    const sections = screen.getByRole('navigation', { name: 'Settings sections' })
    expect(
      within(sections)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Safety', 'Configuration', 'Installation', 'Export for analytics', 'Event-name registry'])
  })

  it('shows single-approver mode, not a required approval, while the session says solo', async () => {
    serveClientFile(CLIENT_FILE)
    const { api } = renderWithApp('/settings', { role: 'admin', sessionOptions: { approvalMode: 'solo' } })
    registerSettings(api, settings({ approval: 'required' }))
    const safety = await screen.findByRole('region', { name: 'Safety' })
    const approval = within(safety).getByText('Campaign approval').nextElementSibling
    expect(approval).toHaveTextContent('Single approver: fewer than two active operators may approve')
    expect(approval).not.toHaveTextContent(/^Required$/)
    expect(approval?.querySelector('.fill-success')).toBeNull()
  })

  it('shows a required approval with the ok mark while two-person approval is active', async () => {
    serveClientFile(CLIENT_FILE)
    const { api } = renderWithApp('/settings', { role: 'admin' })
    registerSettings(api, settings({ approval: 'required' }))
    const safety = await screen.findByRole('region', { name: 'Safety' })
    const approval = within(safety).getByText('Campaign approval').nextElementSibling
    expect(approval).toHaveTextContent('Required')
    expect(approval).not.toHaveTextContent('Single approver')
    expect(approval?.querySelector('.fill-success')).not.toBeNull()
  })

  it('folds the items that are not set and opens them on request', async () => {
    serveClientFile(CLIENT_FILE)
    const { api, user } = renderWithApp('/settings', { role: 'admin' })
    registerSettings(api, settings({ piiKeys: [], urlPathRedact: [] }))
    const configuration = await screen.findByRole('region', { name: 'Configuration' })
    expect(within(configuration).queryByText('Pseudonymized keys')).not.toBeInTheDocument()
    expect(within(configuration).getByText('Reporting time zone')).toBeInTheDocument()
    await user.click(within(configuration).getByRole('button', { name: /^Show \d+ items not set$/ }))
    expect(within(configuration).getByText('Pseudonymized keys')).toBeInTheDocument()
  })

  it('shows the installation status per platform', async () => {
    serveClientFile(CLIENT_FILE)
    const { api } = renderWithApp('/settings')
    registerSettings(api, settings(), {
      platforms: {
        web: {
          lastAcceptedAt: '2026-12-01T09:00:00.000Z',
          clientVersion: '1.0.0',
          lastRejectedAt: '2026-12-01T08:00:00.000Z',
          lastRejectionReason: 'origin_not_allowed',
        },
      },
      firstCampaignPublished: false,
    })
    const web = await screen.findByRole('region', { name: 'Web' })
    expect(await within(web).findByText(/client 1\.0\.0/)).toBeInTheDocument()
    expect(within(web).getByText(/reason origin_not_allowed/)).toBeInTheDocument()
    expect(
      within(screen.getByRole('region', { name: 'iOS' })).getByText('No request received yet'),
    ).toBeInTheDocument()
  })

  it('explains the reason of the last rejection in Japanese and keeps an unknown code as it is', async () => {
    serveClientFile(CLIENT_FILE)
    const { api } = renderWithApp('/settings', { language: 'ja' })
    registerSettings(api, settings(), {
      platforms: {
        web: { lastRejectedAt: '2026-12-01T08:00:00.000Z', lastRejectionReason: 'origin_not_allowed' },
        ios: { lastRejectedAt: '2026-12-01T08:00:00.000Z', lastRejectionReason: 'some_new_reason' },
      },
      firstCampaignPublished: false,
    })
    const web = await screen.findByRole('region', { name: 'Web' })
    expect(
      await within(web).findByText(/理由: 受け付けていないサイトのアドレスから届いた\(origin_not_allowed\)$/),
    ).toBeInTheDocument()
    const ios = screen.getByRole('region', { name: 'iOS' })
    expect(within(ios).getByText(/理由: some_new_reason$/)).toBeInTheDocument()
  })

  it('confirms an intact web client file', async () => {
    const fetchSpy = serveClientFile(CLIENT_FILE)
    const integrity = await integrityOf(CLIENT_FILE)
    const { api } = renderWithApp('/settings')
    registerSettings(api, settings({ webClient: { ...settings().webClient, integrity } }))
    expect(await screen.findByText('The web client file is intact')).toBeInTheDocument()
    const [url, init] = fetchSpy.mock.calls[0] ?? []
    expect(url).toBe('http://localhost:3000/ayumi-1.0.0.js')
    expect(init).toMatchObject({
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      mode: 'same-origin',
    })
  })

  it('raises a prominent alarm when the served file differs from the manifest', async () => {
    serveClientFile(`${CLIENT_FILE}// injected\n`)
    const expected = await integrityOf(CLIENT_FILE)
    const served = await integrityOf(`${CLIENT_FILE}// injected\n`)
    const { api } = renderWithApp('/settings')
    registerSettings(api, settings({ webClient: { ...settings().webClient, integrity: expected } }))
    const title = await screen.findByText('Alarm: the served web client file was changed')
    expect(title.closest('[role="alert"]')).not.toBeNull()
    expect(screen.getByText(`Expected: ${expected}`)).toBeInTheDocument()
    expect(screen.getByText(`Served: ${served}`)).toBeInTheDocument()
  })

  it('does not fetch a web client served from another origin', async () => {
    const fetchSpy = serveClientFile(CLIENT_FILE)
    const { api } = renderWithApp('/settings')
    registerSettings(
      api,
      settings({ webClient: { ...settings().webClient, url: 'https://cdn.example.org/ayumi-1.0.0.js' } }),
    )
    expect(await screen.findByText(/served from another origin/)).toBeInTheDocument()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('reports a file that cannot be fetched and checks again on request', async () => {
    const fetchSpy = serveClientFile('missing', 404)
    const integrity = await integrityOf(CLIENT_FILE)
    const { api, user } = renderWithApp('/settings')
    registerSettings(api, settings({ webClient: { ...settings().webClient, integrity } }))
    expect(await screen.findByText('The file could not be fetched.')).toBeInTheDocument()
    fetchSpy.mockImplementation(() => Promise.resolve(new Response(CLIENT_FILE, { status: 200 })))
    await user.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByText('The web client file is intact')).toBeInTheDocument()
  })

  it('compares in the integrity checker without trusting redirects or other origins', async () => {
    const integrity = await integrityOf(CLIENT_FILE)
    const fetchFile = vi.fn(() => Promise.resolve(new Response(CLIENT_FILE)))
    const origin = 'https://console.example.com'
    expect(
      await checkWebClientIntegrity(
        { url: 'https://console.example.com/ayumi-1.0.0.js', integrity },
        { origin, fetchFile },
      ),
    ).toEqual({ status: 'match', actual: integrity })
    expect(
      await checkWebClientIntegrity(
        { url: 'https://user:pw@console.example.com/a.js', integrity },
        { origin, fetchFile },
      ),
    ).toEqual({ status: 'cross_origin' })
    expect(await checkWebClientIntegrity({ url: 'not a url', integrity }, { origin, fetchFile })).toEqual({
      status: 'cross_origin',
    })
    const failing = vi.fn(() => Promise.reject(new TypeError('redirect')))
    expect(
      await checkWebClientIntegrity(
        { url: 'https://console.example.com/ayumi-1.0.0.js', integrity },
        { origin, fetchFile: failing },
      ),
    ).toEqual({ status: 'unavailable', httpStatus: null })
    const huge = vi.fn(() =>
      Promise.resolve(new Response('x', { headers: { 'Content-Length': String(64 * 1024 * 1024) } })),
    )
    expect(
      await checkWebClientIntegrity(
        { url: 'https://console.example.com/a.js', integrity },
        { origin, fetchFile: huge },
      ),
    ).toEqual({ status: 'too_large' })
  })

  it('lists the event-name registry and removes a name, explaining a refusal', async () => {
    serveClientFile(CLIENT_FILE)
    const { api, user } = renderWithApp('/settings', { role: 'editor' })
    api.on('GET', '/settings', json(settings()))
    api.on('GET', '/installation', json({ platforms: {}, firstCampaignPublished: true }))
    api.on(
      'GET',
      '/event-names',
      json({
        items: [
          { name: 'purchase', source: 'referenced', firstSeenAt: '2026-11-01T00:00:00.000Z' },
          { name: 'signup', source: 'observed', firstSeenAt: '2026-11-02T00:00:00.000Z' },
        ],
      }),
    )
    api.once(
      'DELETE',
      '/event-names/:name',
      apiError(409, 'segment_in_use', { message: 'A segment uses this name.' }),
    )
    api.on('DELETE', '/event-names/:name', noContent())
    const registry = await screen.findByRole('region', { name: 'Event-name registry' })
    expect(await within(registry).findByText('Referenced by a campaign or segment')).toBeInTheDocument()
    expect(within(registry).queryByRole('table')).not.toBeInTheDocument()
    await user.click(within(registry).getByRole('button', { name: 'Remove: purchase' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    expect(await within(dialog).findByText(/A segment uses this name\./)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText('The event name was removed.')).toBeInTheDocument()
    expect(api.requestsTo('DELETE', '/event-names/:name')[1]?.path).toBe('/event-names/purchase')
  })

  it('shows the registry without removal to an operator without segment:write', async () => {
    serveClientFile(CLIENT_FILE)
    const { api } = renderWithApp('/settings', { role: 'admin' })
    api.on('GET', '/settings', json(settings()))
    api.on('GET', '/installation', json({ platforms: {}, firstCampaignPublished: true }))
    api.on(
      'GET',
      '/event-names',
      json({ items: [{ name: 'purchase', source: 'server', firstSeenAt: '2026-11-01T00:00:00.000Z' }] }),
    )
    const registry = await screen.findByRole('region', { name: 'Event-name registry' })
    expect(await within(registry).findByText('purchase')).toBeInTheDocument()
    expect(within(registry).queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument()
  })

  it('shows the error state of the settings and retries', async () => {
    serveClientFile(CLIENT_FILE)
    const { api, user } = renderWithApp('/settings', { permissions: ['settings:read'] })
    api.once('GET', '/settings', apiError(503, 'unavailable'))
    api.on('GET', '/settings', json(settings()))
    api.on('GET', '/installation', json({ platforms: {}, firstCampaignPublished: true }))
    expect(await screen.findByText('The service is temporarily unavailable.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Configuration' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Event-name registry' })).not.toBeInTheDocument()
  })

  it('is hidden from roles without settings:read', async () => {
    renderWithApp('/settings', { role: 'analyst' })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument()
  })
})

describe('Export status', () => {
  const NOW = Date.parse('2026-12-20T10:20:00.000Z')
  const exported = {
    configured: true,
    retentionDays: 30,
    location: 's3://example-export',
    exportedThrough: '2026-12-20T10:00:00.000Z',
    lastRunAt: '2026-12-20T10:15:42.000Z',
    lastRunRows: 1234,
    missed: [],
    missedErasures: [],
  }

  it('says that export is not set up', async () => {
    renderWithApp(<ExportSection now={() => NOW} />, { role: 'admin' })
    expect(await screen.findByText(/Export is not set up/)).toBeInTheDocument()
    expect(screen.queryByText(/have been exported/)).not.toBeInTheDocument()
  })

  it('shows the store, the hour exported through, the last run and the retention', async () => {
    const { api } = renderWithApp(<ExportSection now={() => NOW} />, { role: 'admin' })
    api.on('GET', '/export/status', json(exported))
    const section = await screen.findByRole('region', { name: 'Export for analytics' })
    expect(
      await within(section).findByText('Every hour, events are written as files to s3://example-export.'),
    ).toBeInTheDocument()
    expect(within(section).getByText(/^Events received up to .+ have been exported\.$/)).toBeInTheDocument()
    expect(within(section).getByText(/wrote 1,234 rows/)).toBeInTheDocument()
    expect(
      within(section).getByText(
        'Exported files are deleted automatically 30 days after they were written; the deletion can take up to about one more day.',
      ),
    ).toBeInTheDocument()
    expect(
      within(section).getByText(
        /Event properties, page URLs, screen names and the labels sent with clicks on campaigns are written/,
      ),
    ).toBeInTheDocument()
    expect(within(section).getByText(/Events received before export was set up/)).toBeInTheDocument()
    expect(within(section).queryByRole('alert')).not.toBeInTheDocument()
    expect(within(section).queryByText(/behind/)).not.toBeInTheDocument()
  })

  it('says when nothing was exported yet and the store is not recorded', async () => {
    const { api } = renderWithApp(<ExportSection now={() => NOW} />, { role: 'admin' })
    api.on(
      'GET',
      '/export/status',
      json({ configured: true, retentionDays: 7, missed: [], missedErasures: [] }),
    )
    expect(await screen.findByText(/Nothing has been exported yet/)).toBeInTheDocument()
    expect(
      screen.getByText('Every hour, events are written as files to the store in your own cloud account.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/The last run finished/)).not.toBeInTheDocument()
  })

  it('warns when the worker has run for three hours without exporting anything', async () => {
    const { api } = renderWithApp(<ExportSection now={() => NOW} />, { role: 'admin' })
    api.on(
      'GET',
      '/export/status',
      json({
        configured: true,
        retentionDays: 30,
        location: 's3://example-export',
        startedAt: '2026-12-20T05:15:00.000Z',
        missed: [],
        missedErasures: [],
      }),
    )
    expect(await screen.findByText(/Nothing has been exported yet/)).toBeInTheDocument()
    expect(
      screen.getByText(/^The export worker first ran 5 hours ago and has not exported anything yet\./),
    ).toBeInTheDocument()
  })

  it('does not warn about the first run before three hours have passed', async () => {
    const { api } = renderWithApp(<ExportSection now={() => NOW} />, { role: 'admin' })
    api.on(
      'GET',
      '/export/status',
      json({ configured: true, startedAt: '2026-12-20T07:21:00.000Z', missed: [], missedErasures: [] }),
    )
    expect(await screen.findByText(/Nothing has been exported yet/)).toBeInTheDocument()
    expect(screen.queryByText(/has not exported anything yet/)).not.toBeInTheDocument()
  })

  it('warns about a delay, missed hours, missed erasures and a stop for too many erasures', async () => {
    const { api } = renderWithApp(<ExportSection now={() => NOW} />, { role: 'admin' })
    api.on(
      'GET',
      '/export/status',
      json({
        ...exported,
        exportedThrough: '2026-12-20T05:00:00.000Z',
        missed: [{ from: '2026-12-15T01:00:00.000Z', to: '2026-12-15T03:00:00.000Z' }],
        missedErasures: [{ from: '2026-12-14T01:00:00.000Z', to: '2026-12-14T02:00:00.000Z' }],
        problem: 'erasure_backlog',
      }),
    )
    expect(await screen.findByText('Export is paused')).toBeInTheDocument()
    expect(
      screen.getByText(/too many erasure records, so events received from .+ are not being exported/),
    ).toBeInTheDocument()
    expect(screen.getByText(/^Events received from .+ to .+ were not exported/)).toBeInTheDocument()
    expect(screen.getByText(/^Erasures made from .+ to .+ were not exported/)).toBeInTheDocument()
    expect(screen.getByText(/^Export is 5 hours behind\./)).toBeInTheDocument()
  })

  it('warns from three hours behind', () => {
    const through = '2026-12-20T07:20:00.000Z'
    expect(exportDelayHours(through, Date.parse(through) + 3 * 60 * 60 * 1000 - 1)).toBeNull()
    expect(exportDelayHours(through, Date.parse(through) + 3 * 60 * 60 * 1000)).toBe(3)
    expect(exportDelayHours(undefined, NOW)).toBeNull()
  })

  it('writes Japanese text', async () => {
    const { api } = renderWithApp(<ExportSection now={() => NOW} />, { role: 'admin', language: 'ja' })
    api.on('GET', '/export/status', json(exported))
    expect(await screen.findByRole('heading', { name: '分析用のデータの書き出し' })).toBeInTheDocument()
    expect(
      await screen.findByText('1 時間ごとに、イベントを s3://example-export へ書き出しています。'),
    ).toBeInTheDocument()
    expect(screen.getByText(/^.+ までに受け取ったイベントを書き出しました。$/)).toBeInTheDocument()
    expect(
      screen.getByText(
        '書き出したファイルは、書き出してから 30 日たつと自動で削除されます。削除までに、さらに 1 日ほどかかることがあります。',
      ),
    ).toBeInTheDocument()
  })

  it('shows the error state and retries', async () => {
    const { api, user } = renderWithApp(<ExportSection now={() => NOW} />, { role: 'admin' })
    api.once('GET', '/export/status', apiError(503, 'unavailable'))
    api.on('GET', '/export/status', json(exported))
    expect(await screen.findByText('The service is temporarily unavailable.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/have been exported/)).toBeInTheDocument()
  })
})
