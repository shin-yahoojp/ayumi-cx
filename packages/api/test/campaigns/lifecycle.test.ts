import { definitionHash } from '@ayumi-cx/core'
import type { Campaign } from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { TransientStoreError } from '../../src/kernel/ports/document-store.js'
import { addOperator, readJson, segmentRule, variantInput } from '../support/campaigns.js'
import type { TestApplication } from '../support/index.js'
import {
  act,
  actOk,
  auditActions,
  auditEntries,
  createDraft,
  createSegment,
  expectError,
  liveCampaignIds,
  setup,
  update,
} from './helpers.js'

let test: TestApplication

afterEach(async () => {
  await test.close()
})

describe('lifecycle with approval required', () => {
  it('submits, approves, pauses, resumes with an equal hash and archives', async () => {
    test = await setup('required')
    const editor = await addOperator(test, 'editor')
    const reviewer = await addOperator(test, 'publisher')
    await addOperator(test, 'publisher')
    const draft = await createDraft(editor)

    const submitted = await actOk(editor, draft, 'submit')
    expect(submitted.status).toBe('in_review')
    expect(submitted.review?.submittedBy).toBe(editor.id)
    expect(await liveCampaignIds(test)).toEqual([])

    const published = await actOk(reviewer, submitted, 'approve')
    expect(published.status).toBe('published')
    expect(published.live?.approvedBy).toBe(reviewer.id)
    expect(published.live?.publishedBy).toBe(editor.id)
    expect(published.live?.solo).toBeUndefined()
    expect(published.editors).toEqual([])
    expect(published.revisions.map((revision) => revision.revision)).toEqual([1])
    expect(await liveCampaignIds(test)).toEqual([draft.id])

    const paused = await actOk(reviewer, published, 'pause')
    expect(paused.status).toBe('paused')
    expect(await liveCampaignIds(test)).toEqual([])

    const resumed = await actOk(reviewer, paused, 'publish')
    expect(resumed.status).toBe('published')
    expect(resumed.live).toEqual(published.live)
    expect(await liveCampaignIds(test)).toEqual([draft.id])

    const archived = await actOk(reviewer, resumed, 'archive')
    expect(archived.status).toBe('archived')
    expect(await liveCampaignIds(test)).toEqual([])
    await expectError(await act(reviewer, archived, 'publish'), 409, 'invalid_state')

    const entries = await auditEntries(test)
    expect(entries.map((entry) => `${entry.action}:${entry.outcome}`)).toEqual([
      'campaign.create:success',
      'campaign.submit:success',
      'campaign.approve:success',
      'campaign.pause:success',
      'campaign.publish:success',
      'campaign.archive:success',
    ])
    const approval = entries[2]
    expect(approval?.details?.solo).toBe(false)
    expect(approval?.details?.credentialsRelated).toBe(false)
    expect(approval?.actor.id).toBe(reviewer.id)
    expect(approval?.target).toEqual({ type: 'campaign', id: draft.id, label: draft.name })
  })

  it('refuses publish from draft and in_review, and a changed paused campaign, with approval_required', async () => {
    test = await setup('required')
    const publisher = await addOperator(test, 'publisher')
    const other = await addOperator(test, 'publisher')
    const draft = await createDraft(publisher)
    await expectError(await act(publisher, draft, 'publish'), 409, 'approval_required')
    const inReview = await actOk(publisher, draft, 'submit')
    await expectError(await act(publisher, inReview, 'publish'), 409, 'approval_required')
    const published = await actOk(other, inReview, 'approve')
    const paused = await actOk(other, published, 'pause')
    const changed = readJson<{ campaign: Campaign }>(
      await update(publisher, paused, { definition: { ...paused.definition, priority: 900 } }),
    )
    await expectError(await act(publisher, (await changed).campaign, 'publish'), 409, 'approval_required')
  })

  it('withdraws by the submitter or an approver and rejects with a note', async () => {
    test = await setup('required')
    const editor = await addOperator(test, 'editor')
    const otherEditor = await addOperator(test, 'editor')
    const reviewer = await addOperator(test, 'publisher')
    const draft = await createDraft(editor)
    const inReview = await actOk(editor, draft, 'submit')
    await expectError(await act(otherEditor, inReview, 'withdraw'), 403, 'forbidden')
    const withdrawn = await actOk(editor, inReview, 'withdraw')
    expect(withdrawn.status).toBe('draft')
    expect(withdrawn.review).toBeUndefined()

    const again = await actOk(editor, withdrawn, 'submit')
    const byReviewer = await actOk(reviewer, again, 'withdraw')
    expect(byReviewer.status).toBe('draft')

    const third = await actOk(editor, byReviewer, 'submit')
    await expectError(await act(reviewer, third, 'reject'), 400, 'validation_failed')
    const rejected = await actOk(reviewer, third, 'reject', { note: 'Please shorten the text' })
    expect(rejected.status).toBe('draft')
    expect(rejected.lastRejection).toMatchObject({ by: reviewer.id, note: 'Please shorten the text' })
    const denied = (await auditActions(test)).filter((action) => action.endsWith(':denied'))
    expect(denied).toEqual(['campaign.withdraw:denied'])
  })

  it('answers version_conflict for a stale version and invalid_state for other combinations', async () => {
    test = await setup('required')
    const editor = await addOperator(test, 'editor')
    const draft = await createDraft(editor)
    const submitted = await actOk(editor, draft, 'submit')
    await expectError(await act(editor, draft, 'withdraw'), 409, 'version_conflict')
    await expectError(await act(editor, submitted, 'submit'), 409, 'invalid_state')
    await expectError(await update(editor, draft), 409, 'version_conflict')
  })

  it('applies only name and description while in review and refuses a changed definition', async () => {
    test = await setup('required')
    const editor = await addOperator(test, 'editor')
    const draft = await createDraft(editor)
    const inReview = await actOk(editor, draft, 'submit')
    const renamed = await update(editor, inReview, { name: 'Renamed in review', description: 'Shorter copy' })
    expect(renamed.status).toBe(200)
    const body = await readJson<{ campaign: Campaign }>(renamed)
    expect(body.campaign.name).toBe('Renamed in review')
    expect(body.campaign.status).toBe('in_review')
    const changed = await update(editor, body.campaign, {
      definition: { ...body.campaign.definition, priority: 10 },
    })
    await expectError(changed, 409, 'invalid_state')
  })
})

