import { describe, expect, it } from 'vitest'
import type { RevisionInfo } from '../../src/model/index.js'
import { campaignReportSchema } from '../../src/model/index.js'
import {
  CAMPAIGN_REPORT_CSV_HEADER,
  buildCampaignReport,
  campaignReportCsvRows,
  toCsv,
  twoProportionTest,
  wilsonInterval,
} from '../../src/stats/index.js'
import type { CampaignReportInput } from '../../src/stats/index.js'

const CAMPAIGN_ID = 'cmp_01jd0000000000000000000001'
const VARIANT_A = 'var_01jd000000000000000000000a'
const VARIANT_B = 'var_01jd000000000000000000000b'
const GOAL = { event: { type: 'custom', name: 'purchase' }, window: '7d' } as const

const zero = {
  exposures: 0,
  impressions: 0,
  clicks: 0,
  dismissals: 0,
  conversions: 0,
  exposedProfiles: 0,
  clickedProfiles: 0,
}

function revision(overrides: Partial<RevisionInfo> = {}): RevisionInfo {
  return {
    revision: 1,
    startedAt: '2026-03-01T00:00:00.000Z',
    arms: [
      { id: VARIANT_A, name: 'First', allocation: 4500, enabled: true },
      { id: VARIANT_B, name: 'Second', allocation: 4500, enabled: true },
    ],
    holdout: 1000,
    goal: GOAL,
    ...overrides,
  }
}

function input(overrides: Partial<CampaignReportInput> = {}): CampaignReportInput {
  return {
    campaignId: CAMPAIGN_ID,
    name: 'Spring welcome',
    revisions: [revision()],
    totals: [
      {
        arm: VARIANT_A,
        counters: {
          exposures: 700,
          impressions: 690,
          clicks: 80,
          dismissals: 30,
          conversions: 60,
          exposedProfiles: 500,
          clickedProfiles: 70,
        },
      },
      {
        arm: VARIANT_A,
        counters: {
          exposures: 600,
          impressions: 590,
          clicks: 60,
          dismissals: 20,
          conversions: 60,
          exposedProfiles: 500,
          clickedProfiles: 50,
        },
      },
      {
        arm: VARIANT_B,
        counters: {
          exposures: 1200,
          impressions: 1100,
          clicks: 90,
          conversions: 82,
          exposedProfiles: 1000,
          clickedProfiles: 85,
        },
      },
      { arm: 'holdout', counters: { exposures: 240, conversions: 16, exposedProfiles: 200 } },
    ],
    daily: [
      { day: '20260309', arm: VARIANT_A, counters: { exposures: 10, impressions: 9, exposedProfiles: 8 } },
      { day: '20260310', arm: VARIANT_A, counters: { exposures: 5, clicks: 2 } },
      { day: '20260310', arm: VARIANT_A, counters: { exposures: 7, clicks: 1 } },
      { day: '20260310', arm: 'holdout', counters: { exposures: 3 } },
      { day: '20260312', arm: VARIANT_B, counters: { exposures: 99 } },
      { day: '20260301', arm: VARIANT_B, counters: { exposures: 99 } },
    ],
    from: '20260309',
    to: '20260311',
    ...overrides,
  }
}

function build(overrides: Partial<CampaignReportInput> = {}) {
  const report = buildCampaignReport(input(overrides))
  if (report === null) throw new Error('expected a report')
  return report
}

