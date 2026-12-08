import { HOLDOUT_ARM, campaignReportSchema, overviewResponseSchema } from '@ayumi-cx/core'
import type { CampaignReport, CampaignReportRow, OverviewResponse, Page } from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { shardOf } from '../../src/storage/statistics.js'
import { campaignId, contentOf, definitionOf, variantId } from '../storage/fixtures.js'
import { createVisitor, publishCampaign } from '../support/ingestion.js'
import type { TestApplication } from '../support/index.js'
import { ROLES, body, expectError, expectOk, operators, setup } from './helpers.js'

let test: TestApplication

afterEach(async () => {
  await test.close()
})

const TOKYO_MIDNIGHT_DEC_2 = Date.UTC(2026, 11, 1, 15, 0, 0, 0)

function profilesOnDistinctShards(shards: number, count: number): string[] {
  const found = new Map<number, string>()
  for (let index = 0; found.size < count && index < 10_000; index += 1) {
    const id = `v:aaaaaaaa-0000-4000-8000-${String(index).padStart(12, '0')}`
    const shard = shardOf(id, shards)
    if (!found.has(shard)) found.set(shard, id)
  }
  return [...found.values()]
}

describe('overview', () => {
  it('sums the shards of ingested traffic per day of the reporting time zone', async () => {
    test = await setup({
      environment: { AYUMI_TIMEZONE: 'Asia/Tokyo', AYUMI_COUNTER_SHARDS: '16' },
      startMs: TOKYO_MIDNIGHT_DEC_2 - 60_000,
    })
    const { viewer } = await operators(test)
    const early = createVisitor(test)
    expect((await early.send([early.sessionStart(), early.custom('signup')])).status).toBe(200)
    test.clock.advance(120_000)
    expect((await early.send([early.custom('signup')])).status).toBe(200)
    for (let index = 0; index < 6; index += 1) {
      const visitor = createVisitor(test)
      expect((await visitor.send([visitor.sessionStart()])).status).toBe(200)
    }
    const response = await viewer.http.get('/v1/admin/analytics/overview', {
      query: { from: '2026-12-01', to: '2026-12-02' },
    })
    const overview = overviewResponseSchema.parse(await expectOk<OverviewResponse>(response))
    expect(overview).toMatchObject({ from: '2026-12-01', to: '2026-12-02', timezone: 'Asia/Tokyo' })
    const [first, second] = overview.days
    expect(first).toMatchObject({
      day: '20261201',
      events: 2,
      sessions: 1,
      newProfiles: 1,
      activeProfiles: 1,
    })
    expect(first?.byEvent.session_start).toBe(1)
    expect(second).toMatchObject({
      day: '20261202',
      events: 7,
      sessions: 6,
      newProfiles: 6,
      activeProfiles: 7,
    })
    const customTotal = overview.topCustomEvents.reduce((sum, entry) => sum + entry.count, 0)
    expect(customTotal).toBe(2)
  })

  it('defaults to the seven days that end today and refuses invalid ranges', async () => {
    test = await setup({ environment: { AYUMI_TIMEZONE: 'Asia/Tokyo' }, startMs: TOKYO_MIDNIGHT_DEC_2 })
    const { analyst } = await operators(test)
    const overview = await expectOk<OverviewResponse>(await analyst.http.get('/v1/admin/analytics/overview'))
    expect(overview.to).toBe('2026-12-02')
    expect(overview.from).toBe('2026-11-26')
    expect(overview.days.map((day) => day.day)).toEqual([
      '20261126',
      '20261127',
      '20261128',
      '20261129',
      '20261130',
      '20261201',
      '20261202',
    ])
    expect(overview.days.every((day) => day.events === 0 && Object.keys(day.byEvent).length === 0)).toBe(true)
    const invalid: Record<string, string>[] = [
      { from: '2026-12-03', to: '2026-12-01' },
      { from: '2026-08-01', to: '2026-12-01' },
      { from: '2026-02-30' },
      { to: 'yesterday' },
      { from: '2026-12-10' },
      { surprise: '1' },
    ]
    for (const query of invalid) {
      await expectError(
        await analyst.http.get('/v1/admin/analytics/overview', { query }),
        400,
        'validation_failed',
      )
    }
    const widest = await analyst.http.get('/v1/admin/analytics/overview', {
      query: { from: '2026-09-01', to: '2026-12-01' },
    })
    expect((await expectOk<OverviewResponse>(widest)).days).toHaveLength(92)
  })

  it('answers every role, API keys with the analytics scope only, and nobody else', async () => {
    test = await setup()
    const all = await operators(test)
    for (const role of ROLES) {
      expect((await all[role].http.get('/v1/admin/analytics/overview')).status).toBe(200)
    }
    await expectError(await test.anonymous().get('/v1/admin/analytics/overview'), 401, 'unauthenticated')
    const reader = test.addApiKey({ scopes: ['analytics:read'] })
    expect((await test.apiKey(reader).get('/v1/admin/analytics/overview')).status).toBe(200)
    expect((await test.apiKey(reader).get('/v1/admin/analytics/campaigns')).status).toBe(200)
    const writer = test.addApiKey({ scopes: ['events:write'] })
    expect([401, 403]).toContain((await test.apiKey(writer).get('/v1/admin/analytics/overview')).status)
    const pending = await test.signIn({ role: 'owner', state: 'pending_mfa' })
    expect((await test.operator(pending).get('/v1/admin/analytics/overview')).status).toBe(403)
  })
})