describe('two-person rule', () => {
  it('refuses the submitter and every editor with self_approval', async () => {
    test = await setup('required')
    const author = await addOperator(test, 'publisher')
    const coEditor = await addOperator(test, 'publisher')
    const submitter = await addOperator(test, 'editor')
    const outsider = await addOperator(test, 'publisher')
    const draft = await createDraft(author)
    const edited = (
      await readJson<{ campaign: Campaign }>(
        await update(coEditor, draft, { definition: { ...draft.definition, priority: 700 } }),
      )
    ).campaign
    expect(edited.editors).toEqual([author.id, coEditor.id])
    const inReview = await actOk(submitter, edited, 'submit')
    await expectError(await act(author, inReview, 'approve'), 409, 'self_approval')
    await expectError(await act(coEditor, inReview, 'approve'), 409, 'self_approval')
    const approved = await actOk(outsider, inReview, 'approve')
    expect(approved.status).toBe('published')

    const ownDraft = await createDraft(outsider)
    const ownReview = await actOk(outsider, ownDraft, 'submit')
    await expectError(await act(outsider, ownReview, 'approve'), 409, 'self_approval')
  })

  it('answers review_outdated after a segment change and after an edit of the stored working copy', async () => {
    test = await setup('required')
    const editor = await addOperator(test, 'editor')
    const reviewer = await addOperator(test, 'publisher')
    await addOperator(test, 'publisher')
    const segment = await createSegment(editor)
    const draft = await createDraft(editor, {
      targeting: {
        platforms: ['web'],
        audience: 'all',
        segments: { include: [segment.id], includeMode: 'any', exclude: [] },
        pages: { include: [], exclude: [] },
        screens: { include: [], exclude: [] },
      },
    })
    const inReview = await actOk(editor, draft, 'submit')
    const changed = await editor.http.put(`/v1/admin/segments/${segment.id}`, {
      name: segment.name,
      rule: segmentRule([{ kind: 'session_count', operator: 'gte', value: 5 }]),
      version: segment.version,
    })
    expect(changed.status).toBe(200)
    await expectError(await act(reviewer, inReview, 'approve'), 409, 'review_outdated')

    const second = await createDraft(editor, {}, 'Second campaign')
    const secondReview = await actOk(editor, second, 'submit')
    const loaded = await test.deps.repositories.campaigns.get(second.id)
    if (loaded === null) throw new Error('missing campaign')
    const edited: Campaign = {
      ...loaded.campaign,
      definition: { ...loaded.campaign.definition, priority: 42 },
    }
    await test.deps.repositories.campaigns.commit(loaded, edited, [])
    const stale = { ...secondReview, version: secondReview.version + 1 }
    await expectError(await act(reviewer, stale, 'approve'), 409, 'review_outdated')
  })

  it('records credentialsRelated when the approver credentials were issued by the submitter', async () => {
    test = await setup('required')
    const submitter = await addOperator(test, 'editor')
    const approver = await addOperator(test, 'publisher', { credentialsIssuedBy: submitter.id })
    await addOperator(test, 'publisher')
    const inReview = await actOk(submitter, await createDraft(submitter), 'submit')
    await actOk(approver, inReview, 'approve')
    const entry = (await auditEntries(test)).find((item) => item.action === 'campaign.approve')
    expect(entry?.details?.credentialsRelated).toBe(true)
  })
})

