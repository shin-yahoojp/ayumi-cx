import { campaignResponseSchema, type Campaign, type CampaignSummary } from '@ayumi-cx/core'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { apiPath, useApiClient } from '../../api/index.js'
import { useSession } from '../../app/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import {
  Badge,
  Button,
  Icon,
  IconButton,
  Menu,
  Skeleton,
  Steps,
  buttonClasses,
  type IconName,
  type MenuItem,
} from '../../ui/index.js'
import type { CampaignText } from './issues.js'
import { FiguresCell, figuresRowOf, useFiguresWords, type FiguresView } from './list-figures.js'
import { SplitBar, StatusMark, type SplitPart } from './list-parts.js'
import { buildPreview } from './live-preview.js'
import { lifecycleOffers } from './lifecycle.js'
import { campaignMessages } from './messages.js'
import { campaignKeys } from './query-keys.js'
import { rowActionsOffered, type RowActionTarget } from './row-actions.js'

const VARIANT_FILLS = [
  'fill-chart-1',
  'fill-chart-2',
  'fill-chart-3',
  'fill-chart-1',
  'fill-chart-2',
] as const
const VARIANT_SWATCHES = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-chart-1', 'bg-chart-2'] as const

const NO_POLICY = { assetOrigins: [], linkSchemes: [], allowHttpLinks: false }

export interface CampaignPanelProps {
  id: string
  summary: CampaignSummary
  figures: FiguresView
  onClose: () => void
  onAction: (target: RowActionTarget) => void
  onExport: (id: string) => void
}

export function CampaignPanel({ id, summary, figures, onClose, onAction, onExport }: CampaignPanelProps) {
  const m = useMessages(campaignMessages)
  const client = useApiClient()
  const detail = useQuery({
    queryKey: campaignKeys.detail(summary.id),
    queryFn: ({ signal }) =>
      client.get(apiPath`/campaigns/${summary.id}`, campaignResponseSchema, { signal }),
    staleTime: Infinity,
  })
  const detailVersion = detail.data?.campaign.version
  const detailStale = detailVersion !== undefined && detailVersion < summary.version
  const refetchDetail = detail.refetch
  useEffect(() => {
    if (detailStale) void refetchDetail()
  }, [detailStale, summary.version, refetchDetail])
  return (
    <aside
      id={id}
      aria-label={interpolate(m.panelRegion, { name: summary.name })}
      className="sticky top-0 -mr-8 hidden max-h-[calc(100dvh-7rem)] w-[340px] shrink-0 flex-col self-start overflow-y-auto border-l border-line bg-canvas min-[1280px]:flex"
    >
      <div className="flex items-start justify-between gap-2 px-4 pt-4">
        <h2 className="text-[17px] leading-6 font-semibold break-words text-ink">{summary.name}</h2>
        <IconButton icon="x" label={m.panelClose} onClick={onClose} />
      </div>
      <div className="flex flex-col gap-4 px-4 pt-2 pb-4">
        <StatusLine summary={summary} />
        {detail.isPending ? <Skeleton lines={6} /> : null}
        {detail.isError ? <p className="text-sm text-danger">{m.panelLoadFailed}</p> : null}
        {detail.data ? (
          <>
            <PanelSample campaign={detail.data.campaign} name={summary.name} />
            <PanelSteps status={detail.data.campaign.status} />
          </>
        ) : null}
        <div className="border-t-2 border-ink" />
        <PanelResults summary={summary} figures={figures} />
        {detail.data ? <PanelDetails campaign={detail.data.campaign} summary={summary} /> : null}
      </div>
      <PanelActions
        summary={summary}
        campaign={detailStale ? null : (detail.data?.campaign ?? null)}
        onAction={onAction}
        onExport={onExport}
      />
    </aside>
  )
}

function StatusLine({ summary }: { summary: CampaignSummary }) {
  const m = useMessages(campaignMessages)
  const format = useFormatters()
  return (
    <p className="flex flex-wrap items-center gap-x-3 text-[13px] leading-5 text-muted">
      <StatusMark status={summary.status} label={m[`status_${summary.status}`]} />
      <span>
        {summary.live
          ? interpolate(m.panelRevision, {
              revision: summary.live.experimentRevision,
              date: format.date(summary.live.publishedAt),
            })
          : m.panelNotLive}
      </span>
    </p>
  )
}

const SAMPLE_PAGE_STYLE =
  '<style>body{background:#f4f3ef}' +
  '.ay-sk{position:fixed;inset:0;display:grid;gap:21px;align-content:start;padding:28px}' +
  '.ay-sk i{display:block;height:21px;border-radius:10px;background:#cfccc4}' +
  '.ay-sk .short{width:30%}.ay-sk .tall{height:132px}' +
  '.ay-sk div{display:grid;grid-template-columns:repeat(3,1fr);gap:21px}.ay-sk div i{height:209px}</style>'
const SAMPLE_PAGE_SKELETON =
  '<div class="ay-sk" aria-hidden="true"><i class="short"></i><i class="tall"></i><div><i></i><i></i><i></i></div></div>'

