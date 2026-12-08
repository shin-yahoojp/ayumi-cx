import type { ImportBundle, ImportResult } from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { addOperator, definitionInput, readJson, segmentInput, variantInput } from '../support/campaigns.js'
import type { TestApplication } from '../support/index.js'
import { actOk, auditActions, createDraft, createSegment, expectError, setup } from './helpers.js'

let test: TestApplication

afterEach(async () => {
  await test.close()
})

function bundleOf(overrides: Partial<ImportBundle> = {}): ImportBundle {
  return {
    format: 'ayumi-import',
    version: 1,
    generatedAt: '2026-11-01T00:00:00.000Z',
    segments: [{ ref: 'returning', ...segmentInput('Returning visitors') }],
    campaigns: [
      {
        name: 'Imported welcome',
        definition: definitionInput({
          targeting: {
            platforms: ['web'],
            audience: 'all',
            segments: { include: ['returning'], includeMode: 'any', exclude: [] },
            pages: { include: [], exclude: [] },
            screens: { include: [], exclude: [] },
          },
          variants: [
            variantInput({ html: '<p onmouseover="x()">Hi<iframe src="https://example.org"></iframe></p>' }),
          ],
        }),
      },
    ],
    ...overrides,
  }
}

describe('import', () => {
  it('creates drafts and segments, re-sanitizes content and never publishes', async () => {
    test = await setup('off')
    const owner = await addOperator(test, 'owner')
    const response = await owner.http.post('/v1/admin/import', bundleOf())
    expect(response.status).toBe(200)
    const result = await readJson<ImportResult>(response)
    expect(result.dryRun).toBe(false)
    expect(result.segments).toMatchObject([{ ref: 'returning', action: 'create' }])
    const segmentId = result.segments[0]?.id ?? ''
    const campaignId = result.campaigns[0]?.id ?? ''
    expect(result.campaigns[0]?.problems).toEqual([])
    expect(result.campaigns[0]?.sanitization.length).toBeGreaterThan(0)
    const loaded = await test.deps.repositories.campaigns.get(campaignId)
    expect(loaded?.campaign.status).toBe('draft')
    expect(loaded?.campaign.definition.targeting.segments.include).toEqual([segmentId])
    const html = loaded?.campaign.definition.variants[0]?.content.html ?? ''
    expect(html).not.toMatch(/onmouseover|iframe/)
    expect(loaded?.campaign.editors).toEqual([owner.id])
    expect(await test.deps.repositories.campaigns.liveEntries()).toEqual([])
    expect(await auditActions(test)).toEqual([
      'campaign.import:success',
      'segment.create:success',
      'campaign.create:success',
    ])

    const again = await readJson<ImportResult>(await owner.http.post('/v1/admin/import', bundleOf()))
    expect(again.segments).toEqual([
      { ref: 'returning', name: 'Returning visitors', action: 'reuse', id: segmentId },
    ])
  })

  it('writes nothing in a dry run and reports problems per campaign', async () => {
    test = await setup()
    const owner = await addOperator(test, 'owner')
    const broken = {
      name: 'Broken one',
      definition: definitionInput({ variants: [variantInput({ html: '<p>{{ profile. }}</p>' })] }),
    }
    const bundle = bundleOf()
    const withProblem = { ...bundle, campaigns: [...bundle.campaigns, broken] }
    test.store.resetCalls()
    const dry = await owner.http.post('/v1/admin/import', withProblem, { query: { dryRun: 'true' } })
    expect(dry.status).toBe(200)
    const result = await readJson<ImportResult>(dry)
    expect(result.dryRun).toBe(true)
    expect(result.segments[0]?.id).toBeUndefined()
    expect(result.campaigns[1]?.problems.length).toBeGreaterThan(0)
    expect(test.store.writes()).toBe(0)

    const real = await readJson<ImportResult>(await owner.http.post('/v1/admin/import', withProblem))
    expect(real.campaigns[0]?.id).toBeDefined()
    expect(real.campaigns[1]?.id).toBeUndefined()
    expect((await test.deps.repositories.campaigns.listAll({ archived: false })).length).toBe(1)
  })

  it('refuses unknown fields, unknown references and missing permissions', async () => {
    test = await setup()
    const owner = await addOperator(test, 'owner')
    const editor = await addOperator(test, 'editor')
    const admin = await addOperator(test, 'admin')
    await expectError(
      await owner.http.post('/v1/admin/import', { ...bundleOf(), extra: true }),
      400,
      'validation_failed',
    )
    const campaign = bundleOf().campaigns[0]
    if (campaign === undefined) throw new Error('missing campaign')
    await expectError(
      await owner.http.post(
        '/v1/admin/import',
        bundleOf({ campaigns: [{ ...campaign, unknown: 1 } as typeof campaign] }),
      ),
      400,
      'validation_failed',
    )
    await expectError(
      await owner.http.post('/v1/admin/import', bundleOf({ segments: [] })),
      400,
      'validation_failed',
    )
    expect((await editor.http.post('/v1/admin/import', bundleOf())).status).toBe(200)
    await expectError(await admin.http.post('/v1/admin/import', bundleOf()), 403, 'forbidden')
    await expectError(await test.anonymous().post('/v1/admin/import', bundleOf()), 401, 'unauthenticated')
  })
})

