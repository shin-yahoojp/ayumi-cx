import { screen, waitFor, within } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { queryKeys } from '../../src/api/index.js'
import {
  OTHER_OPERATOR_ID,
  TEST_OPERATOR_ID,
  apiError,
  json,
  makeSession,
  renderWithApp,
} from '../support/index.js'
import { countsWanted, keepCounts } from '../../src/features/campaigns/query-keys.js'
import { makeReport } from '../insights/fixtures.js'
import { CAMPAIGN_ID, makeCampaign, stubReferences, writeResponse } from './fixtures.js'

const REVIEW_BY_OTHER = {
  submittedBy: OTHER_OPERATOR_ID,
  submittedAt: '2026-12-01T00:00:00.000Z',
  definitionHash: 'a'.repeat(64),
  fromStatus: 'draft' as const,
}

type Options = Parameters<typeof renderWithApp>[1]

async function render(campaign: ReturnType<typeof makeCampaign>, options: Options = {}) {
  const rendered = renderWithApp(`/campaigns/${campaign.id}`, options)
  stubReferences(rendered.api)
  rendered.api.on('GET', '/campaigns/:id', json({ campaign }))
  await screen.findByRole('heading', { level: 1, name: new RegExp(campaign.name) })
  return rendered
}

function readSessionAMinuteAgo(queryClient: QueryClient) {
  const session = queryClient.getQueryData(queryKeys.session)
  queryClient.setQueryData(queryKeys.session, session, { updatedAt: Date.now() - 60_000 })
}

function toolbarButtons(): string[] {
  const toolbar = screen.queryByRole('toolbar', { name: 'Campaign actions' })
  if (!toolbar) return []
  return within(toolbar)
    .getAllByRole('button')
    .map(
      (button) =>
        `${button.getAttribute('aria-label') ?? button.textContent}${button.hasAttribute('disabled') ? ' (disabled)' : ''}`,
    )
}

async function chooseFromMenu(user: ReturnType<typeof renderWithApp>['user'], name: string) {
  await user.click(screen.getByRole('button', { name: 'More actions' }))
  await user.click(await screen.findByRole('menuitem', { name }))
}

