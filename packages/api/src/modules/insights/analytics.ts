import {
  BUILT_IN_EVENT_KEY_SOURCE,
  CUSTOM_EVENT_KEY_SOURCE,
  HOLDOUT_ARM,
  MAX_ALLOCATION,
  MAX_TOP_CUSTOM_EVENTS,
  OTHER_CUSTOM_EVENT_KEY,
  buildCampaignReport,
  campaignIdSchema,
  campaignReportCsvRows,
  campaignReportQuerySchema,
  dateRangeQuerySchema,
  pageQuerySchema,
  toCsv,
} from '@ayumi-cx/core'
import type {
  ArmCounters,
  CampaignReportRow,
  LiveCampaign,
  OverviewDay,
  OverviewResponse,
  RevisionInfo,
} from '@ayumi-cx/core'
import { z } from 'zod'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError } from '../../kernel/http/errors.js'
import { json, page, parseParam, parseQuery } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { requireOperator } from '../../kernel/security/access.js'
import { nullMap } from '../../storage/documents.js'
import type { ArmTotals } from '../../storage/statistics.js'
import type { ModuleDeps } from '../deps.js'
import { resolveDayRange } from './dates.js'
import { decodeCursor, encodeCursor } from './shared.js'

function holdoutShare(campaign: LiveCampaign): number {
  const allocated = campaign.definition.variants.reduce((total, variant) => total + variant.allocation, 0)
  return Math.max(0, MAX_ALLOCATION - allocated)
}

export const CSV_CONTENT_TYPE = 'text/csv; charset=utf-8'
const EVENT_FIELD_PREFIX = 'e:'
const CUSTOM_KEY_PREFIX = 'custom:'
const REPORT_ROW_CURSOR = 'r1'
const REPORT_EVENT_KEY_PATTERN = new RegExp(
  `^(?:${BUILT_IN_EVENT_KEY_SOURCE}|${OTHER_CUSTOM_EVENT_KEY}|${CUSTOM_EVENT_KEY_SOURCE})$`,
)
const COUNTER_FIELDS = [
  'exposures',
  'impressions',
  'clicks',
  'dismissals',
  'conversions',
  'exposedProfiles',
  'clickedProfiles',
] as const satisfies readonly (keyof ArmCounters)[]

const rowCursorSchema = z.strictObject({
  p: z.int().min(-1_000_000).max(1_000_000),
  i: campaignIdSchema,
})

export function emptyCounters(): ArmCounters {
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

function addCounters(target: ArmCounters, source: Partial<ArmCounters>): void {
  for (const field of COUNTER_FIELDS) {
    const value = source[field]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) target[field] += value
  }
}

function overviewDay(day: string, fields: Readonly<Record<string, number>>): OverviewDay {
  const byEvent = nullMap<number>()
  let events = 0
  for (const name of Object.keys(fields)) {
    if (!name.startsWith(EVENT_FIELD_PREFIX)) continue
    const key = name.slice(EVENT_FIELD_PREFIX.length)
    const count = fields[name] ?? 0
    if (!REPORT_EVENT_KEY_PATTERN.test(key) || count <= 0) continue
    byEvent[key] = count
    events += count
  }
  return {
    day,
    events,
    activeProfiles: Math.max(0, fields.activeProfiles ?? 0),
    newProfiles: Math.max(0, fields.newProfiles ?? 0),
    sessions: Math.max(0, fields.sessions ?? 0),
    byEvent,
  }
}

function topCustomEvents(days: readonly OverviewDay[]): OverviewResponse['topCustomEvents'] {
  const totals = new Map<string, number>()
  for (const day of days) {
    for (const key of Object.keys(day.byEvent)) {
      if (!key.startsWith(CUSTOM_KEY_PREFIX)) continue
      const name = key.slice(CUSTOM_KEY_PREFIX.length)
      totals.set(name, (totals.get(name) ?? 0) + (day.byEvent[key] ?? 0))
    }
  }
  return [...totals]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, MAX_TOP_CUSTOM_EVENTS)
}

function newestRevision(revisions: readonly RevisionInfo[]): number | null {
  let newest: number | null = null
  for (const revision of revisions) {
    if (newest === null || revision.revision > newest) newest = revision.revision
  }
  return newest
}

function compareLive(a: LiveCampaign, b: LiveCampaign): number {
  const priority = b.definition.priority - a.definition.priority
  if (priority !== 0) return priority
  return a.campaignId < b.campaignId ? -1 : a.campaignId > b.campaignId ? 1 : 0
}