describe('single-approver rule', () => {
  it('lets the only approver approve their own submission after recent authentication', async () => {
    test = await setup('required')
    const solo = await addOperator(test, 'publisher')
    await addOperator(test, 'publisher', { status: 'disabled' })
    const inReview = await actOk(solo, await createDraft(solo), 'submit')
    const approved = await actOk(solo, inReview, 'approve')
    expect(approved.live?.solo).toBe(true)
    const entry = (await auditEntries(test)).find((item) => item.action === 'campaign.approve')
    expect(entry?.details?.solo).toBe(true)
  })

  it('requires recent authentication for a solo approval', async () => {
    test = await setup('required')
    const solo = await addOperator(test, 'publisher', { authenticatedAt: 0 })
    test.clock.advance(11 * 60 * 1000)
    const inReview = await actOk(solo, await createDraft(solo), 'submit')
    await expectError(await act(solo, inReview, 'approve'), 403, 'reauth_required')
    expect((await auditActions(test)).at(-1)).toBe('campaign.approve:denied')
    expect((await test.deps.repositories.campaigns.get(inReview.id))?.campaign.status).toBe('in_review')
  })
})

describe('lifecycle with approval off', () => {
  it('publishes drafts directly and refuses submit', async () => {
    test = await setup('off')
    const publisher = await addOperator(test, 'publisher')
    const draft = await createDraft(publisher)
    await expectError(await act(publisher, draft, 'submit'), 409, 'invalid_state')
    const published = await actOk(publisher, draft, 'publish')
    expect(published.live?.approvedBy).toBeUndefined()
    expect(published.live?.publishedBy).toBe(publisher.id)
    const paused = await actOk(publisher, published, 'pause')
    const edited = (
      await readJson<{ campaign: Campaign }>(
        await update(publisher, paused, { definition: { ...paused.definition, priority: 800 } }),
      )
    ).campaign
    const republished = await actOk(publisher, edited, 'publish')
    expect(republished.live?.definitionHash).toBe(edited.definitionHash)
    expect(republished.revisions).toHaveLength(1)
  })

  it('starts a new experiment revision when the signature changes', async () => {
    test = await setup('off')
    const publisher = await addOperator(test, 'publisher')
    const published = await actOk(publisher, await createDraft(publisher), 'publish')
    const paused = await actOk(publisher, published, 'pause')
    const variant = paused.definition.variants[0]
    if (variant === undefined) throw new Error('missing variant')
    const edited = (
      await readJson<{ campaign: Campaign }>(
        await update(publisher, paused, {
          definition: { ...paused.definition, variants: [{ ...variant, allocation: 9000 }] },
        }),
      )
    ).campaign
    const republished = await actOk(publisher, edited, 'publish')
    expect(republished.live?.experimentRevision).toBe(2)
    expect(republished.revisions[0]?.endedAt).toBeDefined()
  })
})

describe('permissions', () => {
  it('checks the permission of every action', async () => {
    test = await setup('required')
    const viewer = await addOperator(test, 'viewer')
    const editor = await addOperator(test, 'editor')
    const admin = await addOperator(test, 'admin')
    const draft = await createDraft(editor)
    for (const action of ['submit', 'approve', 'reject', 'publish', 'pause', 'archive']) {
      await expectError(await act(viewer, draft, action, { note: 'x' }), 403, 'forbidden')
    }
    for (const action of ['approve', 'reject', 'publish', 'pause', 'archive']) {
      await expectError(await act(editor, draft, action, { note: 'x' }), 403, 'forbidden')
      await expectError(await act(admin, draft, action, { note: 'x' }), 403, 'forbidden')
    }
    await expectError(await act(admin, draft, 'submit'), 403, 'forbidden')
    await expectError(await update(viewer, draft), 403, 'forbidden')
    await expectError(await update(admin, draft), 403, 'forbidden')
    const anonymous = await test.anonymous().post(`/v1/admin/campaigns/${draft.id}/submit`, { version: 1 })
    await expectError(anonymous, 401, 'unauthenticated')
    await expectError(await act(editor, draft, 'submit', { extra: true }), 400, 'validation_failed')
  })
})

