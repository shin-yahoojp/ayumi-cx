import type { CampaignReportRow, CampaignSummary } from '@ayumi-cx/core'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import { RateBar } from '../../ui/index.js'
import { campaignMessages } from './messages.js'

export const MIN_PROFILES_FOR_RATE = 30

export type FiguresView =
  | { kind: 'denied' }
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'ready'; rows: ReadonlyMap<string, CampaignReportRow>; complete: boolean }

export function figuresRowOf(summary: CampaignSummary, figures: FiguresView): CampaignReportRow | null {
  if (figures.kind !== 'ready') return null
  return figures.rows.get(summary.id) ?? null
}

function hasExposure(row: CampaignReportRow | null): row is CampaignReportRow {
  return row !== null && row.variants.exposedProfiles > 0
}

export function useFiguresWords(summary: CampaignSummary, figures: FiguresView): string | null {
  const m = useMessages(campaignMessages)
  const format = useFormatters()
  if (summary.live === undefined) return m.figNotPublished
  if (figures.kind === 'denied') return m.figNoAccess
  if (figures.kind === 'loading') return m.figLoading
  if (figures.kind === 'failed') return m.figFailed
  if (!figures.complete && !figures.rows.has(summary.id)) return m.figNotLoaded
  if (hasExposure(figuresRowOf(summary, figures))) return null
  if (summary.status !== 'published') return m.figNothingYet
  return interpolate(m.figNothingSince, { time: format.relative(summary.live.publishedAt) })
}

export function FiguresCell({ summary, figures }: { summary: CampaignSummary; figures: FiguresView }) {
  const m = useMessages(campaignMessages)
  const format = useFormatters()
  const words = useFiguresWords(summary, figures)
  if (words !== null) {
    return <span className="text-[13px] leading-5 text-muted">{words}</span>
  }
  const row = figuresRowOf(summary, figures)
  if (!row) return null
  const exposed = row.variants.exposedProfiles
  const rateShown = exposed >= MIN_PROFILES_FOR_RATE
  return (
    <div className="flex items-start gap-4">
      <div className="flex flex-col">
        <span className="text-sm leading-5 font-semibold text-ink tabular-nums">
          {format.number(exposed)}
        </span>
        <span className="text-xs leading-4 whitespace-nowrap text-muted">{m.figExposed}</span>
      </div>
      {rateShown ? (
        <div className="flex flex-col gap-1">
          <span className="text-sm leading-5 font-semibold text-ink tabular-nums">
            <span className="sr-only">{m.figClickRate} </span>
            {format.percent(row.variants.clickedProfiles / exposed, 1)}
          </span>
          <RateBar ratio={row.variants.clickedProfiles / exposed} />
        </div>
      ) : (
        <span className="text-xs leading-4 text-muted">
          {interpolate(m.figRateLater, { min: MIN_PROFILES_FOR_RATE })}
        </span>
      )}
    </div>
  )
}