const FRAME_HOST = '<div id="ayumi-host"><template shadowrootmode="open">'
const SAMPLE_FRAME_STYLE = '<style>#ayumi-root[data-position][data-modal]>#ayumi-box{max-height:none}</style>'

// Only fixed markup is added, in front of the author content, so the sanitized
// message and the frame's own policy stay exactly as the preview renders them.
// The frame's height cap is lifted so a tall message is drawn whole, not scrolled.
export function withPageSkeleton(document: string): string {
  return document
    .replace('</head>', `${SAMPLE_PAGE_STYLE}</head>`)
    .replace('<body>', `<body>${SAMPLE_PAGE_SKELETON}`)
    .replace(FRAME_HOST, `${FRAME_HOST}${SAMPLE_FRAME_STYLE}`)
}

function PanelSample({ campaign, name }: { campaign: Campaign; name: string }) {
  const m = useMessages(campaignMessages)
  const { session } = useSession()
  const { variants } = campaign.definition
  const variant = variants.find((entry) => entry.enabled) ?? variants[0]
  const policy = session?.contentPolicy ?? NO_POLICY
  const content = variant?.content
  const sample = useMemo(() => {
    const preview = content ? buildPreview(content, new Map(), policy) : null
    return preview ? withPageSkeleton(preview.document) : null
  }, [content, policy])
  if (sample === null) return null
  return (
    <div className="grid h-[186px] place-items-center rounded-[10px] bg-subtle bg-[radial-gradient(var(--color-line-strong)_0.8px,transparent_0.8px)] bg-[length:12px_12px]">
      <div className="w-[248px] overflow-hidden rounded-lg bg-raised shadow-md ring-1 ring-line-strong">
        <div aria-hidden="true" className="flex h-3.5 items-center gap-1 bg-subtle px-[7px]">
          <span className="size-1 rounded-full bg-line-strong" />
          <span className="size-1 rounded-full bg-line-strong" />
          <span className="size-1 rounded-full bg-line-strong" />
        </div>
        <div className="relative h-[138px] overflow-hidden">
          <iframe
            title={interpolate(m.panelPreviewFrame, { name })}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={sample}
            tabIndex={-1}
            className="pointer-events-none absolute top-0 left-0 h-[480px] w-[864px] origin-top-left scale-[0.287] border-0"
          />
        </div>
      </div>
    </div>
  )
}

function PanelSteps({ status }: { status: Campaign['status'] }) {
  const m = useMessages(campaignMessages)
  const { meta } = useSession()
  const approvalOn = (meta?.approval ?? 'required') === 'required'
  const steps = [
    { id: 'draft', label: m.panelStepDraft },
    { id: 'review', label: approvalOn ? m.panelStepReview : m.panelStepReviewOff },
    { id: 'live', label: m.panelStepLive },
  ]
  if (status === 'paused' || status === 'archived') return null
  const current = { draft: 0, in_review: 1, published: 2 }[status]
  return <Steps size="sm" steps={steps} current={current} title={m.panelStepsTitle} />
}

function PanelDetails({ campaign, summary }: { campaign: Campaign; summary: CampaignSummary }) {
  const m = useMessages(campaignMessages)
  const format = useFormatters()
  const { definition } = campaign
  const enabled = definition.variants.filter((entry) => entry.enabled)
  const holdout = summary.holdout
  const parts: SplitPart[] = [
    ...enabled.map((entry, index) => ({
      basisPoints: entry.allocation,
      className: VARIANT_FILLS[index % VARIANT_FILLS.length] ?? 'fill-chart-1',
    })),
    { basisPoints: holdout, className: 'fill-chart-ref' },
  ]
  const { schedule } = definition
  return (
    <>
      <section
        aria-labelledby={`${campaign.id}-allocation`}
        className="flex flex-col gap-2 border-t border-line pt-3"
      >
        <div className="flex flex-wrap items-baseline gap-x-2 text-[13px] leading-5">
          <h3 id={`${campaign.id}-allocation`} className="font-semibold text-ink">
            {m.panelAllocation}
          </h3>
          <p className="text-muted">
            {interpolate(m.panelAllocationNote, {
              count: enabled.length,
              holdout: format.percent(holdout / 10000, 0),
            })}
          </p>
        </div>
        <SplitBar
          parts={parts}
          label={interpolate(m.allocationLabel, {
            variants: format.percent((10000 - holdout) / 10000, 0),
            holdout: format.percent(holdout / 10000, 0),
          })}
        />
        <ul className="flex flex-col gap-1 text-[13px] leading-5">
          {enabled.map((entry, index) => (
            <li key={entry.id} className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className={`size-2 shrink-0 rounded-sm ${VARIANT_SWATCHES[index % VARIANT_SWATCHES.length] ?? ''}`}
                />
                <span className="truncate">{entry.name}</span>
              </span>
              <span className="text-muted tabular-nums">{format.percent(entry.allocation / 10000, 1)}</span>
            </li>
          ))}
          <li className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className="size-2 shrink-0 rounded-sm bg-chart-ref" />
              {m.panelHoldout}
            </span>
            <span className="text-muted tabular-nums">{format.percent(holdout / 10000, 1)}</span>
          </li>
        </ul>
      </section>
      <dl className="flex flex-col gap-2 border-t border-line pt-3 text-[13px] leading-5">
        <Fact icon="people" label={m.panelWho}>
          {definition.targeting.platforms.map((platform) => m[`platform_${platform}`]).join(', ')}
          {' ・ '}
          {m[`audience_${definition.targeting.audience}`]}
        </Fact>
        <Fact icon="bolt" label={m.panelWhen}>
          {m[`trigger_${definition.trigger.type}`]}
        </Fact>
        <Fact icon="calendar" label={m.panelPeriod}>
          {periodText(schedule.startAt, schedule.endAt, m, (value) => format.dateTime(value))}
        </Fact>
      </dl>
    </>
  )
}