function afterCursor(campaign: LiveCampaign, cursor: { p: number; i: string }): boolean {
  const priority = campaign.definition.priority
  if (priority !== cursor.p) return priority < cursor.p
  return campaign.campaignId > cursor.i
}

export function analyticsRoutes(deps: ModuleDeps): RouteDefinition[] {
  const { statistics, campaigns } = deps.repositories
  const access = requireOperator('analytics:read', { apiKey: true })

  async function overview(c: ApiContext): Promise<Response> {
    const query = parseQuery(c, dateRangeQuerySchema)
    const range = resolveDayRange(query, deps.clock.now(), deps.config.timezone)
    const stored = await statistics.daily(range.fromDay, range.toDay)
    const byDay = new Map(stored.map((entry) => [entry.day, entry.fields]))
    const days = range.days.map((day) => overviewDay(day, byDay.get(day) ?? {}))
    const response: OverviewResponse = {
      from: range.from,
      to: range.to,
      timezone: deps.config.timezone,
      days,
      topCustomEvents: topCustomEvents(days),
    }
    return json(c, response)
  }

  async function reportRow(campaign: LiveCampaign): Promise<CampaignReportRow> {
    const revision = campaign.live.experimentRevision
    const loaded = await campaigns.get(campaign.campaignId)
    const info = loaded?.campaign.revisions.find((entry) => entry.revision === revision)
    const totals = await statistics.campaignTotals(campaign.campaignId, revision)
    const variants = emptyCounters()
    const holdout = emptyCounters()
    for (const entry of totals) addCounters(entry.arm === HOLDOUT_ARM ? holdout : variants, entry.counters)
    return {
      campaignId: campaign.campaignId,
      name: campaign.name,
      status: loaded?.campaign.status ?? campaign.status,
      revision,
      startedAt: info?.startedAt ?? campaign.live.publishedAt,
      variants,
      holdout,
      holdoutBasisPoints: holdoutShare(campaign),
    }
  }

  async function campaignRows(c: ApiContext): Promise<Response> {
    const query = parseQuery(c, pageQuerySchema)
    const cursor =
      query.cursor === undefined ? null : decodeCursor(REPORT_ROW_CURSOR, query.cursor, rowCursorSchema)
    const live = await deps.liveSet.get()
    const ordered = [...live.campaigns].sort(compareLive)
    const remaining = cursor === null ? ordered : ordered.filter((campaign) => afterCursor(campaign, cursor))
    const selected = remaining.slice(0, query.limit)
    const items: CampaignReportRow[] = []
    for (const campaign of selected) items.push(await reportRow(campaign))
    const last = selected.at(-1)
    const next =
      last === undefined || remaining.length <= selected.length
        ? null
        : encodeCursor(REPORT_ROW_CURSOR, { p: last.definition.priority, i: last.campaignId })
    return json(c, page(items, next))
  }

  async function campaignReport(c: ApiContext): Promise<Response> {
    const id = parseParam(c, 'id', campaignIdSchema)
    const query = parseQuery(c, campaignReportQuerySchema)
    const range = resolveDayRange(query, deps.clock.now(), deps.config.timezone)
    const loaded = await campaigns.get(id)
    if (loaded === null) throw new ApiError('not_found')
    const { campaign } = loaded
    const revision = query.revision ?? newestRevision(campaign.revisions)
    if (revision === null || !campaign.revisions.some((entry) => entry.revision === revision)) {
      throw new ApiError('not_found')
    }
    const totals: ArmTotals[] = await statistics.campaignTotals(id, revision)
    const daily = await statistics.campaignDaily(id, revision, range.fromDay, range.toDay)
    const report = buildCampaignReport({
      campaignId: id,
      name: campaign.name,
      revisions: campaign.revisions,
      revision,
      totals,
      daily,
      from: range.fromDay,
      to: range.toDay,
    })
    if (report === null) throw new ApiError('not_found')
    if (query.format !== 'csv') return json(c, report)
    return c.body(toCsv(campaignReportCsvRows(report)), 200, {
      'Content-Type': CSV_CONTENT_TYPE,
      'Content-Disposition': `attachment; filename="ayumi-report-${id}-r${String(revision)}.csv"`,
    })
  }

  return [
    { method: 'GET', path: '/v1/admin/analytics/overview', access, handler: overview },
    { method: 'GET', path: '/v1/admin/analytics/campaigns', access, handler: campaignRows },
    { method: 'GET', path: '/v1/admin/analytics/campaigns/:id', access, handler: campaignReport },
  ]
}