describe('buildCampaignReport', () => {
  it('sums the counter documents of every shard per arm', () => {
    const report = build()
    expect(report.arms.map((arm) => [arm.arm, arm.name, arm.kind, arm.allocation])).toEqual([
      [VARIANT_A, 'First', 'variant', 4500],
      [VARIANT_B, 'Second', 'variant', 4500],
      ['holdout', 'Holdout', 'holdout', 1000],
    ])
    expect(report.arms[0]?.totals).toEqual({
      exposures: 1300,
      impressions: 1280,
      clicks: 140,
      dismissals: 50,
      conversions: 120,
      exposedProfiles: 1000,
      clickedProfiles: 120,
    })
    expect(report.arms[1]?.totals).toEqual({
      ...zero,
      exposures: 1200,
      impressions: 1100,
      clicks: 90,
      conversions: 82,
      exposedProfiles: 1000,
      clickedProfiles: 85,
    })
    expect(report.arms[2]?.totals).toEqual({ ...zero, exposures: 240, conversions: 16, exposedProfiles: 200 })
  })

  it('satisfies the schema of the response', () => {
    const parsed = campaignReportSchema.safeParse(build())
    expect(parsed.success).toBe(true)
  })

  it('names the metric and the baseline: conversion against the holdout', () => {
    const report = build()
    expect(report.metric).toBe('conversion')
    expect(report.baseline).toBe('holdout')
    expect(report.revision).toBe(1)
    expect(report.campaignId).toBe(CAMPAIGN_ID)
    expect(report.name).toBe('Spring welcome')
    expect(report.revisions).toEqual([revision()])
  })

  it('computes the rates from exposed profiles with their intervals', () => {
    const [first, , holdout] = build().arms
    expect(first?.clickRate).toEqual(wilsonInterval(120, 1000))
    expect(first?.conversionRate).toEqual(wilsonInterval(120, 1000))
    expect(first?.clickRate?.value).toBe(0.12)
    expect(holdout?.clickRate).toEqual(wilsonInterval(0, 200))
    expect(holdout?.conversionRate?.value).toBe(0.08)
  })

  it('computes lift and significance against the baseline', () => {
    const [first, second, holdout] = build().arms
    expect(first?.lift).toBeCloseTo((0.12 - 0.08) / 0.08, 12)
    expect(second?.lift).toBeCloseTo((0.082 - 0.08) / 0.08, 12)
    const firstTest = twoProportionTest({ successes: 120, trials: 1000 }, { successes: 16, trials: 200 })
    const secondTest = twoProportionTest({ successes: 82, trials: 1000 }, { successes: 16, trials: 200 })
    expect(first?.pValue).toBe(firstTest?.pValue)
    expect(second?.pValue).toBe(secondTest?.pValue)
    expect(first?.pValue).toBeGreaterThan(0.05)
    expect(first?.significant).toBe(false)
    expect(second?.significant).toBe(false)
    expect(holdout).toMatchObject({ lift: null, pValue: null, significant: false })
  })

  it('calls a difference significant only below 0.05 and with a hundred exposed profiles in both arms', () => {
    const strong = (variantProfiles: number, holdoutProfiles: number) =>
      build({
        totals: [
          {
            arm: VARIANT_A,
            counters: { conversions: variantProfiles * 0.5, exposedProfiles: variantProfiles },
          },
          {
            arm: 'holdout',
            counters: { conversions: holdoutProfiles * 0.1, exposedProfiles: holdoutProfiles },
          },
        ],
      }).arms[0]
    expect(strong(100, 100)).toMatchObject({ significant: true })
    expect(strong(100, 100)?.pValue).toBeLessThan(0.05)
    expect(strong(98, 100)?.pValue).toBeLessThan(0.05)
    expect(strong(98, 100)?.significant).toBe(false)
    expect(strong(100, 90)?.pValue).toBeLessThan(0.05)
    expect(strong(100, 90)?.significant).toBe(false)
    const exact = (variantProfiles: number, holdoutProfiles: number) =>
      build({
        totals: [
          { arm: VARIANT_A, counters: { conversions: 60, exposedProfiles: variantProfiles } },
          { arm: 'holdout', counters: { conversions: 10, exposedProfiles: holdoutProfiles } },
        ],
      }).arms[0]
    expect(exact(99, 100)?.pValue).toBeLessThan(0.05)
    expect(exact(99, 100)?.significant).toBe(false)
    expect(exact(100, 99)?.pValue).toBeLessThan(0.05)
    expect(exact(100, 99)?.significant).toBe(false)
    expect(exact(100, 100)?.significant).toBe(true)
    const weak = build({
      totals: [
        { arm: VARIANT_A, counters: { conversions: 52, exposedProfiles: 500 } },
        { arm: 'holdout', counters: { conversions: 50, exposedProfiles: 500 } },
      ],
    }).arms[0]
    expect(weak?.pValue).toBeGreaterThan(0.05)
    expect(weak?.significant).toBe(false)
  })

  it('tests clicks when the revision has no goal', () => {
    const report = build({ revisions: [revision({ goal: undefined, holdout: 0 })] })
    expect(report.metric).toBe('click')
    expect(report.baseline).toBe(VARIANT_A)
    const [first, second] = report.arms
    expect(first).toMatchObject({ lift: null, pValue: null, significant: false })
    expect(second?.lift).toBeCloseTo((0.085 - 0.12) / 0.12, 12)
    expect(second?.pValue).toBe(
      twoProportionTest({ successes: 85, trials: 1000 }, { successes: 120, trials: 1000 })?.pValue,
    )
    expect(second?.significant).toBe(true)
  })

  it('tests clicks against the first enabled variant, never the holdout, when there is no goal', () => {
    const report = build({
      revisions: [revision({ goal: undefined, holdout: 1000 })],
      totals: [
        { arm: VARIANT_A, counters: { exposedProfiles: 1000, clickedProfiles: 100 } },
        { arm: VARIANT_B, counters: { exposedProfiles: 1000, clickedProfiles: 100 } },
        { arm: 'holdout', counters: { exposedProfiles: 1000 } },
      ],
    })
    expect(report.metric).toBe('click')
    expect(report.baseline).toBe(VARIANT_A)
    const [first, second, holdout] = report.arms
    expect(first).toMatchObject({ lift: null, pValue: null, significant: false })
    expect(second).toMatchObject({ lift: 0, significant: false })
    expect(holdout).toMatchObject({ arm: 'holdout', lift: null, pValue: null, significant: false })
  })

  it('uses the first enabled variant as the baseline when there is no holdout share', () => {
    const arms: RevisionInfo['arms'] = [
      { id: VARIANT_A, name: 'First', allocation: 5000, enabled: false },
      { id: VARIANT_B, name: 'Second', allocation: 5000, enabled: true },
    ]
    expect(build({ revisions: [revision({ arms, holdout: 0 })] }).baseline).toBe(VARIANT_B)
    const disabled = arms.map((arm) => ({ ...arm, enabled: false }))
    const report = build({ revisions: [revision({ arms: disabled, holdout: 0 })] })
    expect(report.baseline).toBeNull()
    for (const arm of report.arms) expect(arm).toMatchObject({ lift: null, pValue: null, significant: false })
  })

  it('shows a holdout arm without share only when it has counters', () => {
    const noShare = [revision({ holdout: 0 })]
    expect(build({ revisions: noShare }).arms.map((arm) => arm.arm)).toEqual([
      VARIANT_A,
      VARIANT_B,
      'holdout',
    ])
    const without = build({
      revisions: noShare,
      totals: [{ arm: VARIANT_A, counters: { exposedProfiles: 5 } }],
      daily: [],
    })
    expect(without.arms.map((arm) => arm.arm)).toEqual([VARIANT_A, VARIANT_B])
  })

  it('returns nulls for zero denominators and zero variance', () => {
    const empty = build({ totals: [], daily: [] })
    for (const arm of empty.arms) {
      expect(arm).toMatchObject({
        clickRate: null,
        conversionRate: null,
        lift: null,
        pValue: null,
        significant: false,
      })
      expect(arm.totals).toEqual(zero)
    }
    const flat = build({
      totals: [
        { arm: VARIANT_A, counters: { exposedProfiles: 300 } },
        { arm: 'holdout', counters: { exposedProfiles: 300 } },
      ],
    }).arms[0]
    expect(flat).toMatchObject({ lift: null, pValue: null, significant: false })
    expect(flat?.conversionRate).toEqual(wilsonInterval(0, 300))
  })

  it('clamps successes to trials', () => {
    const arm = build({
      totals: [{ arm: VARIANT_A, counters: { conversions: 50, clickedProfiles: 70, exposedProfiles: 40 } }],
    }).arms[0]
    expect(arm?.conversionRate?.value).toBe(1)
    expect(arm?.clickRate?.value).toBe(1)
  })

  it('limits the daily series to the requested range and fills every day and arm', () => {
    const report = build()
    expect(report.daily.map((day) => day.day)).toEqual(['20260309', '20260310', '20260311'])
    expect(report.daily[0]?.arms).toEqual({
      [VARIANT_A]: { ...zero, exposures: 10, impressions: 9, exposedProfiles: 8 },
      [VARIANT_B]: zero,
      holdout: zero,
    })
    expect(report.daily[1]?.arms).toEqual({
      [VARIANT_A]: { ...zero, exposures: 12, clicks: 3 },
      [VARIANT_B]: zero,
      holdout: { ...zero, exposures: 3 },
    })
    expect(report.daily[2]?.arms).toEqual({ [VARIANT_A]: zero, [VARIANT_B]: zero, holdout: zero })
    expect(Object.getPrototypeOf(report.daily[0]?.arms)).toBeNull()
  })

  it('does not limit totals and statistics to the range', () => {
    const narrow = build({ from: '20260310', to: '20260310' })
    expect(narrow.daily).toHaveLength(1)
    expect(narrow.arms).toEqual(build().arms)
  })

  it('crosses month ends and leap days by calendar days', () => {
    expect(build({ from: '20280227', to: '20280302' }).daily.map((day) => day.day)).toEqual([
      '20280227',
      '20280228',
      '20280229',
      '20280301',
      '20280302',
    ])
    expect(build({ from: '20261231', to: '20270101' }).daily.map((day) => day.day)).toEqual([
      '20261231',
      '20270101',
    ])
  })

  it('accepts a range of 93 days and refuses a longer or reversed one', () => {
    expect(build({ from: '20260101', to: '20260403' }).daily).toHaveLength(93)
    expect(() => buildCampaignReport(input({ from: '20260101', to: '20260404' }))).toThrow(RangeError)
    expect(() => buildCampaignReport(input({ from: '20260311', to: '20260310' }))).toThrow(RangeError)
    expect(() => buildCampaignReport(input({ from: '20000101', to: '20991231' }))).toThrow(RangeError)
  })

  it.each([['2026-03-10'], ['20260230'], ['20261301'], [''], ['2026031'], ['abcdefgh']])(
    'refuses %j as a day',
    (day) => {
      expect(() => buildCampaignReport(input({ from: day, to: '20260311' }))).toThrow(RangeError)
      expect(() => buildCampaignReport(input({ from: '20260301', to: day }))).toThrow(RangeError)
    },
  )

  it('reports the newest revision by default and an earlier one on request', () => {
    const second = revision({
      revision: 2,
      startedAt: '2026-03-05T00:00:00.000Z',
      arms: [{ id: VARIANT_B, name: 'Only', allocation: 10_000, enabled: true }],
      holdout: 0,
      goal: undefined,
    })
    const revisions = [revision({ endedAt: '2026-03-05T00:00:00.000Z' }), second]
    const newest = build({ revisions })
    expect(newest.revision).toBe(2)
    expect(newest.metric).toBe('click')
    expect(newest.arms.map((arm) => arm.arm)).toEqual([VARIANT_B, 'holdout'])
    const first = build({ revisions, revision: 1 })
    expect(first.revision).toBe(1)
    expect(first.metric).toBe('conversion')
    expect(first.revisions).toHaveLength(2)
  })

  it('is null for a campaign without revisions or an unknown revision', () => {
    expect(buildCampaignReport(input({ revisions: [] }))).toBeNull()
    expect(buildCampaignReport(input({ revision: 7 }))).toBeNull()
  })

  it('ignores documents of arms the revision does not have and values that are not counts', () => {
    const report = build({
      totals: [
        { arm: 'var_01jd00000000000000000000zz', counters: { exposures: 500 } },
        { arm: '__proto__', counters: { exposures: 500 } },
        { arm: 'constructor', counters: { exposures: 500 } },
        {
          arm: VARIANT_A,
          counters: {
            exposures: -5,
            impressions: Number.NaN,
            clicks: Number.POSITIVE_INFINITY,
            dismissals: 2.9,
            conversions: '7' as unknown as number,
            exposedProfiles: 10,
          },
        },
      ],
      daily: [{ day: '20260310', arm: 'toString', counters: { exposures: 1 } }],
    })
    expect(report.arms.map((arm) => arm.arm)).toEqual([VARIANT_A, VARIANT_B, 'holdout'])
    expect(report.arms[0]?.totals).toEqual({ ...zero, dismissals: 2, exposedProfiles: 10 })
    expect(Object.keys(report.daily[1]?.arms ?? {})).toEqual([VARIANT_A, VARIANT_B, 'holdout'])
  })

  it('does not read counters from the prototype chain', () => {
    const inherited = Object.create({ exposures: 99 }) as Record<string, number>
    inherited.clicks = 1
    const report = build({ totals: [{ arm: VARIANT_A, counters: inherited }] })
    expect(report.arms[0]?.totals).toEqual({ ...zero, clicks: 1 })
  })

  it('does not change its input', () => {
    const data = input()
    const before = JSON.stringify(data)
    buildCampaignReport(data)
    expect(JSON.stringify(data)).toBe(before)
  })
})

