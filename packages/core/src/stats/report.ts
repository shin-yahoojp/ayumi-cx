import type {
  ArmCounters,
  CampaignReport,
  CampaignReportArm,
  CampaignReportDay,
  ReportMetric,
  RevisionInfo,
} from '../model/index.js'
import { HOLDOUT_ARM, MAX_REPORT_DAYS, createSafeMap } from '../model/index.js'
import { dayNumber, dayOfNumber } from '../rules/days.js'
import type { CsvValue } from './csv.js'
import { liftOf, twoProportionTest, wilsonInterval } from './intervals.js'

export interface ArmCounterDocument {
  arm: string
  counters: Readonly<Partial<Record<keyof ArmCounters, number>>>
}

export interface DailyArmCounterDocument extends ArmCounterDocument {
  day: string
}

export interface CampaignReportInput {
  campaignId: string
  name: string
  revisions: readonly RevisionInfo[]
  revision?: number | undefined
  totals: readonly ArmCounterDocument[]
  daily: readonly DailyArmCounterDocument[]
  from: string
  to: string
}

interface ArmDescription {
  arm: string
  name: string
  kind: 'variant' | 'holdout'
  allocation: number
}

const COUNTER_FIELDS = [
  'exposures',
  'impressions',
  'clicks',
  'dismissals',
  'conversions',
  'exposedProfiles',
  'clickedProfiles',
] as const
const HOLDOUT_NAME = 'Holdout'
const SIGNIFICANCE_LEVEL = 0.05
const MIN_EXPOSED_PROFILES = 100

export const CAMPAIGN_REPORT_CSV_HEADER: readonly string[] = [
  'day',
  'arm',
  'name',
  'kind',
  'allocation',
  ...COUNTER_FIELDS,
  'clickRate',
  'clickRateLow',
  'clickRateHigh',
  'conversionRate',
  'conversionRateLow',
  'conversionRateHigh',
  'lift',
  'pValue',
  'significant',
]

function emptyCounters(): ArmCounters {
  return {
    exposures: 0,
    impressions: 0,
    clicks: 0,
    dismissals: 0,
    conversions: 0,
    exposedProfiles: 0,
    clickedProfiles: 0,
  }
}

function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function addCounters(target: ArmCounters, document: ArmCounterDocument): void {
  for (const field of COUNTER_FIELDS) {
    const added = Object.hasOwn(document.counters, field) ? countOf(document.counters[field]) : 0
    target[field] = Math.min(Number.MAX_SAFE_INTEGER, target[field] + added)
  }
}

function describeArms(revision: RevisionInfo, documents: readonly ArmCounterDocument[]): ArmDescription[] {
  const arms: ArmDescription[] = revision.arms.map((arm) => ({
    arm: arm.id,
    name: arm.name,
    kind: 'variant',
    allocation: arm.allocation,
  }))
  if (revision.holdout > 0 || documents.some((document) => document.arm === HOLDOUT_ARM)) {
    arms.push({ arm: HOLDOUT_ARM, name: HOLDOUT_NAME, kind: 'holdout', allocation: revision.holdout })
  }
  return arms
}

function sumByArm(
  arms: readonly ArmDescription[],
  documents: readonly ArmCounterDocument[],
): Map<string, ArmCounters> {
  const sums = new Map<string, ArmCounters>(arms.map((arm) => [arm.arm, emptyCounters()]))
  for (const document of documents) {
    const sum = sums.get(document.arm)
    if (sum !== undefined) addCounters(sum, document)
  }
  return sums
}

function baselineOf(revision: RevisionInfo, metric: ReportMetric): string | null {
  if (metric === 'conversion' && revision.holdout > 0) return HOLDOUT_ARM
  return revision.arms.find((arm) => arm.enabled)?.id ?? null
}

function successesOf(metric: ReportMetric, totals: ArmCounters): number {
  return metric === 'conversion' ? totals.conversions : totals.clickedProfiles
}