describe('campaign report', () => {
  async function seedCounters(id: string): Promise<void> {
    const profiles = profilesOnDistinctShards(test.config.counterShards, test.config.counterShards)
    const groups = profiles.map((profileId, index) => ({
      profileId,
      deltas: [
        {
          kind: 'campaign' as const,
          campaignId: id,
          revision: 1,
          arm: variantId(1),
          day: index % 2 === 0 ? '20261130' : '20261201',
          fields: { exposures: 30, impressions: 30, exposedProfiles: 30, clicks: 4, clickedProfiles: 3 },
        },
        {
          kind: 'campaign' as const,
          campaignId: id,
          revision: 1,
          arm: HOLDOUT_ARM,
          day: '20261201',
          fields: { exposures: 30, exposedProfiles: 30 },
        },
      ],
    }))
    const outcome = await test.deps.repositories.statistics.increment(groups)
    expect(outcome.failed).toBe(0)
  }

  it('builds the report from the shards of every arm, with zero trials and the requested days only', async () => {
    test = await setup()
    const { viewer } = await operators(test)
    const campaign = await publishCampaign(test, 1)
    await seedCounters(campaign.id)
    const response = await viewer.http.get(`/v1/admin/analytics/campaigns/${campaign.id}`, {
      query: { from: '2026-12-01', to: '2026-12-01' },
    })
    const report = campaignReportSchema.parse(await expectOk<CampaignReport>(response))
    const shards = test.config.counterShards
    expect(report).toMatchObject({
      campaignId: campaign.id,
      revision: 1,
      metric: 'click',
      baseline: variantId(1),
    })
    const first = report.arms.find((arm) => arm.arm === variantId(1))
    const second = report.arms.find((arm) => arm.arm === variantId(2))
    const holdout = report.arms.find((arm) => arm.arm === HOLDOUT_ARM)
    expect(first?.totals).toMatchObject({ exposedProfiles: 30 * shards, clickedProfiles: 3 * shards })
    expect(first?.clickRate?.value).toBeCloseTo(0.1)
    expect(second?.totals.exposedProfiles).toBe(0)
    expect(second?.clickRate).toBeNull()
    expect(second?.lift).toBeNull()
    expect(second?.significant).toBe(false)
    expect(holdout?.totals.exposedProfiles).toBe(30 * shards)
    expect(holdout?.lift).toBeNull()
    expect(holdout?.significant).toBe(false)
    expect(report.daily.map((day) => day.day)).toEqual(['20261201'])
    expect(report.daily[0]?.arms[variantId(1)]?.exposedProfiles).toBe((30 * shards) / 2)
  })

  it('selects revisions, answers 404 for unknown campaigns and revisions, and validates the query', async () => {
    test = await setup()
    const { analyst } = await operators(test)
    const campaign = await publishCampaign(test, 1)
    const path = `/v1/admin/analytics/campaigns/${campaign.id}`
    expect((await expectOk<CampaignReport>(await analyst.http.get(path))).revision).toBe(1)
    expect((await analyst.http.get(path, { query: { revision: '1' } })).status).toBe(200)
    await expectError(await analyst.http.get(path, { query: { revision: '2' } }), 404, 'not_found')
    await expectError(
      await analyst.http.get(`/v1/admin/analytics/campaigns/${campaignId(9)}`),
      404,
      'not_found',
    )
    await expectError(await analyst.http.get('/v1/admin/analytics/campaigns/nope'), 400, 'validation_failed')
    await expectError(await analyst.http.get(path, { query: { format: 'xml' } }), 400, 'validation_failed')
    await expectError(await analyst.http.get(path, { query: { revision: '0' } }), 400, 'validation_failed')
  })

  it('SEC-53: downloads CSV with formula cells neutralised', async () => {
    test = await setup()
    const { editor } = await operators(test)
    const definition = definitionOf({
      variants: [
        {
          id: variantId(1),
          name: '=HYPERLINK("x")',
          allocation: 4000,
          enabled: true,
          content: contentOf('<p>One</p>'),
        },
        { id: variantId(2), name: '@sum', allocation: 4000, enabled: true, content: contentOf('<p>Two</p>') },
      ],
    })
    const campaign = await publishCampaign(test, 1, definition)
    await seedCounters(campaign.id)
    const response = await editor.http.get(`/v1/admin/analytics/campaigns/${campaign.id}`, {
      query: { format: 'csv', from: '2026-11-30', to: '2026-12-01' },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="ayumi-report-${campaign.id}-r1.csv"`,
    )
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('cache-control')).toBe('no-store')
    const text = await response.text()
    const lines = text.split('\r\n').filter((line) => line !== '')
    expect(lines[0]?.startsWith('day,arm,name,kind,allocation,')).toBe(true)
    expect(text).toContain(`"'=HYPERLINK(""x"")"`)
    expect(text).toContain("'@sum")
    expect(text).not.toMatch(/,=|,@/)
    expect(lines).toHaveLength(1 + 2 * 3 + 3)
  })

  it('lists the campaigns of the live set by priority with revision totals', async () => {
    test = await setup()
    const { viewer } = await operators(test)
    const low = await publishCampaign(test, 1, { priority: 10 })
    const high = await publishCampaign(test, 2, { priority: 900 })
    await seedCounters(low.id)
    const first = await expectOk<Page<CampaignReportRow>>(
      await viewer.http.get('/v1/admin/analytics/campaigns', { query: { limit: '1' } }),
    )
    expect(first.items.map((row) => row.campaignId)).toEqual([high.id])
    expect(first.nextCursor).not.toBeNull()
    const second = await expectOk<Page<CampaignReportRow>>(
      await viewer.http.get('/v1/admin/analytics/campaigns', {
        query: { limit: '1', cursor: first.nextCursor ?? '' },
      }),
    )
    expect(second.nextCursor).toBeNull()
    const [row] = second.items
    const shards = test.config.counterShards
    expect(row).toMatchObject({ campaignId: low.id, status: 'published', revision: 1 })
    expect(row?.startedAt).toBe('2026-12-01T00:00:00.000Z')
    expect(row?.variants.exposedProfiles).toBe(30 * shards)
    expect(row?.holdout.exposedProfiles).toBe(30 * shards)
    expect(row?.holdoutBasisPoints).toBe(2000)
    expect(first.items[0]?.holdoutBasisPoints).toBe(2000)
    await expectError(
      await viewer.http.get('/v1/admin/analytics/campaigns', { query: { cursor: 'r1.bogus' } }),
      400,
      'validation_failed',
    )
    expect(await body<unknown>(await viewer.http.get('/v1/admin/analytics/campaigns'))).toMatchObject({
      nextCursor: null,
    })
  })
})
