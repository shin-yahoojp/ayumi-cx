import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizePreviewCode } from '../../src/features/campaigns/pairing-dialog.js'
import { apiError, expectAllControlsLabelled, json, renderWithApp } from '../support/index.js'
import { SEGMENT_ID, VARIANT_A, campaignIdOf, makeCampaign, makeSummary, stubReferences } from './fixtures.js'

type Options = Parameters<typeof renderWithApp>[1]

const STYLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'styles.css')

function blockAt(css: string, start: number): string {
  let depth = 0
  for (let index = css.indexOf('{', start); index < css.length; index += 1) {
    if (css[index] === '{') depth += 1
    if (css[index] === '}') depth -= 1
    if (depth === 0) return css.slice(start, index + 1)
  }
  return css.slice(start)
}

async function openEditor(options: Options = {}, campaign = makeCampaign()) {
  const rendered = renderWithApp(`/campaigns/${campaign.id}`, options)
  stubReferences(rendered.api)
  rendered.api.on('GET', '/campaigns/:id', json({ campaign }))
  await screen.findByRole('heading', { level: 1, name: /Spring welcome/ })
  return rendered
}

function bundle(campaignCount = 1) {
  return {
    format: 'ayumi-import',
    version: 1,
    generatedAt: '2026-12-01T00:00:00.000Z',
    segments: [{ ref: 'buyers', name: 'Buyers', rule: { kind: 'group', op: 'and', children: [] } }],
    campaigns: Array.from({ length: campaignCount }, (_, index) => ({
      name: `Imported ${index + 1}`,
      definition: {
        ...makeCampaign().definition,
        targeting: {
          ...makeCampaign().definition.targeting,
          segments: { include: ['buyers'], includeMode: 'any', exclude: [] },
        },
        variants: makeCampaign().definition.variants.map(({ id: _id, ...variant }) => variant),
      },
    })),
  }
}