function periodText(
  startAt: string | undefined,
  endAt: string | undefined,
  m: CampaignText,
  dateTime: (value: string) => string,
): string {
  if (startAt && endAt)
    return interpolate(m.panelPeriodRange, { from: dateTime(startAt), to: dateTime(endAt) })
  if (startAt) return interpolate(m.panelPeriodFrom, { from: dateTime(startAt) })
  if (endAt) return interpolate(m.panelPeriodUntil, { to: dateTime(endAt) })
  return m.panelNoLimit
}

function Fact({ icon, label, children }: { icon: IconName; label: string; children: string | string[] }) {
  return (
    <div className="flex items-baseline gap-3">
      <dt className="flex w-16 shrink-0 items-center gap-1.5 text-muted">
        <Icon name={icon} size={14} />
        {label}
      </dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </div>
  )
}

function PanelResults({ summary, figures }: { summary: CampaignSummary; figures: FiguresView }) {
  const m = useMessages(campaignMessages)
  const format = useFormatters()
  const words = useFiguresWords(summary, figures)
  const row = figuresRowOf(summary, figures)
  return (
    <section aria-labelledby={`${summary.id}-results`} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-2 text-[13px] leading-5">
        <h3 id={`${summary.id}-results`} className="font-semibold text-ink">
          {m.panelResults}
        </h3>
        <Badge>{m.approximate}</Badge>
        <p className="text-muted">{m.panelResultsNote}</p>
      </div>
      {words !== null || !row ? (
        <FiguresCell summary={summary} figures={figures} />
      ) : (
        <dl className="grid grid-cols-3 gap-2">
          {[
            [m.panelExposed, row.variants.exposedProfiles],
            [m.panelClicks, row.variants.clickedProfiles],
            [m.panelConversions, row.variants.conversions],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs leading-4 text-muted">{label}</dt>
              <dd className="text-xl leading-7 font-semibold text-ink tabular-nums">
                {format.number(Number(value))}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}

function PanelActions({
  summary,
  campaign,
  onAction,
  onExport,
}: {
  summary: CampaignSummary
  campaign: Campaign | null
  onAction: (target: RowActionTarget) => void
  onExport: (id: string) => void
}) {
  const m = useMessages(campaignMessages)
  const { can, session, meta, permissions } = useSession()
  const version = campaign?.version ?? summary.version
  const offers = campaign
    ? lifecycleOffers({
        campaign,
        approval: meta?.approval ?? 'required',
        approvalMode: session?.approvalMode ?? 'two_person',
        operatorId: session?.operator.id ?? '',
        permissions,
        unsaved: false,
      })
    : []
  const pause = offers.find((offer) => offer.action === 'pause')
  const row = rowActionsOffered(summary.status, can)
  const items: MenuItem[] = [
    ...(row.duplicate
      ? [
          {
            id: 'duplicate',
            label: m.action_duplicate,
            onSelect: () => {
              onAction({ action: 'duplicate', id: summary.id, version })
            },
          },
        ]
      : []),
    ...(can(['campaign:read', 'segment:read'])
      ? [
          {
            id: 'export',
            label: m.rowExport,
            onSelect: () => {
              onExport(summary.id)
            },
          },
        ]
      : []),
    ...(row.archive
      ? [
          {
            id: 'archive',
            label: m.action_archive,
            danger: true,
            onSelect: () => {
              onAction({ action: 'archive', id: summary.id, version })
            },
          },
        ]
      : []),
  ]
  return (
    <div className="sticky bottom-0 mt-auto flex flex-wrap items-center gap-1.5 border-t border-line bg-canvas px-4 py-3">
      <Link to={`/campaigns/${summary.id}`} className={buttonClasses('secondary', 'md')}>
        {m.rowOpen}
      </Link>
      {can('analytics:read') ? (
        <Link to={`/reports/${summary.id}`} className={buttonClasses('secondary', 'md')}>
          <Icon name="chart" size={14} />
          {m.rowReport}
        </Link>
      ) : null}
      {pause ? (
        <Button
          onClick={() => {
            onAction({ action: 'pause', id: summary.id, version })
          }}
        >
          <Icon name="pause" size={14} />
          {m.action_pause}
        </Button>
      ) : null}
      {items.length > 0 ? <Menu label={m.panelMore} items={items} side="top" /> : null}
    </div>
  )
}