describe('publication checks', () => {
  it('blocks submit and publish of web-only rules on app platforms with validation_failed', async () => {
    test = await setup('off')
    const publisher = await addOperator(test, 'publisher')
    const scroll = await createDraft(publisher, {
      trigger: { type: 'scroll', percent: 50 },
      targeting: {
        platforms: ['web', 'ios'],
        audience: 'all',
        segments: { include: [], includeMode: 'any', exclude: [] },
        pages: { include: [], exclude: [] },
        screens: { include: [], exclude: [] },
      },
    })
    const body = await expectError(await act(publisher, scroll, 'publish'), 400, 'validation_failed')
    expect(body.error.details?.some((detail) => detail.path === 'definition.trigger')).toBe(true)
    const relative = await createDraft(publisher, {
      targeting: {
        platforms: ['android'],
        audience: 'all',
        segments: { include: [], includeMode: 'any', exclude: [] },
        pages: { include: [], exclude: [] },
        screens: { include: [], exclude: [] },
      },
      variants: [variantInput({ html: '<a href="/sale">Sale</a>' })],
    })
    await expectError(await act(publisher, relative, 'publish'), 400, 'validation_failed')
  })

  it('blocks submit and approve in required mode and refuses template problems on save', async () => {
    test = await setup('required')
    const editor = await addOperator(test, 'editor')
    const reviewer = await addOperator(test, 'publisher')
    const appScroll = {
      trigger: { type: 'scroll' as const, percent: 30 },
      targeting: {
        platforms: ['ios' as const],
        audience: 'all' as const,
        segments: { include: [], includeMode: 'any' as const, exclude: [] },
        pages: { include: [], exclude: [] },
        screens: { include: [], exclude: [] },
      },
    }
    const draft = await createDraft(editor, appScroll)
    await expectError(await act(editor, draft, 'submit'), 400, 'validation_failed')

    const fine = await createDraft(editor, {}, 'Fine campaign')
    const inReview = await actOk(editor, fine, 'submit')
    const loaded = await test.deps.repositories.campaigns.get(fine.id)
    if (loaded === null) throw new Error('missing campaign')
    const definition = { ...loaded.campaign.definition, ...appScroll }
    const hash = await definitionHash(definition, {})
    const review = loaded.campaign.review
    if (review === undefined) throw new Error('missing review')
    await test.deps.repositories.campaigns.commit(
      loaded,
      { ...loaded.campaign, definition, definitionHash: hash, review: { ...review, definitionHash: hash } },
      [],
    )
    await expectError(
      await act(reviewer, { ...inReview, version: inReview.version + 1 }, 'approve'),
      400,
      'validation_failed',
    )

    const broken = await editor.http.post('/v1/admin/campaigns', {
      name: 'Broken template',
      definition: { ...fine.definition, variants: [variantInput({ html: '<p>{{ profile.name </p>' })] },
    })
    await expectError(broken, 400, 'validation_failed')
    const inHref = await editor.http.post('/v1/admin/campaigns', {
      name: 'Variable in link',
      definition: {
        ...fine.definition,
        variants: [variantInput({ html: '<a href="https://example.com/{{ profile.plan }}">x</a>' })],
      },
    })
    await expectError(inHref, 400, 'validation_failed')
  })

  it('refuses a publication that would make the live set reference more than 40 event keys', async () => {
    test = await setup('off')
    const publisher = await addOperator(test, 'publisher')
    const children = Array.from({ length: 41 }, (_, index) => ({
      kind: 'event_count' as const,
      event: { type: 'custom' as const, name: `signal_${String(index)}` },
      operator: 'gte' as const,
      value: 0,
    }))
    const draft = await createDraft(publisher, {
      targeting: {
        platforms: ['web'],
        audience: 'all',
        segments: { include: [], includeMode: 'any', exclude: [] },
        pages: { include: [], exclude: [] },
        screens: { include: [], exclude: [] },
        rule: { kind: 'group', op: 'or', children },
      },
    })
    await expectError(await act(publisher, draft, 'publish'), 409, 'limit_exceeded')
    expect(await liveCampaignIds(test)).toEqual([])
    const names = await test.deps.repositories.eventNames.list()
    expect(names.filter((name) => name.source === 'referenced')).toHaveLength(41)
  })
})