function jsonFile(value: unknown, name = 'bundle.json'): File {
  return new File([typeof value === 'string' ? value : JSON.stringify(value)], name, {
    type: 'application/json',
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('Preview pairing', () => {
  it('normalizes codes typed with a hyphen, spaces or lower case', () => {
    expect(normalizePreviewCode('abcde-23456')).toBe('ABCDE23456')
    expect(normalizePreviewCode(' ABCDE 23456 ')).toBe('ABCDE23456')
  })

  it('binds a code to the chosen variant', async () => {
    const { api, user } = await openEditor({ role: 'editor' })
    api.on('POST', '/campaigns/:id/preview', json({ expiresAt: '2026-12-04T10:00:00.000Z' }))
    await user.click(screen.getByRole('button', { name: 'Preview on a device' }))
    const dialog = await screen.findByRole('dialog', { name: 'Preview on a device' })
    expectAllControlsLabelled(dialog)
    const code = within(dialog).getByRole('textbox', { name: /Code shown on the device/ })
    await user.type(code, 'abcde-2345I')
    await user.click(within(dialog).getByRole('button', { name: 'Show on the device' }))
    expect(within(dialog).getByText(/The code has 10 characters/)).toBeInTheDocument()
    expect(api.requestsTo('POST', '/campaigns/:id/preview')).toHaveLength(0)
    await user.clear(code)
    await user.type(code, 'abcde-23456{Enter}')
    expect(await within(dialog).findByText(/The device shows Variant A until/)).toBeInTheDocument()
    expect(api.requestsTo('POST', '/campaigns/:id/preview')[0]?.body).toEqual({
      variantId: VARIANT_A,
      code: 'ABCDE23456',
    })
    expect(code).toHaveValue('')
  })

  it('clears the code after a success without calling it invalid, until the operator sends again', async () => {
    const { api, user } = await openEditor({ role: 'editor' })
    api.on('POST', '/campaigns/:id/preview', json({ expiresAt: '2026-12-04T10:00:00.000Z' }))
    await user.click(screen.getByRole('button', { name: 'Preview on a device' }))
    const dialog = await screen.findByRole('dialog', { name: 'Preview on a device' })
    const code = within(dialog).getByRole('textbox', { name: /Code shown on the device/ })
    await user.type(code, 'ABCDE23456{Enter}')
    expect(await within(dialog).findByText(/The device shows Variant A until/)).toBeInTheDocument()
    expect(code).toHaveValue('')
    expect(within(dialog).queryByText(/The code has 10 characters/)).not.toBeInTheDocument()
    expect(code).not.toHaveAttribute('aria-invalid', 'true')
    await user.click(within(dialog).getByRole('button', { name: 'Show on the device' }))
    expect(within(dialog).getByText(/The code has 10 characters/)).toBeInTheDocument()
    expect(api.requestsTo('POST', '/campaigns/:id/preview')).toHaveLength(1)
  })

  it('shows a server failure inside the dialog', async () => {
    const { api, user } = await openEditor()
    api.on('POST', '/campaigns/:id/preview', apiError(403, 'forbidden'))
    await user.click(screen.getByRole('button', { name: 'Preview on a device' }))
    const dialog = await screen.findByRole('dialog', { name: 'Preview on a device' })
    await user.type(within(dialog).getByRole('textbox', { name: /Code shown/ }), 'ABCDE23456')
    await user.click(within(dialog).getByRole('button', { name: 'Show on the device' }))
    expect(await within(dialog).findByText('You do not have permission to do this.')).toBeInTheDocument()
  })

  it('is not offered without campaign:preview', async () => {
    await openEditor({ permissions: ['campaign:read', 'campaign:write'] })
    expect(screen.queryByRole('button', { name: 'Preview on a device' })).not.toBeInTheDocument()
  })
})

describe('Explain', () => {
  it('sends the identifier only in the body and shows the reason', async () => {
    const { api, user, router } = await openEditor({ role: 'owner' })
    api.on(
      'POST',
      '/campaigns/:id/explain',
      json({ outcome: 'skipped', reason: 'segment', detail: SEGMENT_ID }),
    )
    await user.click(screen.getByRole('button', { name: 'Explain for a visitor' }))
    const dialog = await screen.findByRole('dialog', { name: /Why does a visitor see this campaign/ })
    await user.click(within(dialog).getByRole('button', { name: 'Explain' }))
    expect(within(dialog).getAllByText('Required.')).toHaveLength(2)
    await user.click(within(dialog).getByRole('radio', { name: 'User ID' }))
    await user.type(within(dialog).getByRole('textbox', { name: /User ID/ }), 'member-42')
    await user.type(
      within(dialog).getByRole('textbox', { name: /Page URL/ }),
      'https://www.example.com/pricing',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Explain' }))
    expect(
      await within(dialog).findByText('Not shown. Reason: the segment conditions do not hold.'),
    ).toBeInTheDocument()
    const request = api.requestsTo('POST', '/campaigns/:id/explain')[0]
    expect(request?.body).toEqual({
      subject: { userId: 'member-42' },
      platform: 'web',
      location: { kind: 'page', page: { url: 'https://www.example.com/pricing' } },
      target: 'working',
    })
    const everyUrl = api.requests.map((item) => `${item.path}?${item.query.toString()}`).join(' ')
    expect(everyUrl).not.toContain('member-42')
    expect(router.state.location.search + router.state.location.hash).not.toContain('member-42')
    expect(JSON.stringify(router.state.location.state ?? null)).not.toContain('member-42')
  })

  it('names the arm of an eligible profile', async () => {
    const { api, user } = await openEditor()
    api.on('POST', '/campaigns/:id/explain', json({ outcome: 'eligible', arm: VARIANT_A }))
    await user.click(screen.getByRole('button', { name: 'Explain for a visitor' }))
    const dialog = await screen.findByRole('dialog')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Platform' }), 'ios')
    await user.type(within(dialog).getByRole('textbox', { name: /Visitor ID/ }), '0123456789abcdef0123')
    await user.type(within(dialog).getByRole('textbox', { name: /Screen name/ }), 'Home')
    await user.click(within(dialog).getByRole('button', { name: 'Explain' }))
    expect(await within(dialog).findByText('Eligible. The profile is in arm: Variant A.')).toBeInTheDocument()
  })

  it('says in English that a holdout profile is in the holdout arm, as before', async () => {
    const { api, user } = await openEditor()
    api.on('POST', '/campaigns/:id/explain', json({ outcome: 'eligible', arm: 'holdout' }))
    await user.click(screen.getByRole('button', { name: 'Explain for a visitor' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByRole('textbox', { name: /Visitor ID/ }), '0123456789abcdef0123')
    await user.type(within(dialog).getByRole('textbox', { name: /Page URL/ }), 'https://www.example.com/')
    await user.click(within(dialog).getByRole('button', { name: 'Explain' }))
    expect(
      await within(dialog).findByText('Eligible. The profile is in arm: holdout (sees nothing).'),
    ).toBeInTheDocument()
  })

  it('says in Japanese that a holdout profile is not shown the campaign', async () => {
    const { api, user } = await openEditor({ language: 'ja' })
    api.on('POST', '/campaigns/:id/explain', json({ outcome: 'eligible', arm: 'holdout' }))
    await user.click(screen.getByRole('button', { name: '訪問者ごとの判定を確かめる' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByRole('textbox', { name: /訪問者 ID/ }), '0123456789abcdef0123')
    await user.type(within(dialog).getByRole('textbox', { name: /ページの URL/ }), 'https://www.example.com/')
    await user.click(within(dialog).getByRole('button', { name: '判定する' }))
    expect(
      await within(dialog).findByText('この人は表示しないグループに入るため、何も表示しません。'),
    ).toBeInTheDocument()
    expect(within(dialog).queryByText(/表示の対象です/)).not.toBeInTheDocument()
  })

  it('is offered only with profile:read', async () => {
    await openEditor({ role: 'editor' })
    expect(screen.queryByRole('button', { name: 'Explain for a visitor' })).not.toBeInTheDocument()
  })
})

describe('Import', () => {
  it('shows the dry-run result before creating anything, then imports', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'editor' })
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    api.on('POST', '/import', (request) =>
      json({
        dryRun: request.query.get('dryRun') === 'true',
        segments: [{ ref: 'buyers', name: 'Buyers', action: 'reuse', id: SEGMENT_ID }],
        campaigns: [
          {
            name: 'Imported 1',
            ...(request.query.get('dryRun') === 'true' ? {} : { id: campaignIdOf(77) }),
            sanitization: [
              {
                variantId: VARIANT_A,
                field: 'html',
                removed: [{ kind: 'attribute', name: 'onclick', count: 3 }],
              },
            ],
            problems: [],
          },
          {
            name: 'Imported 2',
            sanitization: [],
            problems: [{ path: 'definition.variants', message: 'No enabled variant.' }],
          },
        ],
      }),
    )
    await user.click(await screen.findByRole('button', { name: 'Import' }))
    const dialog = await screen.findByRole('dialog', { name: 'Import campaigns' })
    await user.upload(within(dialog).getByLabelText('Bundle file (JSON)'), jsonFile(bundle(2)))
    expect(await within(dialog).findByText('Imported 1: created as a draft')).toBeInTheDocument()
    expect(within(dialog).getByText('Imported 2: not created')).toBeInTheDocument()
    expect(within(dialog).getByText('Buyers: uses the existing segment of that name')).toBeInTheDocument()
    expect(
      within(dialog).getByText('3 parts of the content are removed by the sanitizer.'),
    ).toBeInTheDocument()
    expect(api.requestsTo('POST', '/import')).toHaveLength(1)
    expect(api.requestsTo('POST', '/import')[0]?.query.get('dryRun')).toBe('true')
    await user.click(within(dialog).getByRole('button', { name: 'Import 1 campaigns' }))
    expect(await screen.findByText('1 campaigns imported as drafts.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/import')[1]?.query.get('dryRun')).toBe('false')
    expect(within(dialog).getByRole('link', { name: 'Imported 1: created as a draft' })).toHaveAttribute(
      'href',
      `/campaigns/${campaignIdOf(77)}`,
    )
  })

  it('refuses files that are not JSON, not a bundle or too large, without sending them', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'editor' })
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    await user.click(await screen.findByRole('button', { name: 'Import' }))
    const dialog = await screen.findByRole('dialog', { name: 'Import campaigns' })
    const input = within(dialog).getByLabelText('Bundle file (JSON)')
    await user.upload(input, jsonFile('{not json'))
    expect(await within(dialog).findByText('The file is not valid JSON.')).toBeInTheDocument()
    await user.upload(input, jsonFile('{"format":"ayumi-import","version":1,"__proto__":{"polluted":true}}'))
    expect(await within(dialog).findByText(/not an Ayumi import bundle/)).toBeInTheDocument()
    const huge = new File(['x'], 'big.json', { type: 'application/json' })
    Object.defineProperty(huge, 'size', { value: 4 * 1024 * 1024 + 1 })
    fireEvent.change(input, { target: { files: [huge] } })
    expect(await within(dialog).findByText('The file is larger than 4 MiB.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/import')).toHaveLength(0)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('is offered only with campaign:write and segment:write', async () => {
    const { api } = renderWithApp('/campaigns', {
      permissions: ['campaign:read', 'campaign:write', 'segment:read'],
    })
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    await screen.findByText('No campaigns yet')
    expect(screen.queryByRole('button', { name: 'Import' })).not.toBeInTheDocument()
  })
})

describe('Export', () => {
  it('downloads the selected campaigns, splitting the selection when the server reports a size limit', async () => {
    const created: Blob[] = []
    const createObjectURL = vi.fn((blob: Blob) => {
      created.push(blob)
      return `blob:${created.length}`
    })
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))
    const clicks: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(this.download)
    })
    const { api, user } = renderWithApp('/campaigns', { role: 'viewer' })
    api.on(
      'GET',
      '/campaigns',
      json({ items: [makeSummary(1), makeSummary(2), makeSummary(3)], nextCursor: null }),
    )
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    api.on('POST', '/export', (request) => {
      const ids = (request.body as { campaignIds: string[] }).campaignIds
      if (ids.length === 3)
        return apiError(409, 'limit_exceeded', { details: [{ path: 'campaignIds', message: '2' }] })
      return json({ ...bundle(0), segments: [], campaigns: [] })
    })
    await user.click(await screen.findByRole('checkbox', { name: 'Select Campaign 1 for export' }))
    await user.click(screen.getByRole('checkbox', { name: 'Select Campaign 2 for export' }))
    await user.click(screen.getByRole('checkbox', { name: 'Select Campaign 3 for export' }))
    await user.click(screen.getByRole('button', { name: 'Export' }))
    const dialog = await screen.findByRole('dialog', { name: 'Export campaigns' })
    await user.click(within(dialog).getByRole('button', { name: 'Download' }))
    expect(await within(dialog).findByText('2 bundle files downloaded.')).toBeInTheDocument()
    const bodies = api
      .requestsTo('POST', '/export')
      .map((request) => (request.body as { campaignIds: string[] }).campaignIds)
    expect(bodies).toEqual([
      [campaignIdOf(1), campaignIdOf(2), campaignIdOf(3)],
      [campaignIdOf(1), campaignIdOf(2)],
      [campaignIdOf(3)],
    ])
    expect(clicks).toHaveLength(2)
    expect(clicks[0]).toMatch(/^ayumi-campaigns-\d{4}-\d{2}-\d{2}-1-of-2\.json$/)
    await waitFor(() => {
      expect(revokeObjectURL).toHaveBeenCalledTimes(2)
    })
    vi.unstubAllGlobals()
  })

  it('shows a failure when even one campaign does not fit', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'viewer' })
    api.on('GET', '/campaigns', json({ items: [makeSummary(1)], nextCursor: null }))
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    api.on(
      'POST',
      '/export',
      apiError(409, 'limit_exceeded', { details: [{ path: 'campaignIds', message: '0' }] }),
    )
    await user.click(await screen.findByRole('checkbox', { name: 'Select Campaign 1 for export' }))
    await user.click(screen.getByRole('button', { name: 'Export' }))
    const dialog = await screen.findByRole('dialog', { name: 'Export campaigns' })
    await user.click(within(dialog).getByRole('button', { name: 'Download' }))
    expect(await within(dialog).findByText('The export did not complete.')).toBeInTheDocument()
  })
})