describe('campaignReportCsvRows', () => {
  it('writes one row per arm and day, then one row per arm with the totals', () => {
    const report = build()
    const rows = campaignReportCsvRows(report)
    expect(rows[0]).toEqual([...CAMPAIGN_REPORT_CSV_HEADER])
    expect(rows).toHaveLength(1 + 3 * 3 + 3)
    expect(rows.every((row) => row.length === CAMPAIGN_REPORT_CSV_HEADER.length)).toBe(true)
    expect(rows[1]).toEqual([
      '20260309',
      VARIANT_A,
      'First',
      'variant',
      4500,
      10,
      9,
      0,
      0,
      0,
      8,
      0,
      ...Array.from({ length: 9 }, () => null),
    ])
    expect(rows.slice(1, 10).map((row) => `${String(row[0])} ${String(row[1])}`)).toEqual([
      `20260309 ${VARIANT_A}`,
      `20260309 ${VARIANT_B}`,
      '20260309 holdout',
      `20260310 ${VARIANT_A}`,
      `20260310 ${VARIANT_B}`,
      '20260310 holdout',
      `20260311 ${VARIANT_A}`,
      `20260311 ${VARIANT_B}`,
      '20260311 holdout',
    ])
    const first = report.arms[0]!
    expect(rows[10]).toEqual([
      'total',
      VARIANT_A,
      'First',
      'variant',
      4500,
      1300,
      1280,
      140,
      50,
      120,
      1000,
      120,
      first.clickRate!.value,
      first.clickRate!.low,
      first.clickRate!.high,
      first.conversionRate!.value,
      first.conversionRate!.low,
      first.conversionRate!.high,
      first.lift,
      first.pValue,
      false,
    ])
    expect(rows[12]?.slice(0, 5)).toEqual(['total', 'holdout', 'Holdout', 'holdout', 1000])
    expect(rows[12]?.slice(-3)).toEqual([null, null, false])
  })

  it('produces a file in which a hostile variant name cannot act as a formula', () => {
    const arms: RevisionInfo['arms'] = [
      { id: VARIANT_A, name: '=HYPERLINK("https://example.org","Prize")', allocation: 4500, enabled: true },
      { id: VARIANT_B, name: '@SUM(1,2)', allocation: 4500, enabled: true },
    ]
    const csv = toCsv(
      campaignReportCsvRows(build({ revisions: [revision({ arms })], from: '20260310', to: '20260310' })),
    )
    const lines = csv.split('\r\n')
    expect(lines[0]).toBe(CAMPAIGN_REPORT_CSV_HEADER.join(','))
    expect(lines[1]).toContain('"\'=HYPERLINK(""https://example.org"",""Prize"")"')
    expect(lines[2]).toContain('"\'@SUM(1,2)"')
    expect(csv).not.toMatch(/(^|,|\n)[=+@-]/)
    expect(csv.endsWith('\r\n')).toBe(true)
  })

  it('writes a negative lift as text, as the neutralisation rule demands', () => {
    const report = build({
      revisions: [revision({ goal: undefined, holdout: 0 })],
      from: '20260310',
      to: '20260310',
    })
    const csv = toCsv(campaignReportCsvRows(report))
    expect(report.arms[1]?.lift).toBeLessThan(0)
    expect(csv).toContain(`,'${String(report.arms[1]?.lift)},`)
  })
})