describe('publication freezes the snapshot', () => {
  it('keeps delivering the published content and segment rules after edits', async () => {
    test = await setup('off')
    const publisher = await addOperator(test, 'publisher')
    const segment = await createSegment(publisher)
    const draft = await createDraft(publisher, {
      targeting: {
        platforms: ['web'],
        audience: 'all',
        segments: { include: [segment.id], includeMode: 'any', exclude: [] },
        pages: { include: [], exclude: [] },
        screens: { include: [], exclude: [] },
      },
      variants: [variantInput({ html: '<p>First text</p>' })],
    })
    const published = await actOk(publisher, draft, 'publish')
    const beforeEdit = (await test.deps.liveSet.get()).campaigns[0]
    expect(beforeEdit?.definition.variants[0]?.content.html).toBe('<p>First text</p>')

    const rule = segmentRule([{ kind: 'session_count', operator: 'gte', value: 9 }])
    const segmentUpdate = await publisher.http.put(`/v1/admin/segments/${segment.id}`, {
      name: segment.name,
      rule,
      version: segment.version,
    })
    expect(segmentUpdate.status).toBe(200)
    test.deps.liveSet.invalidate()
    const afterSegment = (await test.deps.liveSet.get()).campaigns[0]
    expect(afterSegment?.segments[segment.id]).toEqual(segment.rule)

    const paused = await actOk(publisher, published, 'pause')
    const variant = paused.definition.variants[0]
    if (variant === undefined) throw new Error('missing variant')
    const edited = await update(publisher, paused, {
      definition: {
        ...paused.definition,
        variants: [{ ...variant, content: { ...variant.content, html: '<p>Second text</p>' } }],
      },
    })
    expect(edited.status).toBe(200)
    test.deps.liveSet.invalidate()
    const afterEdit = (await test.deps.liveSet.get()).campaigns[0]
    expect(afterEdit?.status).toBe('paused')
    expect(afterEdit?.definition.variants[0]?.content.html).toBe('<p>First text</p>')

    const read = await readJson<{ campaign: Campaign }>(
      await publisher.http.get(`/v1/admin/campaigns/${draft.id}`),
    )
    expect(read.campaign.warnings).toEqual([{ code: 'segment_changed', detail: segment.id }])
    const live = await readJson<{ segments: Record<string, unknown> }>(
      await publisher.http.get(`/v1/admin/campaigns/${draft.id}/live`),
    )
    expect(live.segments[segment.id]).toEqual(segment.rule)
  })
})

describe('archive interrupted at each step', () => {
  const steps = [
    { name: 'commit of the record', operation: 'put' as const, pk: 'CAMPAIGN', committed: false },
    { name: 'removal of the live entry', operation: 'delete' as const, pk: 'LIVE', committed: true },
    { name: 'copy to the archive', operation: 'put' as const, pk: 'CAMPAIGN_ARCHIVE', committed: true },
    {
      name: 'removal from the active partition',
      operation: 'delete' as const,
      pk: 'CAMPAIGN',
      committed: true,
    },
  ]

  for (const step of steps) {
    it(`completes after a failure at the ${step.name}`, async () => {
      test = await setup('off')
      const publisher = await addOperator(test, 'publisher')
      const published = await actOk(publisher, await createDraft(publisher), 'publish')
      expect(await liveCampaignIds(test)).toEqual([published.id])
      test.store.failNext(step.operation, {
        error: new TransientStoreError(),
        when: (call) => call.pk === step.pk,
      })
      const response = await act(publisher, published, 'archive')
      await expectError(response, 503, 'unavailable')
      const outcomes = (await auditActions(test)).slice(-2)
      expect(outcomes).toEqual(
        step.committed
          ? ['campaign.publish:success', 'campaign.archive:success']
          : ['campaign.archive:success', 'campaign.archive:failure'],
      )
      const read = await readJson<{ campaign: Campaign }>(
        await publisher.http.get(`/v1/admin/campaigns/${published.id}`),
      )
      if (!step.committed) {
        expect(read.campaign.status).toBe('published')
        await actOk(publisher, read.campaign, 'archive')
      } else {
        expect(read.campaign.status).toBe('archived')
      }
      expect(await test.store.get('CAMPAIGN', published.id)).toBeNull()
      expect(await test.store.get('LIVE', published.id)).toBeNull()
      expect(await test.store.get('CAMPAIGN_ARCHIVE', published.id)).not.toBeNull()
      test.deps.liveSet.invalidate()
      expect(await liveCampaignIds(test)).toEqual([])
      const archivedList = await readJson<{ items: { id: string }[] }>(
        await publisher.http.get('/v1/admin/campaigns', { query: { status: 'archived' } }),
      )
      expect(archivedList.items.map((item) => item.id)).toEqual([published.id])
    })
  }
})
