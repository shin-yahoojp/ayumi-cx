import { EditorView } from '@codemirror/view'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PreviewFrame } from '../../src/features/campaigns/live-preview.js'
import { apiError, json, renderWithApp } from '../support/index.js'
import {
  CAMPAIGN_ID,
  SEGMENT_ID,
  VARIANT_A,
  makeCampaign,
  stubReferences,
  watchSectionScrolls,
  writeResponse,
} from './fixtures.js'

function setCode(name: string, text: string) {
  const content = screen.getByRole('textbox', { name })
  const view = EditorView.findFromDOM(content)
  if (!view) throw new Error(`no editor named ${name}`)
  act(() => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
  })
}

async function openEditor(campaign = makeCampaign(), options: Parameters<typeof renderWithApp>[1] = {}) {
  const rendered = renderWithApp(`/campaigns/${campaign.id}`, options)
  stubReferences(rendered.api)
  rendered.api.on('GET', '/campaigns/:id', json({ campaign }))
  await screen.findByRole('heading', { level: 1, name: new RegExp(campaign.name) })
  return rendered
}

describe('Campaign editor: loading and errors', () => {
  it('shows loading, then the error state with retry', async () => {
    const { api, user } = renderWithApp(`/campaigns/${CAMPAIGN_ID}`)
    stubReferences(api)
    api.once('GET', '/campaigns/:id', apiError(503, 'unavailable'))
    api.on('GET', '/campaigns/:id', json({ campaign: makeCampaign() }))
    expect(await screen.findByText('The campaign could not be loaded.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { level: 1, name: /Spring welcome/ })).toBeInTheDocument()
  })

  it('shows a 404 and a 403 from the server gracefully', async () => {
    const first = renderWithApp(`/campaigns/${CAMPAIGN_ID}`)
    first.api.on('GET', '/campaigns/:id', apiError(404, 'not_found'))
    expect(await screen.findByText('This item does not exist or was removed.')).toBeInTheDocument()
    first.unmount()
    const second = renderWithApp(`/campaigns/${CAMPAIGN_ID}`)
    second.api.on('GET', '/campaigns/:id', apiError(403, 'forbidden'))
    expect(await screen.findByText('You do not have permission to do this.')).toBeInTheDocument()
  })

  it('guards the new-campaign route for roles without campaign:write', async () => {
    renderWithApp('/campaigns/new', { role: 'viewer' })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
  })
})

describe('Campaign editor: creating and saving', () => {
  it('validates before sending and creates a draft, then shows the removal report', async () => {
    const { api, user, router } = renderWithApp('/campaigns/new', { role: 'editor' })
    stubReferences(api)
    const created = makeCampaign({ name: 'Autumn hello' })
    api.on(
      'POST',
      '/campaigns',
      json(
        writeResponse(created, [
          { variantId: VARIANT_A, field: 'html', removed: [{ kind: 'element', name: 'script', count: 2 }] },
        ]),
      ),
    )
    api.on('GET', '/campaigns/:id', json({ campaign: created }))
    await user.click(await screen.findByRole('button', { name: 'Start from blank' }))
    await screen.findByRole('heading', { level: 1, name: /New campaign/ })
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Required.')).toBeInTheDocument()
    expect(screen.getByText('Fix 1 problems before saving.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/campaigns')).toHaveLength(0)

    await user.type(screen.getByRole('textbox', { name: /^Name/ }), 'Autumn hello')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/campaigns/${CAMPAIGN_ID}`)
    })
    const body = api.requestsTo('POST', '/campaigns')[0]?.body as {
      name: string
      definition: { variants: unknown[] }
    }
    expect(body.name).toBe('Autumn hello')
    expect(body.definition.variants).toHaveLength(1)
    const report = await screen.findByRole('region', { name: 'Removed by the server on the last save' })
    expect(within(report).getByText('Element script × 2')).toBeInTheDocument()
    expect(within(report).getByText('Variant A · HTML')).toBeInTheDocument()
    expect(
      api.requestsTo('GET', '/campaigns').filter((request) => request.query.get('counts') === 'true'),
    ).toEqual([])
  })

  it('starts with the template gallery and puts the chosen template into the first variant, storing nothing', async () => {
    const { api, user } = renderWithApp('/campaigns/new', { role: 'editor' })
    stubReferences(api)
    const gallery = await screen.findByRole('dialog', { name: 'Templates' })
    expect(within(gallery).getByRole('button', { name: 'Start from blank' })).toBeInTheDocument()
    await user.click(within(gallery).getByRole('button', { name: 'Use this template' }))
    expect(screen.queryByRole('dialog', { name: 'Templates' })).not.toBeInTheDocument()
    const html = EditorView.findFromDOM(screen.getByRole('textbox', { name: 'HTML of Variant A' }))
    expect(html?.state.doc.toString()).not.toBe('')
    expect(screen.getByRole('heading', { level: 1, name: 'New campaign' })).toHaveFocus()
    expect(api.requestsTo('POST', '/campaigns')).toHaveLength(0)
  })

  it('starts from blank, and closing the gallery also leaves an empty editor', async () => {
    const first = renderWithApp('/campaigns/new', { role: 'editor' })
    stubReferences(first.api)
    await first.user.click(await screen.findByRole('button', { name: 'Start from blank' }))
    expect(
      EditorView.findFromDOM(
        screen.getByRole('textbox', { name: 'HTML of Variant A' }),
      )?.state.doc.toString(),
    ).toBe('')
    first.unmount()
    const second = renderWithApp('/campaigns/new', { role: 'editor' })
    stubReferences(second.api)
    await screen.findByRole('dialog', { name: 'Templates' })
    await second.user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Templates' })).not.toBeInTheDocument()
    expect(
      EditorView.findFromDOM(
        screen.getByRole('textbox', { name: 'HTML of Variant A' }),
      )?.state.doc.toString(),
    ).toBe('')
    expect(second.api.requestsTo('POST', '/campaigns')).toHaveLength(0)
  })

  it('opens an existing campaign without the gallery', async () => {
    await openEditor()
    expect(screen.queryByRole('dialog', { name: 'Templates' })).not.toBeInTheDocument()
  })

  it('shows field bounds from the Core schema inline', async () => {
    const { user } = await openEditor()
    const priority = screen.getByRole('textbox', { name: /^Priority/ })
    await user.clear(priority)
    await user.type(priority, '1001')
    const name = screen.getByRole('textbox', { name: /^Name/ })
    await user.clear(name)
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('At most 1000.')).toBeInTheDocument()
    expect(screen.getByText('Required.')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /^Priority/ })).toHaveAttribute('aria-invalid', 'true')
  })

  it('saves with the version and shows the server field errors after a 400', async () => {
    const { api, user } = await openEditor()
    api.once(
      'PUT',
      '/campaigns/:id',
      apiError(400, 'validation_failed', {
        details: [{ path: 'definition.priority', message: 'Too high for us.' }],
      }),
    )
    const priority = screen.getByRole('textbox', { name: /^Priority/ })
    await user.clear(priority)
    await user.type(priority, '900')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Too high for us.')).toBeInTheDocument()
    const sent = api.requestsTo('PUT', '/campaigns/:id')[0]?.body as {
      version: number
      definition: { priority: number }
    }
    expect(sent.version).toBe(3)
    expect(sent.definition.priority).toBe(900)
  })

  it('says in one plain line that the server removed nothing, and warns only when it removed something', async () => {
    const { api, user } = await openEditor()
    api.once(
      'PUT',
      '/campaigns/:id',
      json(
        writeResponse(makeCampaign({ version: 4 }), [{ variantId: VARIANT_A, field: 'html', removed: [] }]),
      ),
    )
    const name = screen.getByRole('textbox', { name: /^Name/ })
    await user.type(name, '!')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const none = await screen.findByText('The server removed nothing.')
    expect(screen.queryByRole('region', { name: 'Removed by the server on the last save' })).toBeNull()
    expect(none.closest('.border-warning, .bg-warning-soft')).toBeNull()

    api.once(
      'PUT',
      '/campaigns/:id',
      json(
        writeResponse(makeCampaign({ version: 5 }), [
          {
            variantId: VARIANT_A,
            field: 'css',
            removed: [{ kind: 'declaration', name: 'position', count: 1 }],
          },
        ]),
      ),
    )
    await user.type(name, '?')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const report = await screen.findByRole('region', { name: 'Removed by the server on the last save' })
    expect(report).toHaveClass('border-warning')
    expect(within(report).getByText('Variant A · CSS')).toBeInTheDocument()
    expect(screen.queryByText('The server removed nothing.')).toBeNull()
  })

  it('recovers from a version conflict by keeping the operator’s changes on the latest version', async () => {
    const { api, user } = await openEditor()
    const theirs = makeCampaign({ version: 7, description: 'Changed elsewhere.' })
    api.once('PUT', '/campaigns/:id', apiError(409, 'version_conflict'))
    const name = screen.getByRole('textbox', { name: /^Name/ })
    await user.clear(name)
    await user.type(name, 'My new name')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Someone else saved this campaign')).toBeInTheDocument()
    api.on('GET', '/campaigns/:id', json({ campaign: theirs }))
    await user.click(screen.getByRole('button', { name: 'Keep my changes on top of the latest version' }))
    expect(await screen.findByText(/Your changes now apply to version 7/)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveValue('My new name')
    api.on('PUT', '/campaigns/:id', json(writeResponse(makeCampaign({ version: 8, name: 'My new name' }))))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(2)
    })
    expect((api.requestsTo('PUT', '/campaigns/:id')[1]?.body as { version: number }).version).toBe(7)
  })

  it('recovers from a version conflict by loading the latest version', async () => {
    const { api, user } = await openEditor()
    api.once('PUT', '/campaigns/:id', apiError(409, 'version_conflict'))
    const name = screen.getByRole('textbox', { name: /^Name/ })
    await user.clear(name)
    await user.type(name, 'Mine')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Someone else saved this campaign')
    api.on('GET', '/campaigns/:id', json({ campaign: makeCampaign({ version: 9, name: 'Theirs' }) }))
    await user.click(screen.getByRole('button', { name: 'Load the latest version and discard my changes' }))
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveValue('Theirs')
    })
    expect(screen.queryByText('Someone else saved this campaign')).not.toBeInTheDocument()
  })

  it('shows campaign warnings and the last rejection', async () => {
    await openEditor(
      makeCampaign({
        warnings: [
          { code: 'segment_missing', detail: SEGMENT_ID },
          { code: 'content_resanitized', detail: '' },
        ],
        lastRejection: {
          by: 'opr_01j9k2m3n4p5q6r7s8t9v0w1x3',
          at: '2026-11-29T00:00:00.000Z',
          note: 'Shorter text please',
        },
      }),
    )
    expect(screen.getByText(/A segment used by this campaign no longer exists \(seg_/)).toBeInTheDocument()
    expect(screen.getByText(/The content was cleaned again/)).toBeInTheDocument()
    expect(screen.getByText(/Shorter text please/)).toBeInTheDocument()
  })
})

describe('Campaign editor: variants and allocation', () => {
  it('shows the holdout share as allocations change and never exceeds 100 %', async () => {
    const { user } = await openEditor()
    expect(screen.getByText('Total 90.00% · remaining 10.00%')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add variant' }))
    const variantB = screen.getByRole('group', { name: 'Variant B' })
    const allocationB = within(variantB).getByRole('textbox', { name: 'Share of visitors (%)' })
    expect(allocationB).toHaveValue('10')
    expect(screen.getByText('Total 100.00% · remaining 0.00%')).toBeInTheDocument()
    const variantA = screen.getByRole('group', { name: 'Variant A' })
    const allocationA = within(variantA).getByRole('textbox', { name: 'Share of visitors (%)' })
    await user.clear(allocationA)
    await user.type(allocationA, '95')
    expect(allocationA).toHaveValue('90')
    await user.clear(allocationB)
    await user.type(allocationB, '2.5')
    expect(screen.getByText('Total 92.50% · remaining 7.50%')).toBeInTheDocument()
    await user.type(allocationB, 'x')
    expect(within(variantB).getByText('Enter a percentage with at most two decimals.')).toBeInTheDocument()
  })

  it('shows the share bar and updates its segments when the numbers change', async () => {
    const { user } = await openEditor()
    const bar = screen.getByRole('img', { name: 'Share of visitors by variant' })
    const widths = () => [...bar.querySelectorAll('rect')].map((rect) => rect.getAttribute('width'))
    expect(widths()).toEqual(['100', '90'])
    const allocation = within(screen.getByRole('group', { name: 'Variant A' })).getByRole('textbox', {
      name: 'Share of visitors (%)',
    })
    await user.clear(allocation)
    await user.type(allocation, '40')
    expect(widths()).toEqual(['100', '40'])
    expect(bar.querySelector('[style]')).toBeNull()
  })

  it('keeps a frame-owned exit for a modal message', async () => {
    const { user } = await openEditor()
    const variant = screen.getByRole('article', { name: 'Variant A' })
    await user.click(within(variant).getByRole('radio', { name: 'Layout' }))
    const closeButton = within(variant).getByRole('checkbox', { name: 'Show the close button' })
    const backdropTap = within(variant).getByRole('checkbox', {
      name: 'Close when the dimmed area is tapped',
    })
    await user.click(backdropTap)
    expect(closeButton).toBeDisabled()
    expect(within(variant).getAllByText(/always keeps the close button/).length).toBeGreaterThan(0)
    await user.click(within(variant).getByRole('checkbox', { name: 'Modal: dim and block the page behind' }))
    expect(closeButton).toBeEnabled()
    expect(
      within(variant).queryByRole('checkbox', { name: 'Close when the dimmed area is tapped' }),
    ).not.toBeInTheDocument()
  })

  it('applies a template from the gallery after confirming the replacement', async () => {
    const { user } = await openEditor()
    const variant = screen.getByRole('article', { name: 'Variant A' })
    await user.click(within(variant).getByRole('button', { name: 'Choose another template' }))
    const gallery = await screen.findByRole('dialog', { name: 'Templates' })
    await user.click(within(gallery).getByRole('button', { name: 'Use this template' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Replace the content?' })
    await user.click(within(dialog).getByRole('button', { name: 'Replace' }))
    expect(screen.queryByRole('dialog', { name: 'Templates' })).not.toBeInTheDocument()
    const html = EditorView.findFromDOM(screen.getByRole('textbox', { name: 'HTML of Variant A' }))
    expect(html?.state.doc.toString()).toContain('data-ayumi-action="close"')
  })

  it('draws each gallery sample from the real HTML in a sandboxed frame and keeps the content when cancelled', async () => {
    const { user } = await openEditor()
    const variant = screen.getByRole('article', { name: 'Variant A' })
    await user.click(within(variant).getByRole('button', { name: 'Choose another template' }))
    const gallery = await screen.findByRole('dialog', { name: 'Templates' })
    const frames = within(gallery).getAllByTitle('Sample of Hero announcement')
    expect(frames).toHaveLength(2)
    const frame = frames[1]
    expect(frame?.getAttribute('sandbox')).toBe('')
    expect(frame?.getAttribute('srcdoc')).toContain('Something new for you')
    await user.click(within(gallery).getByRole('button', { name: 'Snackbar' }))
    expect(within(gallery).getAllByTitle('Sample of Snackbar')[1]?.getAttribute('srcdoc')).toContain(
      'today’s picks',
    )
    await user.click(within(gallery).getByRole('button', { name: 'Use this template' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Replace the content?' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    const html = EditorView.findFromDOM(screen.getByRole('textbox', { name: 'HTML of Variant A' }))
    expect(html?.state.doc.toString()).not.toContain('today’s picks')
  })

  it('sets the recommended layout together with the HTML and CSS of the chosen template', async () => {
    const { user } = await openEditor()
    const variant = screen.getByRole('article', { name: 'Variant A' })
    await user.click(within(variant).getByRole('button', { name: 'Choose another template' }))
    const gallery = await screen.findByRole('dialog', { name: 'Templates' })
    await user.click(within(gallery).getByRole('button', { name: 'Snackbar' }))
    await user.click(within(gallery).getByRole('button', { name: 'Use this template' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Replace the content?' })
    await user.click(within(dialog).getByRole('button', { name: 'Replace' }))
    await user.click(within(variant).getByRole('radio', { name: 'Layout' }))
    expect(within(variant).getByRole('combobox', { name: 'Position' })).toHaveValue('bottom')
    expect(
      within(variant).getByRole('checkbox', { name: 'Modal: dim and block the page behind' }),
    ).not.toBeChecked()
    expect(within(variant).getByRole('checkbox', { name: 'Show the close button' })).not.toBeChecked()
  })

  it('asks before a template replaces a layout that was changed, and not when nothing would be lost', async () => {
    const { user } = await openEditor()
    await user.click(screen.getByRole('button', { name: 'Add variant' }))
    const variant = screen.getByRole('article', { name: 'Variant B' })
    await user.click(within(variant).getByRole('radio', { name: 'Layout' }))
    await user.selectOptions(within(variant).getByRole('combobox', { name: 'Position' }), 'top')
    await user.click(within(variant).getByRole('button', { name: 'Choose another template' }))
    await user.click(
      within(await screen.findByRole('dialog', { name: 'Templates' })).getByRole('button', {
        name: 'Use this template',
      }),
    )
    const dialog = await screen.findByRole('alertdialog', { name: 'Replace the content?' })
    expect(dialog).toHaveTextContent('The HTML, CSS and layout of Variant B are replaced by the template.')
    await user.click(within(dialog).getByRole('button', { name: 'Replace' }))
    expect(within(variant).getByRole('combobox', { name: 'Position' })).toHaveValue('center')

    await user.click(screen.getByRole('button', { name: 'Add variant' }))
    const empty = screen.getByRole('article', { name: 'Variant C' })
    await user.click(within(empty).getByRole('button', { name: 'Choose a template' }))
    await user.click(
      within(await screen.findByRole('dialog', { name: 'Templates' })).getByRole('button', {
        name: 'Use this template',
      }),
    )
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    const html = EditorView.findFromDOM(screen.getByRole('textbox', { name: 'HTML of Variant C' }))
    expect(html?.state.doc.toString()).toContain('data-ayumi-action="close"')
  })
})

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

describe('Campaign editor: live preview', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders in a sandbox without scripts or same-origin and keeps hostile content out of the console', async () => {
    stubViewport(1440)
    const { user } = await openEditor()
    expect(await screen.findByText('Nothing is removed when saved')).toBeInTheDocument()
    const frames = await screen.findAllByTitle(/Preview of Variant A/)
    const frame = frames[0]
    if (!(frame instanceof HTMLIFrameElement)) throw new Error('no iframe')
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame.getAttribute('srcdoc')).toContain('Hello friend')

    const scriptsBefore = document.querySelectorAll('script').length
    setCode(
      'HTML of Variant A',
      '<p id="probe">Hi</p><img src="x" onerror="window.__pwned = 1"><script>window.__pwned = 2</script><a href="javascript:alert(1)">x</a>',
    )
    await waitFor(
      () => {
        expect(screen.getByText(/^\d+ removed when saved$/)).toBeInTheDocument()
      },
      { timeout: 2000 },
    )
    await user.click(screen.getByRole('button', { name: 'View details' }))
    expect(screen.getByText('Element script × 1')).toBeInTheDocument()
    const updated = screen.getAllByTitle(/Preview of Variant A/)[0]
    const srcdoc = updated?.getAttribute('srcdoc') ?? ''
    expect(srcdoc).toContain('probe')
    expect(srcdoc).not.toContain('<script>window')
    expect(srcdoc).not.toContain('onerror')
    expect(srcdoc).not.toContain(['javascript', 'alert'].join(':'))
    expect(updated?.getAttribute('sandbox')).toBe('')
    expect(document.getElementById('probe')).toBeNull()
    expect(document.querySelectorAll('script')).toHaveLength(scriptsBefore)
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined()
  })

  it('offers sample values for template variables and a mobile width reachable by keyboard', async () => {
    stubViewport(1440)
    const { user } = await openEditor()
    const sample = await screen.findByRole('textbox', { name: 'profile.first_name' })
    await user.type(sample, 'Aiko')
    await waitFor(
      () => {
        expect(screen.getAllByTitle(/Preview of Variant A/)[0]?.getAttribute('srcdoc')).toContain(
          'Hello Aiko',
        )
      },
      { timeout: 2000 },
    )
    const desktopTab = screen.getByRole('tab', { name: 'Desktop' })
    desktopTab.focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Mobile' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTitle('Preview of Variant A, Mobile')).toBeInTheDocument()
  })
})

describe('Campaign editor: read-only states and review', () => {
  it('is read-only in review and marks the sections that differ from the live snapshot', async () => {
    const working = makeCampaign({
      status: 'in_review',
      live: {
        definitionHash: 'b'.repeat(64),
        experimentRevision: 1,
        publishedAt: '2026-11-20T00:00:00.000Z',
        publishedBy: 'opr_01j9k2m3n4p5q6r7s8t9v0w1x3',
      },
      review: {
        submittedBy: 'opr_01j9k2m3n4p5q6r7s8t9v0w1x3',
        submittedAt: '2026-12-01T00:00:00.000Z',
        definitionHash: 'a'.repeat(64),
        fromStatus: 'paused',
      },
      definition: { trigger: { type: 'dwell', seconds: 5 } },
    })
    const rendered = renderWithApp(`/campaigns/${working.id}`, { role: 'publisher' })
    stubReferences(rendered.api)
    rendered.api.on('GET', '/campaigns/:id', json({ campaign: working }))
    rendered.api.on(
      'GET',
      '/campaigns/:id/live',
      json({ definition: makeCampaign().definition, segments: {}, live: working.live }),
    )
    expect(await screen.findByText(/This campaign is in review/)).toBeInTheDocument()
    expect(
      await screen.findByText('Changed since the live version: Trigger and frequency.'),
    ).toBeInTheDocument()
    const triggerCard = screen.getByRole('heading', { name: 'Trigger and frequency' }).closest('section')
    expect(triggerCard && within(triggerCard).getByText('Changed since the live version')).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: 'Immediately' })).not.toBeInTheDocument()
    expect(within(triggerCard ?? document.body).getByText('Show the message')).toBeInTheDocument()
    expect(within(triggerCard ?? document.body).getByText('After time on the page')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /^Name/ })).toBeEnabled()
    expect(screen.getByText(/another operator/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve and publish' })).toBeEnabled()
  })

  it('names somebody else’s submission without writing their id, and shows the id only on request', async () => {
    const submitter = 'opr_01j9k2m3n4p5q6r7s8t9v0w1x3'
    const working = makeCampaign({
      status: 'in_review',
      review: {
        submittedBy: submitter,
        submittedAt: '2026-12-01T00:00:00.000Z',
        definitionHash: 'a'.repeat(64),
        fromStatus: 'draft',
      },
    })
    const { user, api } = renderWithApp(`/campaigns/${working.id}`, { role: 'publisher' })
    stubReferences(api)
    api.on('GET', '/campaigns/:id', json({ campaign: working }))
    const line = (await screen.findByText(/^Submitted by/)).closest('p')
    if (!line) throw new Error('no review line')
    expect(line).toHaveTextContent(/^Submitted by another operator \(show the ID\) on /)
    expect(line).not.toHaveTextContent(submitter)
    expect(api.requestsTo('GET', '/operators')).toEqual([])
    const reveal = within(line).getByRole('button', { name: /^another operator/ })
    expect(reveal).toHaveAttribute('aria-expanded', 'false')
    await user.click(reveal)
    expect(reveal).toHaveAttribute('aria-expanded', 'true')
    expect(line).toHaveTextContent(`another operator (${submitter})`)
  })

  it('is fully read-only for a viewer and offers no lifecycle actions', async () => {
    await openEditor(makeCampaign(), { role: 'viewer' })
    expect(screen.getByText('You can read this campaign but not change it.')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /^Name/ })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    expect(screen.queryByRole('toolbar', { name: 'Campaign actions' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Preview on a device' })).not.toBeInTheDocument()
  })

  it('lets only name and description change while published', async () => {
    await openEditor(makeCampaign({ status: 'published' }))
    expect(screen.getByText(/While the campaign is published/)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /^Name/ })).toBeEnabled()
    expect(screen.queryByRole('textbox', { name: /^Priority/ })).not.toBeInTheDocument()
    expect(screen.getByText('Priority').closest('dt')?.nextElementSibling).toHaveTextContent('500')
    expect(screen.queryByRole('button', { name: 'Add variant' })).not.toBeInTheDocument()
  })
})

describe('Campaign editor: unsaved-changes guard', () => {
  it('asks before leaving with unsaved changes and stays or leaves as chosen', async () => {
    const { api, user, router } = await openEditor()
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), ' 2')
    expect(screen.getByText('Unsaved changes: 1')).toBeInTheDocument()
    await user.click(
      within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Campaigns' }),
    )
    const dialog = await screen.findByRole('alertdialog', { name: 'Leave without saving?' })
    await user.click(within(dialog).getByRole('button', { name: 'Stay' }))
    expect(router.state.location.pathname).toBe(`/campaigns/${CAMPAIGN_ID}`)
    await user.click(
      within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Campaigns' }),
    )
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Leave without saving?' })).getByRole('button', {
        name: 'Leave',
      }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/campaigns')
    })
  })

  it('does not ask when nothing changed', async () => {
    const { api, user, router } = await openEditor()
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    await user.click(
      within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Campaigns' }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/campaigns')
    })
  })
})

describe('Campaign editor: frame and title row', () => {
  it('keeps one bar of actions, shows the reason beside the disabled Publish and has no bottom save bar', async () => {
    const { user } = await openEditor(makeCampaign(), {
      meta: { approval: 'off' },
      sessionOptions: { approvalMode: 'off' },
    })
    expect(screen.getAllByRole('toolbar')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Publish' })).toBeEnabled()
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), '!')
    const publish = screen.getByRole('button', { name: 'Publish' })
    expect(publish).toBeDisabled()
    expect(publish).toHaveAccessibleDescription('Save your changes first.')
    expect(screen.getByText('Save your changes first.')).toBeVisible()
    expect(screen.getAllByRole('button', { name: 'Save' })).toHaveLength(1)
  })

  it('puts the name in the breadcrumb and keeps the title out of the status badges', async () => {
    await openEditor()
    const crumb = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(crumb).getByText('Spring welcome')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Spring welcome$/)
  })

  it('lists the six sections in order with their settings and jumps to one', async () => {
    const { user } = await openEditor()
    const scrolled = watchSectionScrolls()
    const nav = screen.getByRole('navigation', { name: 'Sections' })
    const rows = within(nav)
      .getAllByRole('listitem')
      .map((item) => item.textContent)
    expect(rows).toHaveLength(6)
    expect(rows[0]).toContain('Priority 500')
    expect(rows[1]).toContain('Web')
    expect(rows[3]).toContain('No time limit')
    expect(rows[4]).toContain('Variants 1')
    expect(rows[5]).toContain('Not set (optional)')
    expect(within(nav).getByText('5 of 6 sections set up')).toBeInTheDocument()
    expect(within(nav).getByText('Ready to publish')).toBeInTheDocument()
    const goal = within(within(nav).getAllByRole('listitem')[5] as HTMLElement).getByRole('button')
    await user.click(goal)
    expect(scrolled.map((entry) => entry.id)).toEqual(['section-goal'])
    expect(goal).toHaveAttribute('aria-current', 'true')
  })

  it('marks a changed section and lists what is missing for publishing', async () => {
    const { user } = await openEditor()
    const nav = screen.getByRole('navigation', { name: 'Sections' })
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), '!')
    expect(within(nav).getAllByText(/Changed/).length).toBeGreaterThan(0)
    await user.clear(screen.getByRole('textbox', { name: /^Name/ }))
    expect(within(nav).getByText('1 to go')).toBeInTheDocument()
    await user.click(within(nav).getByRole('button', { name: 'Basics' }))
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveFocus()
    })
    expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveAttribute('aria-invalid', 'true')
  })
})

describe('Preview frame', () => {
  it('keeps the previous document on screen until the new one has loaded', () => {
    const className = 'size-full'
    const { container, rerender } = render(
      <PreviewFrame title="Preview" document="<p>one</p>" className={className} />,
    )
    expect(container.querySelectorAll('iframe')).toHaveLength(1)
    rerender(<PreviewFrame title="Preview" document="<p>two</p>" className={className} />)
    const frames = container.querySelectorAll('iframe')
    expect(frames).toHaveLength(2)
    expect(screen.getByTitle('Preview').getAttribute('srcdoc')).toBe('<p>one</p>')
    expect(frames[1]?.getAttribute('srcdoc')).toBe('<p>two</p>')
    expect(frames[1]).toHaveAttribute('aria-hidden', 'true')
    fireEvent.load(frames[1] as HTMLIFrameElement)
    expect(container.querySelectorAll('iframe')).toHaveLength(1)
    expect(screen.getByTitle('Preview').getAttribute('srcdoc')).toBe('<p>two</p>')
  })
})

describe('Campaign editor: save shortcut', () => {
  function press(init: KeyboardEventInit) {
    const event = new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true, ...init })
    act(() => {
      window.dispatchEvent(event)
    })
    return event
  }

  it('saves with Ctrl+S, exactly as the button does, and keeps the browser dialog from opening', async () => {
    const { api, user } = await openEditor()
    api.on('PUT', '/campaigns/:id', json(writeResponse(makeCampaign({ version: 4 }))))
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), '!')
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Control+S Meta+S',
    )
    const event = press({ ctrlKey: true })
    expect(event.defaultPrevented).toBe(true)
    await waitFor(() => {
      expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(1)
    })
    expect(await screen.findByText('Saved')).toBeInTheDocument()
  })

  it('does nothing without changes, while an input method is composing and with other modifiers', async () => {
    const { api, user } = await openEditor()
    api.on('PUT', '/campaigns/:id', json(writeResponse(makeCampaign({ version: 4 }))))
    expect(press({ metaKey: true }).defaultPrevented).toBe(true)
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), '!')
    press({ ctrlKey: true, isComposing: true })
    press({ ctrlKey: true, shiftKey: true })
    press({ key: 's' })
    expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(0)
  })

  it('does not save behind an open dialog', async () => {
    const { api, user } = await openEditor()
    api.on('PUT', '/campaigns/:id', json(writeResponse(makeCampaign({ version: 4 }))))
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), '!')
    const variant = screen.getByRole('article', { name: 'Variant A' })
    await user.click(within(variant).getByRole('button', { name: 'Choose another template' }))
    await screen.findByRole('dialog', { name: 'Templates' })
    expect(press({ ctrlKey: true }).defaultPrevented).toBe(true)
    expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(0)
  })

  it('does nothing in a campaign that cannot be edited', async () => {
    const { api } = await openEditor(makeCampaign({ status: 'archived' }))
    expect(press({ ctrlKey: true }).defaultPrevented).toBe(true)
    expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
  })

  it('moves the focus to the first field in error when saving fails', async () => {
    const { user } = await openEditor()
    const name = screen.getByRole('textbox', { name: /^Name/ })
    await user.clear(name)
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveFocus()
    })
  })
})
