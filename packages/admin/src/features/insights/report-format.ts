import type { CampaignReport, CampaignReportArm, Rate } from '@ayumi-cx/core'
import { EMPTY_VALUE, type Formatters } from '../../i18n/index.js'

const BASIS_POINTS = 10_000
const SMALLEST_SHOWN_P = 0.001

export interface RateText {
  value: string
  interval: string | null
}

export function formatRate(rate: Rate | null, format: Formatters): RateText {
  if (!rate) return { value: EMPTY_VALUE, interval: null }
  return {
    value: format.percent(rate.value, 1),
    interval: `${format.percent(rate.low, 1)} – ${format.percent(rate.high, 1)}`,
  }
}

export function formatLift(lift: number | null, format: Formatters): string {
  if (lift === null || !Number.isFinite(lift)) return EMPTY_VALUE
  const text = format.percent(Math.abs(lift), 1)
  if (lift > 0) return `+${text}`
  if (lift < 0) return `−${text}`
  return text
}

export function formatPValue(pValue: number | null, format: Formatters): string {
  if (pValue === null || !Number.isFinite(pValue)) return EMPTY_VALUE
  if (pValue < SMALLEST_SHOWN_P) return `< ${format.number(SMALLEST_SHOWN_P, 3)}`
  return format.number(pValue, 3)
}

export function formatAllocation(basisPoints: number, format: Formatters): string {
  const digits = basisPoints % 100 === 0 ? 0 : basisPoints % 10 === 0 ? 1 : 2
  return format.percent(basisPoints / BASIS_POINTS, digits)
}

export type ReportVerdict =
  | { kind: 'alone' }
  | { kind: 'unclear'; baseline: CampaignReportArm }
  | { kind: 'differs'; arm: CampaignReportArm; baseline: CampaignReportArm; higher: boolean }

export function reportVerdict(report: CampaignReport): ReportVerdict {
  const baseline = report.arms.find((arm) => arm.arm === report.baseline)
  if (!baseline || report.arms.length < 2) return { kind: 'alone' }
  const differing = report.arms
    .filter((arm) => arm.arm !== baseline.arm && arm.significant)
    .flatMap((arm) => (arm.lift !== null && Number.isFinite(arm.lift) && arm.lift !== 0 ? [arm] : []))
    .sort((a, b) => Math.abs(b.lift ?? 0) - Math.abs(a.lift ?? 0))
  const [strongest] = differing
  if (!strongest) return { kind: 'unclear', baseline }
  return { kind: 'differs', arm: strongest, baseline, higher: (strongest.lift ?? 0) > 0 }
}

export function metricRate(arm: CampaignReportArm, metric: CampaignReport['metric']): Rate | null {
  return metric === 'conversion' ? arm.conversionRate : arm.clickRate
}