describe('Publishing', () => {
  const approvalOff: Options = { meta: { approval: 'off' }, sessionOptions: { approvalMode: 'off' } }

  async function askToPublish() {
    const rendered = await openEditor(approvalOff)
    rendered.api.on(
      'POST',
      '/campaigns/:id/publish',
      json({ campaign: makeCampaign({ status: 'published', version: 4 }) }),
    )
    await rendered.user.click(screen.getByRole('button', { name: 'Publish' }))
    return { ...rendered, confirmation: await screen.findByRole('alertdialog', { name: 'Publish now?' }) }
  }

  it('states where, to whom, when, how much and the goal in one confirmation, with the checks', async () => {
    const { confirmation } = await askToPublish()
    expect(within(confirmation).getByText('Where')).toBeInTheDocument()
    expect(within(confirmation).getByText('To whom')).toBeInTheDocument()
    expect(within(confirmation).getByText('When')).toBeInTheDocument()
    expect(within(confirmation).getByText('Period')).toBeInTheDocument()
    expect(within(confirmation).getByText('Share')).toBeInTheDocument()
    expect(within(confirmation).getByText('Goal')).toBeInTheDocument()
    expect(
      within(confirmation).getByRole('img', { name: 'Share of visitors by variant' }),
    ).toBeInTheDocument()
    expect(within(confirmation).getByText('No problems in the inputs')).toBeInTheDocument()
    expect(within(confirmation).getByText('Nothing is removed on save')).toBeInTheDocument()
    expect(within(confirmation).getByText(/published without a review/)).toBeInTheDocument()
    expect(confirmation).toHaveTextContent('You can pause it at any time after publishing.')
  })

  it('does not warn about a missing review when a paused campaign is published again while approval is on', async () => {
    const { user } = await openEditor({ role: 'publisher' }, makeCampaign({ status: 'paused' }))
    await user.click(screen.getByRole('button', { name: 'Publish' }))
    const confirmation = await screen.findByRole('alertdialog', { name: 'Publish now?' })
    expect(within(confirmation).getByText('Where')).toBeInTheDocument()
    expect(within(confirmation).queryByText(/published without a review/)).not.toBeInTheDocument()
  })

  it('names the campaign in a dialog once it is live, and Escape leaves the editor open', async () => {
    const { user, confirmation } = await askToPublish()
    await user.click(within(confirmation).getByRole('button', { name: 'Publish' }))
    const scene = await screen.findByRole('dialog', { name: 'Published.' })
    expect(scene).toHaveTextContent('“Spring welcome” is on its way.')
    expect(scene).toHaveTextContent('Figures appear in the report after the first display.')
    expect(within(scene).getByRole('link', { name: 'Back to the list' })).toHaveAttribute(
      'href',
      '/campaigns',
    )
    expect(within(scene).getByRole('link', { name: 'View the report' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^\/reports\/cmp_/),
    )
    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Published.' })).not.toBeInTheDocument()
    })
    const heading = screen.getByRole('heading', { level: 1, name: /Spring welcome/ })
    expect(heading).toBeInTheDocument()
    expect(heading).toHaveFocus()
  })

  it('closes the live dialog with a click outside it', async () => {
    const { user, confirmation } = await askToPublish()
    await user.click(within(confirmation).getByRole('button', { name: 'Publish' }))
    const scene = await screen.findByRole('dialog', { name: 'Published.' })
    const overlay = scene.parentElement
    if (!overlay) throw new Error('no overlay')
    fireEvent.mouseDown(overlay)
    expect(screen.queryByRole('dialog', { name: 'Published.' })).not.toBeInTheDocument()
  })

  it('ends every part of the illustration in its finished state, so reduced motion shows it complete', async () => {
    const { user, confirmation } = await askToPublish()
    await user.click(within(confirmation).getByRole('button', { name: 'Publish' }))
    const scene = await screen.findByRole('dialog', { name: 'Published.' })
    const moving = Array.from(scene.querySelectorAll('[class*="ay-publish-"]'))
    expect(
      moving.map((element) => /ay-publish-[a-z0-9-]+/.exec(element.getAttribute('class') ?? '')?.[0]),
    ).toEqual([
      'ay-publish-path',
      'ay-publish-node-1',
      'ay-publish-node-2',
      'ay-publish-ring',
      'ay-publish-goal',
      'ay-publish-check',
    ])
    const classOf = (name: string) =>
      moving.find((element) => element.getAttribute('class')?.includes(name))?.getAttribute('class') ?? ''
    expect(classOf('ay-publish-node-1')).toContain('fill-accent')
    expect(classOf('ay-publish-node-2')).toContain('fill-accent')
    expect(classOf('ay-publish-goal')).toContain('fill-accent')
    expect(classOf('ay-publish-ring')).toContain('opacity-0')
    expect(classOf('ay-publish-check')).toContain('stroke-on-accent')
  })

  it('finishes drawing within one second and moves only when motion is allowed', async () => {
    const css = await readFile(STYLES, 'utf8')
    const allowed = blockAt(css, css.indexOf('@media (prefers-reduced-motion: no-preference)'))
    const outside = css.replace(allowed, '')
    expect(outside).not.toMatch(/ay-publish-/)
    const rules = [...allowed.matchAll(/\.(ay-publish-[a-z0-9-]+)\s*\{[^}]*?animation:\s*([^;]+);/g)]
    expect(rules.map((rule) => rule[1])).toEqual([
      'ay-publish-path',
      'ay-publish-node-1',
      'ay-publish-node-2',
      'ay-publish-goal',
      'ay-publish-ring',
      'ay-publish-check',
    ])
    for (const rule of rules) {
      const [duration = 0, delay = 0] = [...(rule[2] ?? '').matchAll(/(\d+)ms/g)].map((match) =>
        Number(match[1]),
      )
      expect(duration + delay, rule[1]).toBeLessThanOrEqual(1000)
    }
  })

  it('draws the illustration without animation classes being required to read it, and keeps it out of the accessible tree', async () => {
    const { user, confirmation } = await askToPublish()
    await user.click(within(confirmation).getByRole('button', { name: 'Publish' }))
    const scene = await screen.findByRole('dialog', { name: 'Published.' })
    const art = scene.querySelector('svg[aria-hidden="true"]')
    expect(art).not.toBeNull()
    expect(art?.querySelectorAll('path').length).toBeGreaterThan(0)
  })
})