describe('Lifecycle bar', () => {
  it('submits a draft after confirming the consequence, sending the version', async () => {
    const { api, user } = await render(makeCampaign(), { role: 'editor' })
    expect(toolbarButtons()).toEqual(['Save (disabled)', 'Submit for review', 'More actions'])
    api.on(
      'POST',
      '/campaigns/:id/submit',
      json({
        campaign: makeCampaign({
          status: 'in_review',
          review: { ...REVIEW_BY_OTHER, submittedBy: TEST_OPERATOR_ID },
          version: 4,
        }),
      }),
    )
    await user.click(screen.getByRole('button', { name: 'Submit for review' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Submit for review?' })
    expect(dialog).toHaveTextContent('The content is frozen until an approver approves or rejects it.')
    await user.click(within(dialog).getByRole('button', { name: 'Submit for review' }))
    expect(await screen.findByText('Submitted for review.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/campaigns/:id/submit')[0]?.body).toEqual({ version: 3 })
    await waitFor(() => {
      expect(toolbarButtons()).toEqual(['Save (disabled)', 'More actions'])
    })
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
      'Withdraw from review',
      'Duplicate',
    ])
  })

  it('keeps duplicate and archive in the menu of a draft', async () => {
    const { user } = await render(makeCampaign(), { role: 'publisher' })
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    const names = (await screen.findAllByRole('menuitem')).map((item) => item.textContent)
    expect(names).toEqual(expect.arrayContaining(['Duplicate', 'Archive']))
  })

  it('cancelling the confirmation sends nothing', async () => {
    const { api, user } = await render(makeCampaign({ status: 'published' }), { role: 'publisher' })
    await user.click(screen.getByRole('button', { name: 'Pause' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Pause the campaign?' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(api.requestsTo('POST', '/campaigns/:id/pause')).toHaveLength(0)
  })

  it('offers publish directly when approval is off', async () => {
    const { api, user } = await render(makeCampaign(), {
      meta: { approval: 'off' },
      sessionOptions: { approvalMode: 'off' },
    })
    expect(toolbarButtons()).toEqual(['Save (disabled)', 'Publish', 'More actions'])
    api.on(
      'POST',
      '/campaigns/:id/publish',
      json({ campaign: makeCampaign({ status: 'published', version: 4 }) }),
    )
    await user.click(screen.getByRole('button', { name: 'Publish' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Publish' }))
    expect(await screen.findByText('Published.')).toBeInTheDocument()
  })

  it('disables approval of one’s own submission with an explanation, and shows the server refusal', async () => {
    const own = makeCampaign({
      status: 'in_review',
      review: { ...REVIEW_BY_OTHER, submittedBy: TEST_OPERATOR_ID },
    })
    await render(own, { role: 'publisher' })
    const approve = screen.getByRole('button', { name: 'Approve and publish' })
    expect(approve).toBeDisabled()
    expect(approve).toHaveAccessibleDescription(
      'Approve and publish: You submitted or edited this version, so another approver must approve it.',
    )
  })

  it('shows the self-approval refusal from the server in plain words', async () => {
    const { api, user } = await render(makeCampaign({ status: 'in_review', review: REVIEW_BY_OTHER }), {
      role: 'publisher',
    })
    api.on('POST', '/campaigns/:id/approve', apiError(409, 'self_approval'))
    await user.click(screen.getByRole('button', { name: 'Approve and publish' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Approve and publish' }),
    )
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The action did not complete')
    expect(alert).toHaveTextContent(
      'You submitted or edited this version. Another approver has to approve it.',
    )
  })

  it('in single-approver mode lets the submitter approve after a consequence that mentions re-authentication', async () => {
    const own = makeCampaign({
      status: 'in_review',
      review: { ...REVIEW_BY_OTHER, submittedBy: TEST_OPERATOR_ID },
    })
    const { api, user } = await render(own, { role: 'publisher', sessionOptions: { approvalMode: 'solo' } })
    const full =
      'Two-person approval is in single-approver mode: one person may approve their own submission after confirming their password.'
    const shown = screen.getAllByText('Single-approver mode')
    expect(shown.length).toBeGreaterThan(0)
    for (const text of shown) expect(text.closest('[hidden], .hidden, .sr-only')).toBeNull()
    expect(screen.getAllByText(full).length).toBeGreaterThan(0)
    expect(screen.getAllByTitle(full).length).toBeGreaterThan(0)
    api.on(
      'POST',
      '/campaigns/:id/approve',
      json({ campaign: makeCampaign({ status: 'published', version: 4 }) }),
    )
    await user.click(screen.getByRole('button', { name: 'Approve and publish' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Approve and publish?' })
    expect(dialog).toHaveTextContent(/you will confirm your password, and the audit log records this/)
    expect(within(dialog).getByText('Where')).toBeInTheDocument()
    expect(within(dialog).getByText('To whom')).toBeInTheDocument()
    expect(within(dialog).getByText('No problems in the inputs')).toBeInTheDocument()
    expect(dialog).toHaveTextContent('You can pause it at any time after publishing.')
    await user.click(within(dialog).getByRole('button', { name: 'Approve and publish' }))
    const scene = await screen.findByRole('dialog', { name: 'Published.' })
    expect(scene).toHaveTextContent('“Spring welcome” is on its way.')
    expect(screen.queryByText('Approved and published.')).not.toBeInTheDocument()
  })

  it('reads the session again when the editor opens, so a second approver that arrived meanwhile is known', async () => {
    const own = makeCampaign({
      status: 'in_review',
      review: { ...REVIEW_BY_OTHER, submittedBy: TEST_OPERATOR_ID },
    })
    const { api, router, runtime } = renderWithApp('/campaigns', {
      role: 'publisher',
      sessionOptions: { approvalMode: 'solo' },
    })
    stubReferences(api)
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
    api.on('GET', '/campaigns/:id', json({ campaign: own }))
    expect((await screen.findAllByText('Single-approver mode')).length).toBeGreaterThan(0)
    readSessionAMinuteAgo(runtime.queryClient)
    const before = api.requestsTo('GET', '/auth/session').length
    api.session = makeSession({ role: 'publisher', approvalMode: 'two_person' })
    await router.navigate(`/campaigns/${own.id}`)
    await screen.findByRole('heading', { level: 1, name: /Spring welcome/ })
    await waitFor(() => {
      expect(screen.queryAllByText('Single-approver mode')).toEqual([])
    })
    expect(api.requestsTo('GET', '/auth/session')).toHaveLength(before + 1)
    expect(screen.getByRole('button', { name: 'Approve and publish' })).toBeDisabled()
  })

  it('does not read the session a second time when the editor is the first screen', async () => {
    const { api } = renderWithApp(`/campaigns/${CAMPAIGN_ID}`, { role: 'publisher' })
    stubReferences(api)
    api.on('GET', '/campaigns/:id', json({ campaign: makeCampaign({ status: 'draft' }) }))
    await screen.findByRole('heading', { level: 1, name: /Spring welcome/ })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(api.requestsTo('GET', '/auth/session')).toHaveLength(0)
  })

  it('reads the session again when an approval is refused because two-person approval is back', async () => {
    const own = makeCampaign({
      status: 'in_review',
      review: { ...REVIEW_BY_OTHER, submittedBy: TEST_OPERATOR_ID },
    })
    const { api, user } = await render(own, { role: 'publisher', sessionOptions: { approvalMode: 'solo' } })
    expect(api.requestsTo('GET', '/auth/session')).toHaveLength(0)
    expect(screen.getAllByText('Single-approver mode').length).toBeGreaterThan(0)
    api.session = makeSession({ role: 'publisher', approvalMode: 'two_person' })
    api.on('POST', '/campaigns/:id/approve', apiError(409, 'self_approval'))
    await user.click(screen.getByRole('button', { name: 'Approve and publish' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Approve and publish' }),
    )
    expect(await screen.findByText('The action did not complete')).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.queryAllByText('Single-approver mode')).toEqual([])
    })
    expect(api.requestsTo('GET', '/auth/session')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Approve and publish' })).toBeDisabled()
  })

  it('does not read the session again when an action fails for another reason', async () => {
    const { api, user } = await render(makeCampaign({ status: 'in_review', review: REVIEW_BY_OTHER }), {
      role: 'publisher',
    })
    expect(api.requestsTo('GET', '/auth/session')).toHaveLength(0)
    api.on('POST', '/campaigns/:id/approve', apiError(409, 'limit_exceeded'))
    await user.click(screen.getByRole('button', { name: 'Approve and publish' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Approve and publish' }),
    )
    expect(await screen.findByText('The action did not complete')).toBeInTheDocument()
    expect(api.requestsTo('GET', '/auth/session')).toHaveLength(0)
  })

  it('keeps the toast and shows no live scene when an approval leaves the campaign unpublished', async () => {
    const { api, user } = await render(makeCampaign({ status: 'in_review', review: REVIEW_BY_OTHER }), {
      role: 'publisher',
    })
    api.on(
      'POST',
      '/campaigns/:id/approve',
      json({ campaign: makeCampaign({ status: 'in_review', review: REVIEW_BY_OTHER, version: 4 }) }),
    )
    await user.click(screen.getByRole('button', { name: 'Approve and publish' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Approve and publish' }),
    )
    expect(await screen.findByText('Approved and published.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Published.' })).not.toBeInTheDocument()
  })

  it('rejects with a required note', async () => {
    const { api, user } = await render(makeCampaign({ status: 'in_review', review: REVIEW_BY_OTHER }), {
      role: 'publisher',
    })
    api.on('POST', '/campaigns/:id/reject', json({ campaign: makeCampaign({ version: 4 }) }))
    await chooseFromMenu(user, 'Reject')
    const dialog = await screen.findByRole('dialog', { name: 'Reject the submission?' })
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }))
    expect(within(dialog).getByText('Required.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/campaigns/:id/reject')).toHaveLength(0)
    await user.type(
      within(dialog).getByRole('textbox', { name: /Note for the author/ }),
      '  Please shorten the text.  ',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }))
    expect(await screen.findByText('Submission rejected.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/campaigns/:id/reject')[0]?.body).toEqual({
      version: 3,
      note: 'Please shorten the text.',
    })
  })

  it('explains why a paused campaign with changes needs approval', async () => {
    await render(makeCampaign({ status: 'paused', definitionHash: 'b'.repeat(64) }))
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled()
    expect(screen.getByText(/needs a review before it is published again/)).toBeInTheDocument()
  })

  it('requires saving before submitting while the editor has unsaved changes', async () => {
    const { user } = await render(makeCampaign(), { role: 'editor' })
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), '!')
    const submit = screen.getByRole('button', { name: 'Submit for review' })
    expect(submit).toBeDisabled()
    expect(submit).toHaveAccessibleDescription('Save your changes first.')
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    expect(screen.getByText('Unsaved changes: 1')).toBeInTheDocument()
  })

  it('reloads the campaign after an invalid_state answer', async () => {
    const { api, user } = await render(makeCampaign({ status: 'published' }))
    api.once('POST', '/campaigns/:id/pause', apiError(409, 'invalid_state'))
    api.on('GET', '/campaigns/:id', json({ campaign: makeCampaign({ status: 'paused', version: 5 }) }))
    await user.click(screen.getByRole('button', { name: 'Pause' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Pause' }))
    expect(await screen.findByText(/This action is not possible in the current status/)).toBeInTheDocument()
    await waitFor(() => {
      expect(toolbarButtons()).toContain('Submit for review')
    })
  })

  it('reports a cancelled re-authentication', async () => {
    const { api, user } = await render(makeCampaign({ status: 'published' }))
    api.on('POST', '/campaigns/:id/archive', apiError(403, 'reauth_required'))
    await chooseFromMenu(user, 'Archive')
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Archive the campaign?' })).getByRole('button', {
        name: 'Archive',
      }),
    )
    const reauth = await screen.findByRole('dialog', { name: 'Confirm it is you' })
    await user.click(within(reauth).getByRole('button', { name: 'Cancel' }))
    expect(
      await screen.findByText('Your password was not confirmed, so nothing changed.'),
    ).toBeInTheDocument()
  })

  it('duplicates and opens the copy', async () => {
    const { api, user, router } = await render(makeCampaign({ status: 'archived' }))
    expect(toolbarButtons()).toEqual(['More actions'])
    const copy = makeCampaign({ id: 'cmp_01j9k2m3n4p5q6r7s8t9v0w1a9', name: 'Spring welcome (copy)' })
    api.on('POST', '/campaigns/:id/duplicate', json(writeResponse(copy)))
    await chooseFromMenu(user, 'Duplicate')
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Duplicate' }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/campaigns/cmp_01j9k2m3n4p5q6r7s8t9v0w1a9')
    })
    expect(
      await screen.findByRole('heading', { level: 1, name: /Spring welcome \(copy\)/ }),
    ).toBeInTheDocument()
    expect(api.requestsTo('POST', '/campaigns/:id/duplicate')[0]?.params.id).toBe(CAMPAIGN_ID)
  })

  it('renders the actions in Japanese', async () => {
    await render(makeCampaign({ status: 'published' }), { language: 'ja' })
    const toolbar = screen.getByRole('toolbar', { name: 'お知らせの操作' })
    expect(within(toolbar).getByRole('button', { name: '一時停止' })).toBeInTheDocument()
  })
})

describe('Lifecycle changes and the dashboard', () => {
  const liveRow = {
    campaignId: CAMPAIGN_ID,
    name: 'Spring welcome',
    status: 'published',
    revision: 1,
    startedAt: '2026-11-01T00:00:00.000Z',
    holdoutBasisPoints: 1000,
    variants: {
      exposures: 0,
      impressions: 0,
      clicks: 0,
      dismissals: 0,
      conversions: 0,
      exposedProfiles: 0,
      clickedProfiles: 0,
    },
    holdout: {
      exposures: 0,
      impressions: 0,
      clicks: 0,
      dismissals: 0,
      conversions: 0,
      exposedProfiles: 0,
      clickedProfiles: 0,
    },
  }

  const cases = [
    { action: 'publish', button: 'Publish', from: 'draft', to: 'published', liveAfter: true },
    { action: 'pause', button: 'Pause', from: 'published', to: 'paused', liveAfter: false },
    { action: 'publish', button: 'Publish', from: 'paused', to: 'published', liveAfter: true },
    { action: 'archive', button: 'Archive', from: 'published', to: 'archived', liveAfter: false },
  ] as const

  it.each(cases)(
    'shows the server’s live campaigns right after $button on a $from campaign',
    async ({ action, button, from, to, liveAfter }) => {
      const rendered = renderWithApp('/dashboard', {
        meta: { approval: 'off' },
        sessionOptions: { approvalMode: 'off' },
      })
      const { api, user, router } = rendered
      let live = !liveAfter
      api.on('GET', '/analytics/overview', (request) =>
        json({
          from: request.query.get('from'),
          to: request.query.get('to'),
          timezone: 'Asia/Tokyo',
          days: [],
          topCustomEvents: [],
        }),
      )
      api.on('GET', '/analytics/campaigns', () => json({ items: live ? [liveRow] : [], nextCursor: null }))
      api.on('GET', '/installation', () =>
        json({ platforms: {}, firstCampaignPublished: from !== 'draft' || live }),
      )
      api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
      stubReferences(api)
      api.on('GET', '/campaigns/:id', json({ campaign: makeCampaign({ status: from }) }))
      api.on(`POST`, `/campaigns/:id/${action}`, () => {
        live = liveAfter
        return json({ campaign: makeCampaign({ status: to, version: 4 }) })
      })
      const reportLink = { name: 'Report for Spring welcome' }
      if (liveAfter) expect(await screen.findByText('No campaign is live.')).toBeInTheDocument()
      else expect(await screen.findByRole('link', reportLink)).toBeInTheDocument()

      await router.navigate(`/campaigns/${CAMPAIGN_ID}`)
      if (action === 'archive') {
        await user.click(await screen.findByRole('button', { name: 'More actions' }))
        await user.click(await screen.findByRole('menuitem', { name: button }))
      } else {
        await user.click(await screen.findByRole('button', { name: button }))
      }
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: button }))
      expect(await screen.findByRole('toolbar', { name: 'Campaign actions' })).toBeInTheDocument()
      await waitFor(() => {
        expect(api.requestsTo('POST', `/campaigns/:id/${action}`)).toHaveLength(1)
      })

      await router.navigate('/dashboard')
      await screen.findByRole('heading', { level: 1, name: 'Dashboard' })
      if (liveAfter) {
        expect(screen.queryByText('No campaign is live.')).not.toBeInTheDocument()
        expect(await screen.findByRole('link', reportLink)).toBeInTheDocument()
        expect(screen.queryByText('No campaign is live.')).not.toBeInTheDocument()
        await waitFor(() => {
          expect(screen.queryByText('Getting started')).not.toBeInTheDocument()
        })
      } else {
        expect(screen.queryByRole('link', reportLink)).not.toBeInTheDocument()
        expect(await screen.findByText('No campaign is live.')).toBeInTheDocument()
      }
    },
  )
})

describe('Lifecycle changes and the campaign report', () => {
  it('loads the report again after publishing instead of showing the cached one', async () => {
    const { api, user, router } = renderWithApp(`/reports/${CAMPAIGN_ID}`, {
      meta: { approval: 'off' },
      sessionOptions: { approvalMode: 'off' },
    })
    api.on('GET', '/analytics/campaigns/:id', json(makeReport()))
    stubReferences(api)
    api.on('GET', '/campaigns/:id', json({ campaign: makeCampaign({ status: 'paused' }) }))
    api.on(
      'POST',
      '/campaigns/:id/publish',
      json({ campaign: makeCampaign({ status: 'published', version: 4 }) }),
    )
    expect(await screen.findByRole('heading', { name: /Winter welcome/ })).toBeInTheDocument()
    expect(api.requestsTo('GET', '/analytics/campaigns/:id')).toHaveLength(1)

    await router.navigate(`/campaigns/${CAMPAIGN_ID}`)
    await user.click(await screen.findByRole('button', { name: 'Publish' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Publish' }))
    expect(await screen.findByText('Published.')).toBeInTheDocument()

    await router.navigate(`/reports/${CAMPAIGN_ID}`)
    await waitFor(() => {
      expect(api.requestsTo('GET', '/analytics/campaigns/:id')).toHaveLength(2)
    })
  })
})

describe('Lifecycle changes and the live comparison', () => {
  it('compares a resubmission with the definition published in between, not the cached one', async () => {
    const reviewedDefinition = { trigger: { type: 'dwell' as const, seconds: 5 } }
    const firstLive = makeCampaign().definition
    const inReview = makeCampaign({
      status: 'in_review',
      live: makeCampaign({ status: 'published' }).live,
      review: { ...REVIEW_BY_OTHER, fromStatus: 'paused' },
      definition: reviewedDefinition,
    })
    let liveDefinition = firstLive
    const { api, user } = renderWithApp(`/campaigns/${inReview.id}`, { role: 'publisher' })
    stubReferences(api)
    api.on('GET', '/campaigns/:id', json({ campaign: inReview }))
    api.on('GET', '/campaigns/:id/live', () =>
      json({ definition: liveDefinition, segments: {}, live: inReview.live }),
    )
    expect(
      await screen.findByText('Changed since the live version: Trigger and frequency.'),
    ).toBeInTheDocument()

    api.on('POST', '/campaigns/:id/approve', () => {
      liveDefinition = makeCampaign({ definition: reviewedDefinition }).definition
      return json({
        campaign: makeCampaign({ status: 'published', definition: reviewedDefinition, version: 4 }),
      })
    })
    await user.click(screen.getByRole('button', { name: 'Approve and publish' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Approve and publish' }),
    )
    await screen.findByRole('dialog', { name: 'Published.' })
    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Published.' })).not.toBeInTheDocument()
    })

    api.on(
      'POST',
      '/campaigns/:id/pause',
      json({ campaign: makeCampaign({ status: 'paused', definition: reviewedDefinition, version: 5 }) }),
    )
    await user.click(await screen.findByRole('button', { name: 'Pause' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Pause' }))
    await screen.findByRole('button', { name: 'Submit for review' })

    api.on(
      'POST',
      '/campaigns/:id/submit',
      json({
        campaign: makeCampaign({
          status: 'in_review',
          definition: reviewedDefinition,
          live: inReview.live,
          review: { ...REVIEW_BY_OTHER, submittedBy: TEST_OPERATOR_ID, fromStatus: 'paused' },
          version: 6,
        }),
      }),
    )
    const liveRequestsBeforeSubmit = api.requestsTo('GET', '/campaigns/:id/live').length
    await user.click(screen.getByRole('button', { name: 'Submit for review' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Submit for review' }),
    )
    expect(
      await screen.findByText(
        'The content matches the live version; only the name or description may differ.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Changed since the live version:/)).not.toBeInTheDocument()
    expect(api.requestsTo('GET', '/campaigns/:id/live').length).toBeGreaterThan(liveRequestsBeforeSubmit)
  })
})

describe('Lifecycle changes and the count of the navigation', () => {
  function countRequests(api: ReturnType<typeof renderWithApp>['api']) {
    return api.requestsTo('GET', '/campaigns').filter((request) => request.query.get('counts') === 'true')
  }

  const COUNTS = { draft: 1, in_review: 0, published: 2, paused: 0 }

  it('asks for no counts while the editor collapses the navigation', async () => {
    const { api } = await render(makeCampaign(), { role: 'editor' })
    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeInTheDocument()
    expect(countRequests(api)).toHaveLength(0)
  })

  it('marks the counts out of date after an action without a request, and not after saving the content', async () => {
    const { api, runtime, user } = await render(makeCampaign(), { role: 'editor' })
    keepCounts(runtime.queryClient, COUNTS)
    api.on('PUT', '/campaigns/:id', json(writeResponse(makeCampaign({ version: 4 }))))
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), '!')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Saved')).toBeInTheDocument()
    expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(1)
    expect(countsWanted(runtime.queryClient)).toBe(false)

    api.on(
      'POST',
      '/campaigns/:id/submit',
      json({
        campaign: makeCampaign({
          status: 'in_review',
          review: { ...REVIEW_BY_OTHER, submittedBy: TEST_OPERATOR_ID },
          version: 5,
        }),
      }),
    )
    await user.click(screen.getByRole('button', { name: 'Submit for review' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Submit for review?' })
    await user.click(within(dialog).getByRole('button', { name: 'Submit for review' }))
    expect(await screen.findByText('Submitted for review.')).toBeInTheDocument()
    expect(countsWanted(runtime.queryClient)).toBe(true)
    expect(runtime.queryClient.getQueryData(['campaigns', 'counts'])).toEqual(COUNTS)
    expect(countRequests(api)).toHaveLength(0)
  })

  it('marks the counts out of date after duplicating', async () => {
    const { api, runtime, user } = await render(makeCampaign({ status: 'published' }), { role: 'publisher' })
    keepCounts(runtime.queryClient, COUNTS)
    const copy = makeCampaign({ id: 'cmp_01j9k2m3n4p5q6r7s8t9v0w1y9', name: 'Copy', version: 1 })
    api.on('POST', '/campaigns/:id/duplicate', json(writeResponse(copy)))
    await chooseFromMenu(user, 'Duplicate')
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }))
    await waitFor(() => {
      expect(countsWanted(runtime.queryClient)).toBe(true)
    })
    expect(countRequests(api)).toHaveLength(0)
  })

  it('marks the counts out of date when an action is refused because the campaign changed', async () => {
    const { api, runtime, user } = await render(makeCampaign({ status: 'published' }))
    keepCounts(runtime.queryClient, COUNTS)
    api.once('POST', '/campaigns/:id/pause', apiError(409, 'version_conflict'))
    api.on('GET', '/campaigns/:id', json({ campaign: makeCampaign({ status: 'paused', version: 5 }) }))
    await user.click(screen.getByRole('button', { name: 'Pause' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(countsWanted(runtime.queryClient)).toBe(true)
    })
    expect(countRequests(api)).toHaveLength(0)
  })
})
