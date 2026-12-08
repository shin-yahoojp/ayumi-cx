import type { Campaign, CampaignSummary, Page, SanitizationReport } from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { formatTimestamp } from '@ayumi-cx/core'
import { createId } from '../../src/kernel/ports/random.js'
import { MAX_ACTIVE_CAMPAIGNS } from '../../src/storage/campaigns.js'
import { addOperator, campaignInput, readJson, variantInput } from '../support/campaigns.js'
import { actOk, createDraft, createSegment, expectError, setup, update } from './helpers.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication } from '../support/index.js'

type ListWithCounts = Page<CampaignSummary> & {
  counts?: Record<Exclude<Campaign['status'], 'archived'>, number>
}

interface WriteResponse {
  campaign: Campaign
  sanitization: SanitizationReport[]
}

let test: TestApplication

afterEach(async () => {
  await test.close()
})

async function auditActions(): Promise<string[]> {
  const page = await test.deps.auditLog.list({}, { limit: 100 })
  return page.items.map((entry) => `${entry.action}:${entry.outcome}`)
}

describe('campaign create, read, list and update', () => {
  it('creates a draft, stores the sanitized content and returns the removal report', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    const hostile = '<p onclick="steal()">Hi<script>alert(1)</script><a href="javascript:x()">go</a></p>'
    const response = await editor.http.post(
      '/v1/admin/campaigns',
      campaignInput({ definition: { variants: [variantInput({ html: hostile })] } }),
    )
    expect(response.status).toBe(201)
    const body = await readJson<WriteResponse>(response)
    expect(body.campaign.status).toBe('draft')
    expect(body.campaign.editors).toEqual([editor.id])
    expect(body.campaign.version).toBe(1)
    const html = body.campaign.definition.variants[0]?.content.html ?? ''
    expect(html).not.toMatch(/script|onclick|javascript/i)
    expect(body.sanitization.length).toBeGreaterThan(0)
    expect(body.sanitization[0]?.field).toBe('html')
    const stored = await test.deps.repositories.campaigns.get(body.campaign.id)
    expect(stored?.campaign.definition.variants[0]?.content.html).toBe(html)
    expect(await auditActions()).toEqual(['campaign.create:success'])
  })

  it('re-saving sanitized content reports nothing and changes nothing', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    const hostile = '<p onclick="x()">Hi<style>p{}</style></p>'
    const created = await readJson<WriteResponse>(
      await editor.http.post(
        '/v1/admin/campaigns',
        campaignInput({ definition: { variants: [variantInput({ html: hostile })] } }),
      ),
    )
    const variant = created.campaign.definition.variants[0]
    if (variant === undefined) throw new Error('missing variant')
    const again = await editor.http.put(`/v1/admin/campaigns/${created.campaign.id}`, {
      name: created.campaign.name,
      definition: { ...created.campaign.definition, variants: [variant] },
      version: created.campaign.version,
    })
    expect(again.status).toBe(200)
    const body = await readJson<WriteResponse>(again)
    expect(body.sanitization).toEqual([])
    expect(body.campaign.definitionHash).toBe(created.campaign.definitionHash)
    expect(body.campaign.definition.variants[0]?.content.html).toBe(variant.content.html)
  })

  it('lists newest first with status and name filters', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    await editor.http.post('/v1/admin/campaigns', campaignInput({ name: 'Alpha Offer' }))
    test.clock.advance(1000)
    await editor.http.post('/v1/admin/campaigns', campaignInput({ name: 'Beta notice' }))
    const all = await readJson<Page<CampaignSummary>>(await editor.http.get('/v1/admin/campaigns'))
    expect(all.items.map((item) => item.name)).toEqual(['Beta notice', 'Alpha Offer'])
    expect(all.nextCursor).toBeNull()
    expect(all.items[0]?.holdout).toBe(5000)
    const filtered = await readJson<Page<CampaignSummary>>(
      await editor.http.get('/v1/admin/campaigns', { query: { q: 'alpha OFFER' } }),
    )
    expect(filtered.items.map((item) => item.name)).toEqual(['Alpha Offer'])
    const archived = await readJson<Page<CampaignSummary>>(
      await editor.http.get('/v1/admin/campaigns', { query: { status: 'archived' } }),
    )
    expect(archived.items).toEqual([])
  })

  it('reports where the first enabled variant appears, or null when none is enabled', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    const withFirstDisabled = campaignInput({
      name: 'Banner',
      definition: {
        variants: [
          variantInput({ name: 'A', allocation: 2500, enabled: false, position: 'top' }),
          variantInput({ name: 'B', allocation: 2500, position: 'bottom-right' }),
          variantInput({ name: 'C', allocation: 2500, position: 'top-left' }),
        ],
      },
    })
    const noneEnabled = campaignInput({
      name: 'Silent',
      definition: { variants: [variantInput({ enabled: false, position: 'top' })] },
    })
    for (const input of [withFirstDisabled, noneEnabled]) {
      expect((await editor.http.post('/v1/admin/campaigns', input)).status).toBe(201)
      test.clock.advance(1000)
    }
    const list = await readJson<Page<CampaignSummary>>(await editor.http.get('/v1/admin/campaigns'))
    expect(list.items.map((item) => [item.name, item.position])).toEqual([
      ['Silent', null],
      ['Banner', 'bottom-right'],
    ])
  })

  it('gives counts only on request and without a cursor, whatever status and q say', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    for (const name of ['Alpha', 'Beta', 'Gamma']) {
      await editor.http.post('/v1/admin/campaigns', campaignInput({ name }))
      test.clock.advance(1000)
    }
    const expected = { draft: 3, in_review: 0, published: 0, paused: 0 }
    const read = async (query: Record<string, string>): Promise<ListWithCounts> =>
      readJson<ListWithCounts>(await editor.http.get('/v1/admin/campaigns', { query }))
    expect('counts' in (await read({}))).toBe(false)
    expect('counts' in (await read({ counts: 'false' }))).toBe(false)
    expect((await read({ counts: 'true' })).counts).toEqual(expected)
    expect((await read({ q: 'alpha', counts: 'true' })).counts).toEqual(expected)
    expect((await read({ status: 'published', counts: 'true' })).counts).toEqual(expected)
    const archived = await read({ status: 'archived', q: 'zzz', counts: 'true' })
    expect(archived.items).toEqual([])
    expect(archived.counts).toEqual(expected)
    const first = await read({ limit: '2', counts: 'true' })
    expect(first.items).toHaveLength(2)
    expect(first.counts).toEqual(expected)
    const second = await read({ limit: '2', cursor: first.nextCursor ?? '', counts: 'true' })
    expect(second.items).toHaveLength(1)
    expect('counts' in second).toBe(false)
    await expectError(
      await editor.http.get('/v1/admin/campaigns', { query: { counts: 'yes' } }),
      400,
      'validation_failed',
    )
  })

  it('reads neither the archive nor more than the listing unless counts are asked for', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    const publisher = await addOperator(test, 'publisher')
    for (const name of ['Alpha', 'Beta', 'Gamma']) {
      const draft = await createDraft(editor, {}, name)
      if (name === 'Gamma') await actOk(publisher, draft, 'archive')
      test.clock.advance(1000)
    }
    const partitionsRead = async (query: Record<string, string>): Promise<string[]> => {
      test.store.resetCalls()
      expect((await editor.http.get('/v1/admin/campaigns', { query })).status).toBe(200)
      const reads = test.store.calls.filter((call) => call.operation === 'query')
      return reads.map((call) => (call.pk ?? '').split('#')[0] ?? '')
    }
    expect(await partitionsRead({ limit: '1' })).toEqual(['CAMPAIGN', 'LIVE'])
    expect(await partitionsRead({ limit: '1', counts: 'true' })).toEqual(['CAMPAIGN', 'LIVE', 'CAMPAIGN'])
    expect(await partitionsRead({ status: 'archived', counts: 'true' })).toEqual([
      'CAMPAIGN_ARCHIVE',
      'CAMPAIGN',
    ])
  })

  it('refuses a list to an operator without campaign:read and an invalid status or cursor', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    const segmentsOnly = test.apiKey(test.addApiKey({ scopes: ['segment:read'], createdBy: editor.id }))
    await expectError(await segmentsOnly.get('/v1/admin/campaigns'), 403, 'forbidden')
    await expectError(
      await editor.http.get('/v1/admin/campaigns', { query: { status: 'live' } }),
      400,
      'validation_failed',
    )
    await expectError(
      await editor.http.get('/v1/admin/campaigns', { query: { cursor: 'bogus' } }),
      400,
      'validation_failed',
    )
  })

  it('refuses invalid input before and after sanitizing, oversized bodies and unknown variants', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    await expectError(
      await editor.http.post('/v1/admin/campaigns', { ...campaignInput(), surprise: 1 }),
      400,
      'validation_failed',
    )
    await expectError(
      await editor.http.post('/v1/admin/campaigns', campaignInput({ name: '' })),
      400,
      'validation_failed',
    )
    const raw = campaignInput({ definition: { variants: [variantInput({ html: 'a'.repeat(262_145) })] } })
    await expectError(await editor.http.post('/v1/admin/campaigns', raw), 400, 'validation_failed')
    const grown = campaignInput({
      definition: { variants: [variantInput({ html: `<p>${'&amp;'.repeat(14_000)}</p>` })] },
    })
    const tooLarge = await expectError(
      await editor.http.post('/v1/admin/campaigns', grown),
      400,
      'validation_failed',
    )
    expect(tooLarge.error.details?.[0]?.path).toBe('definition.variants.0.content.html')
    const huge = JSON.stringify({ ...campaignInput(), description: 'x'.repeat(4_200_000) })
    await expectError(await editor.http.post('/v1/admin/campaigns', huge), 413, 'payload_too_large')
    const modal = campaignInput({
      definition: {
        variants: [
          {
            ...variantInput(),
            content: {
              ...variantInput().content,
              layout: { position: 'center', backdrop: true, dismissOnBackdrop: false, closeButton: false },
            },
          },
        ],
      },
    })
    await expectError(await editor.http.post('/v1/admin/campaigns', modal), 400, 'validation_failed')

    const draft = await createDraft(editor)
    const foreign = await update(editor, draft, {
      definition: {
        ...draft.definition,
        variants: draft.definition.variants.map((variant) => ({
          ...variant,
          id: 'var_01bbbbbbbbbbbbbbbbbbbbbbbb',
        })),
      },
    })
    await expectError(foreign, 400, 'validation_failed')
    expect((await test.deps.auditLog.list({}, { limit: 10 })).items).toHaveLength(1)
  })

  it('checks authentication, permissions and API key scopes', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    const viewer = await addOperator(test, 'viewer')
    const admin = await addOperator(test, 'admin')
    await expectError(
      await test.anonymous().post('/v1/admin/campaigns', campaignInput()),
      401,
      'unauthenticated',
    )
    await expectError(await test.anonymous().get('/v1/admin/campaigns'), 401, 'unauthenticated')
    await expectError(await viewer.http.post('/v1/admin/campaigns', campaignInput()), 403, 'forbidden')
    await expectError(await admin.http.post('/v1/admin/campaigns', campaignInput()), 403, 'forbidden')
    const draft = await createDraft(editor)
    await expectError(await viewer.http.post(`/v1/admin/campaigns/${draft.id}/duplicate`), 403, 'forbidden')
    expect((await viewer.http.get(`/v1/admin/campaigns/${draft.id}`)).status).toBe(200)

    const reader = test.apiKey(test.addApiKey({ scopes: ['campaign:read'], createdBy: editor.id }))
    expect((await reader.get(`/v1/admin/campaigns/${draft.id}`)).status).toBe(200)
    expect((await reader.get('/v1/admin/campaigns')).status).toBe(200)
    const writer = test.apiKey(test.addApiKey({ scopes: ['campaign:read', 'segment:read'] }))
    expect([401, 403]).toContain((await writer.post('/v1/admin/campaigns', campaignInput())).status)
    const segmentsOnly = test.apiKey(test.addApiKey({ scopes: ['segment:read'] }))
    expect((await segmentsOnly.get('/v1/admin/campaigns')).status).toBe(403)
    expect((await segmentsOnly.get('/v1/admin/segments')).status).toBe(200)
  })

  it('answers 404 for unknown campaigns and for the live snapshot of a draft', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    const unknown = createId('cmp', test.clock, test.random)
    await expectError(await editor.http.get(`/v1/admin/campaigns/${unknown}`), 404, 'not_found')
    await expectError(await editor.http.get('/v1/admin/campaigns/not-an-id'), 400, 'validation_failed')
    const draft = await createDraft(editor)
    await expectError(await editor.http.get(`/v1/admin/campaigns/${draft.id}/live`), 404, 'not_found')
  })

  it('computes segment_missing and content_resanitized warnings on read', async () => {
    test = await setup('off')
    const publisher = await addOperator(test, 'publisher')
    const missing = createId('seg', test.clock, test.random)
    const draft = await createDraft(publisher, {
      targeting: {
        platforms: ['web'],
        audience: 'all',
        segments: { include: [missing], includeMode: 'any', exclude: [] },
        pages: { include: [], exclude: [] },
        screens: { include: [], exclude: [] },
      },
    })
    expect(draft.warnings).toEqual([{ code: 'segment_missing', detail: missing }])
    await expectError(
      await publisher.http.post(`/v1/admin/campaigns/${draft.id}/publish`, { version: draft.version }),
      400,
      'validation_failed',
    )
    const loaded = await test.deps.repositories.campaigns.get(draft.id)
    if (loaded === null) throw new Error('missing campaign')
    await test.deps.repositories.campaigns.commit(
      loaded,
      { ...loaded.campaign, sanitizer: { policyVersion: 1, configHash: '0'.repeat(64) } },
      [],
    )
    const read = await readJson<{ campaign: Campaign }>(
      await publisher.http.get(`/v1/admin/campaigns/${draft.id}`),
    )
    expect(read.campaign.warnings).toEqual([
      { code: 'segment_missing', detail: missing },
      { code: 'content_resanitized', detail: 'working' },
    ])
    const segment = await createSegment(publisher)
    const fixed = await update(publisher, read.campaign, {
      definition: {
        ...read.campaign.definition,
        targeting: {
          ...read.campaign.definition.targeting,
          segments: { include: [segment.id], includeMode: 'any', exclude: [] },
        },
      },
    })
    const fixedBody = await fixed.text()
    expect(fixed.status, fixedBody).toBe(200)
    expect((JSON.parse(fixedBody) as { campaign: Campaign }).campaign.warnings).toEqual([])
  })

  it('duplicates a campaign into a new sanitized draft', async () => {
    test = await setup('off')
    const publisher = await addOperator(test, 'publisher')
    const editor = await addOperator(test, 'editor')
    const published = await actOk(publisher, await createDraft(publisher), 'publish')
    const response = await editor.http.post(`/v1/admin/campaigns/${published.id}/duplicate`)
    expect(response.status).toBe(201)
    const body = await readJson<WriteResponse>(response)
    expect(body.campaign.id).not.toBe(published.id)
    expect(body.campaign.name).toBe('Spring welcome (copy)')
    expect(body.campaign.status).toBe('draft')
    expect(body.campaign.editors).toEqual([editor.id])
    expect(body.campaign.live).toBeUndefined()
    expect(body.campaign.definition.variants[0]?.id).not.toBe(published.definition.variants[0]?.id)
    expect(body.campaign.definition.variants[0]?.content).toEqual(published.definition.variants[0]?.content)
    expect((await auditActions())[0]).toBe('campaign.duplicate:success')
  })

  it('enforces the limit of 500 non-archived campaigns', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    const template = await createDraft(editor)
    for (let index = 1; index < MAX_ACTIVE_CAMPAIGNS; index += 1) {
      const now = formatTimestamp(test.clock.now())
      await test.deps.repositories.campaigns.create({
        ...template,
        id: createId('cmp', test.clock, test.random),
        createdAt: now,
        updatedAt: now,
      })
    }
    await expectError(await editor.http.post('/v1/admin/campaigns', campaignInput()), 409, 'limit_exceeded')
    expect((await auditActions())[0]).toBe('campaign.create:failure')
    await expectError(
      await editor.http.post(`/v1/admin/campaigns/${template.id}/duplicate`),
      409,
      'limit_exceeded',
    )
  })

  it('refuses the change with 503 when the audit entry cannot be written', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    test.store.failNext('put', { times: 10, when: (call) => call.pk?.startsWith('AUDIT#') === true })
    await expectError(await editor.http.post('/v1/admin/campaigns', campaignInput()), 503, 'unavailable')
    test.store.clearFailures()
    expect(await test.deps.repositories.campaigns.listAll({ archived: false })).toEqual([])
  })

  it('SEC-73: registers referenced event names only after the audit entry was written', async () => {
    test = await createTestApplication()
    const editor = await addOperator(test, 'editor')
    const input = campaignInput({ definition: { trigger: { type: 'event', name: 'basket_viewed' } } })
    test.store.failNext('put', { times: 10, when: (call) => call.pk?.startsWith('AUDIT#') === true })
    await expectError(await editor.http.post('/v1/admin/campaigns', input), 503, 'unavailable')
    test.store.clearFailures()
    const names = await test.deps.repositories.eventNames.list()
    expect(names.map((name) => name.name)).not.toContain('basket_viewed')
    expect((await editor.http.post('/v1/admin/campaigns', input)).status).toBe(201)
    const registered = await test.deps.repositories.eventNames.list()
    expect(registered.find((name) => name.name === 'basket_viewed')?.source).toBe('referenced')
  })
})