function reportArm(
  arm: ArmDescription,
  totals: ArmCounters,
  metric: ReportMetric,
  baseline: { arm: string; totals: ArmCounters } | null,
): CampaignReportArm {
  const clickRate = wilsonInterval(totals.clickedProfiles, totals.exposedProfiles)
  const conversionRate = wilsonInterval(totals.conversions, totals.exposedProfiles)
  const result: CampaignReportArm = {
    ...arm,
    totals,
    clickRate,
    conversionRate,
    lift: null,
    pValue: null,
    significant: false,
  }
  if (baseline === null || baseline.arm === arm.arm) return result
  if (metric === 'click' && arm.arm === HOLDOUT_ARM) return result
  const own = { successes: successesOf(metric, totals), trials: totals.exposedProfiles }
  const other = { successes: successesOf(metric, baseline.totals), trials: baseline.totals.exposedProfiles }
  const ownRate = wilsonInterval(own.successes, own.trials)?.value ?? null
  const otherRate = wilsonInterval(other.successes, other.trials)?.value ?? null
  result.lift = liftOf(ownRate, otherRate)
  result.pValue = twoProportionTest(own, other)?.pValue ?? null
  result.significant =
    result.pValue !== null &&
    result.pValue < SIGNIFICANCE_LEVEL &&
    own.trials >= MIN_EXPOSED_PROFILES &&
    other.trials >= MIN_EXPOSED_PROFILES
  return result
}

function dayRange(from: string, to: string): string[] {
  const first = dayNumber(from)
  const last = dayNumber(to)
  if (first === null || last === null)
    throw new RangeError('from and to must be calendar days written as yyyymmdd')
  if (last < first || last - first + 1 > MAX_REPORT_DAYS) {
    throw new RangeError(`a report covers 1 to ${MAX_REPORT_DAYS} days`)
  }
  const days: string[] = []
  for (let number = first; number <= last; number += 1) days.push(dayOfNumber(number))
  return days
}

function dailySeries(
  arms: readonly ArmDescription[],
  documents: readonly DailyArmCounterDocument[],
  days: readonly string[],
): CampaignReportDay[] {
  const byDay = new Map<string, DailyArmCounterDocument[]>(days.map((day) => [day, []]))
  for (const document of documents) byDay.get(document.day)?.push(document)
  return days.map((day) => {
    const sums = sumByArm(arms, byDay.get(day) ?? [])
    const map = createSafeMap<ArmCounters>()
    for (const arm of arms) map[arm.arm] = sums.get(arm.arm) ?? emptyCounters()
    return { day, arms: map }
  })
}

function selectRevision(input: CampaignReportInput): RevisionInfo | null {
  const wanted = input.revision ?? input.revisions.at(-1)?.revision
  return input.revisions.find((revision) => revision.revision === wanted) ?? null
}

export function buildCampaignReport(input: CampaignReportInput): CampaignReport | null {
  const days = dayRange(input.from, input.to)
  const revision = selectRevision(input)
  if (revision === null) return null
  const arms = describeArms(revision, [...input.totals, ...input.daily])
  const totals = sumByArm(arms, input.totals)
  const metric: ReportMetric = revision.goal === undefined ? 'click' : 'conversion'
  const baselineArm = baselineOf(revision, metric)
  const baselineTotals = baselineArm === null ? undefined : totals.get(baselineArm)
  const baseline =
    baselineArm === null || baselineTotals === undefined ? null : { arm: baselineArm, totals: baselineTotals }
  return {
    campaignId: input.campaignId,
    name: input.name,
    revisions: [...input.revisions],
    revision: revision.revision,
    metric,
    baseline: baseline?.arm ?? null,
    arms: arms.map((arm) => reportArm(arm, totals.get(arm.arm) ?? emptyCounters(), metric, baseline)),
    daily: dailySeries(arms, input.daily, days),
  }
}

function counterCells(counters: ArmCounters): number[] {
  return COUNTER_FIELDS.map((field) => counters[field])
}

function rateCells(rate: CampaignReportArm['clickRate']): CsvValue[] {
  return rate === null ? [null, null, null] : [rate.value, rate.low, rate.high]
}

export function campaignReportCsvRows(report: CampaignReport): CsvValue[][] {
  const rows: CsvValue[][] = [[...CAMPAIGN_REPORT_CSV_HEADER]]
  const blanks: CsvValue[] = Array.from({ length: 9 }, () => null)
  for (const day of report.daily) {
    for (const arm of report.arms) {
      const counters = Object.hasOwn(day.arms, arm.arm) ? day.arms[arm.arm] : undefined
      const cells = counterCells(counters ?? emptyCounters())
      rows.push([day.day, arm.arm, arm.name, arm.kind, arm.allocation, ...cells, ...blanks])
    }
  }
  for (const arm of report.arms) {
    rows.push([
      'total',
      arm.arm,
      arm.name,
      arm.kind,
      arm.allocation,
      ...counterCells(arm.totals),
      ...rateCells(arm.clickRate),
      ...rateCells(arm.conversionRate),
      arm.lift,
      arm.pValue,
      arm.significant,
    ])
  }
  return rows
}