describe('export', () => {
  it('exports working copies with their segments as an importable bundle', async () => {
    test = await setup('off')
    const owner = await addOperator(test, 'owner')
    const segment = await createSegment(owner)
    const first = await createDraft(owner, {
      targeting: {
        platforms: ['web'],
        audience: 'all',
        segments: { include: [segment.id], includeMode: 'any', exclude: [] },
        pages: { include: [], exclude: [] },
        screens: { include: [], exclude: [] },
      },
    })
    const second = await actOk(owner, await createDraft(owner, {}, 'Second'), 'publish')
    const response = await owner.http.post('/v1/admin/export', { campaignIds: [first.id, second.id] })
    expect(response.status).toBe(200)
    const bundle = await readJson<ImportBundle>(response)
    expect(bundle.format).toBe('ayumi-import')
    expect(bundle.segments.map((item) => item.ref)).toEqual([segment.id])
    expect(bundle.campaigns.map((item) => item.name)).toEqual(['Spring welcome', 'Second'])
    expect(bundle.campaigns[0]?.definition.variants[0]?.id).toBeUndefined()
    expect((await auditActions(test)).at(-1)).toBe('campaign.export:success')

    const imported = await readJson<ImportResult>(await owner.http.post('/v1/admin/import', bundle))
    expect(imported.segments[0]?.action).toBe('reuse')
    expect(imported.campaigns.every((item) => item.id !== undefined)).toBe(true)
  })

  it('answers limit_exceeded with the number of campaigns that fit when the bundle is over 4 MiB', async () => {
    test = await setup()
    const owner = await addOperator(test, 'owner')
    const big = '<p>' + 'a'.repeat(60_000) + '</p>'
    const variants = Array.from({ length: 5 }, (_, index) =>
      variantInput({ name: `V${String(index)}`, allocation: 1000, html: big }),
    )
    const ids: string[] = []
    for (let index = 0; index < 15; index += 1) {
      ids.push((await createDraft(owner, { variants }, `Large ${String(index)}`)).id)
    }
    const response = await owner.http.post('/v1/admin/export', { campaignIds: ids })
    const body = await expectError(response, 409, 'limit_exceeded')
    expect(body.error.details).toEqual([{ path: 'campaignIds', message: '13' }])
    expect((await auditActions(test)).at(-1)).toBe('campaign.export:failure')
    expect((await owner.http.post('/v1/admin/export', { campaignIds: ids.slice(0, 13) })).status).toBe(200)
  })

  it('refuses unknown campaigns, duplicates and anonymous requests', async () => {
    test = await setup()
    const owner = await addOperator(test, 'owner')
    const admin = await addOperator(test, 'admin')
    const draft = await createDraft(owner)
    await expectError(
      await owner.http.post('/v1/admin/export', { campaignIds: ['cmp_01aaaaaaaaaaaaaaaaaaaaaaaa'] }),
      404,
      'not_found',
    )
    await expectError(
      await owner.http.post('/v1/admin/export', { campaignIds: [draft.id, draft.id] }),
      400,
      'validation_failed',
    )
    await expectError(
      await owner.http.post('/v1/admin/export', { campaignIds: [] }),
      400,
      'validation_failed',
    )
    expect((await admin.http.post('/v1/admin/export', { campaignIds: [draft.id] })).status).toBe(200)
    await expectError(
      await test.anonymous().post('/v1/admin/export', { campaignIds: [draft.id] }),
      401,
      'unauthenticated',
    )
  })
})
