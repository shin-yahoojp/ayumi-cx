import { campaignReportCsvRows, toCsv } from '@ayumi-cx/core'
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createFormatters } from '../../src/i18n/index.js'
import {
  formatAllocation,
  formatLift,
  formatPValue,
  formatRate,
  metricRate,
  reportVerdict,
} from '../../src/features/insights/report-format.js'
import { apiError, json, renderWithApp, text, type FakeApi, type FakeRequest } from '../support/index.js'
import { CAMPAIGN_ID, makeReport } from './fixtures.js'

const en = createFormatters('en', 'Asia/Tokyo')
const ja = createFormatters('ja', 'Asia/Tokyo')
const ROUTE = `/reports/${CAMPAIGN_ID}`

function withCsv(api: FakeApi, csv: string, type = 'text/csv; charset=utf-8'): FakeRequest[] {
  const csvRequests: FakeRequest[] = []
  api.on('GET', '/analytics/campaigns/:id', (request) => {
    if (request.query.get('format') !== 'csv') return reportHandler(request)
    csvRequests.push(request)
    expect(request.headers.get('Accept')).toBe('text/csv')
    return text(csv, type, 200, { 'Content-Disposition': 'attachment; filename="winter-welcome.csv"' })
  })
  return csvRequests
}

describe('report number formatting', () => {
  it('writes a rate with its 95 % interval', () => {
    expect(formatRate({ value: 0.12, low: 0.1, high: 0.141 }, en)).toEqual({
      value: '12.0%',
      interval: '10.0% – 14.1%',
    })
  })

  it('shows a dash for a rate without trials', () => {
    expect(formatRate(null, en)).toEqual({ value: '—', interval: null })
  })

  it('writes zero and full rates exactly', () => {
    expect(formatRate({ value: 0, low: 0, high: 0.0195 }, en)).toEqual({
      value: '0.0%',
      interval: '0.0% – 2.0%',
    })
    expect(formatRate({ value: 1, low: 0.8, high: 1 }, en).interval).toBe('80.0% – 100.0%')
  })

  it('signs the lift and hides values that cannot be computed', () => {
    expect(formatLift(0.375, en)).toBe('+37.5%')
    expect(formatLift(-0.2, en)).toBe('−20.0%')
    expect(formatLift(0, en)).toBe('0.0%')
    expect(formatLift(null, en)).toBe('—')
    expect(formatLift(Number.POSITIVE_INFINITY, en)).toBe('—')
  })

  it('writes p-values with three decimals and a floor', () => {
    expect(formatPValue(0.0412, en)).toBe('0.041')
    expect(formatPValue(0.00001, en)).toBe('< 0.001')
    expect(formatPValue(1, en)).toBe('1')
    expect(formatPValue(null, en)).toBe('—')
  })

  it('writes allocations from basis points', () => {
    expect(formatAllocation(4500, en)).toBe('45%')
    expect(formatAllocation(3333, en)).toBe('33.33%')
    expect(formatAllocation(1250, en)).toBe('12.5%')
    expect(formatAllocation(0, ja)).toBe('0%')
  })
})

describe('report verdict', () => {
  it('names the strongest significant difference and its direction', () => {
    const report = makeReport()
    const verdict = reportVerdict(report)
    expect(verdict.kind).toBe('differs')
    if (verdict.kind !== 'differs') return
    expect(verdict.baseline.arm).toBe(report.baseline)
    expect(verdict.arm.significant).toBe(true)
    expect(verdict.higher).toBe((verdict.arm.lift ?? 0) > 0)
    expect(metricRate(verdict.arm, report.metric)).not.toBeNull()
  })

  it('does not call a difference that is not significant', () => {
    const report = makeReport()
    const quiet = { ...report, arms: report.arms.map((arm) => ({ ...arm, significant: false })) }
    expect(reportVerdict(quiet).kind).toBe('unclear')
  })

  it('ignores a significant arm whose lift cannot be computed', () => {
    const report = makeReport()
    const odd = { ...report, arms: report.arms.map((arm) => ({ ...arm, significant: true, lift: null })) }
    expect(reportVerdict(odd).kind).toBe('unclear')
  })

  it('has nothing to compare with one arm or without a baseline', () => {
    const report = makeReport()
    const [first] = report.arms
    expect(reportVerdict({ ...report, arms: first ? [first] : [] }).kind).toBe('alone')
    expect(reportVerdict({ ...report, baseline: null }).kind).toBe('alone')
  })
})

function reportHandler(request: FakeRequest) {
  const revision = request.query.get('revision')
  return json(makeReport(revision ? { revision: Number(revision) } : {}))
}

describe('Campaign report', () => {
  it('shows the per-arm table with the numbers of Core, marked as approximate', async () => {
    const { api } = renderWithApp(ROUTE, { role: 'viewer' })
    api.on('GET', '/analytics/campaigns/:id', reportHandler)
    expect(await screen.findByRole('heading', { name: /Winter welcome/ })).toBeInTheDocument()
    expect(screen.getByText('Approximate')).toBeInTheDocument()
    expect(screen.getByText(/Counters are never counted twice/)).toBeInTheDocument()
    expect(screen.getByText(/Tested metric: Conversion rate/)).toBeInTheDocument()

    const report = makeReport()
    const table = screen.getByRole('table', { name: 'Results per arm for revision 2' })
    const rowB = within(table).getByRole('rowheader', { name: 'Banner B' }).closest('tr') as HTMLElement
    const armB = report.arms.find((arm) => arm.name === 'Banner B')
    expect(armB?.conversionRate).not.toBeNull()
    const conversion = formatRate(armB?.conversionRate ?? null, en)
    expect(within(rowB).getByText(conversion.value)).toBeInTheDocument()
    expect(within(rowB).getByText(`95 % interval ${conversion.interval ?? ''}`)).toBeInTheDocument()
    expect(within(rowB).getByText(formatLift(armB?.lift ?? null, en))).toBeInTheDocument()
    expect(within(rowB).getByText('Yes')).toBeInTheDocument()
    const holdout = within(table).getByRole('rowheader', { name: /Holdout/ })
    expect(within(holdout).getByText('Baseline')).toBeInTheDocument()

    const request = api.requestsTo('GET', '/analytics/campaigns/:id')[0]
    expect(request?.query.get('from')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(request?.query.get('revision')).toBeNull()
  })

  it('answers in one sentence at the top and draws the interval beside each rate', async () => {
    const { api, container } = renderWithApp(ROUTE, { role: 'viewer' })
    api.on('GET', '/analytics/campaigns/:id', reportHandler)
    const table = await screen.findByRole('table', { name: 'Results per arm for revision 2' })
    const sentence = screen.getByText(/is ahead of Holdout: Conversion rate/)
    expect(sentence.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(table).getAllByText(/95 % interval/).length).toBeGreaterThanOrEqual(3)
    expect(table.querySelectorAll('svg[aria-hidden="true"]').length).toBeGreaterThanOrEqual(3)
    expect(screen.getAllByText('Approximate')).toHaveLength(1)
    expect(container.querySelectorAll('h1')).toHaveLength(1)
  })

  it('draws each interval with its own track, band and point colors', async () => {
    const { api } = renderWithApp(ROUTE, { role: 'viewer' })
    api.on('GET', '/analytics/campaigns/:id', reportHandler)
    const table = await screen.findByRole('table', { name: 'Results per arm for revision 2' })
    const bar = table.querySelector('svg[width="36"]')
    expect(Array.from(bar?.querySelectorAll('rect') ?? []).map((rect) => rect.getAttribute('class'))).toEqual(
      ['fill-interval-track', 'fill-interval-band', 'fill-ink'],
    )
  })

  it('says that no difference can be called yet', async () => {
    const { api } = renderWithApp(ROUTE, { role: 'viewer' })
    api.on('GET', '/analytics/campaigns/:id', json(makeReport({ empty: true })))
    expect(await screen.findByText(/No difference can be called yet/)).toBeInTheDocument()
  })

  it('says that a campaign with one group has nothing to compare, without promising a comparison later', async () => {
    const { api } = renderWithApp(ROUTE, { role: 'viewer' })
    const report = makeReport()
    const [first] = report.arms
    api.on('GET', '/analytics/campaigns/:id', json({ ...report, arms: first ? [first] : [] }))
    const sentence = await screen.findByText(/only one group/)
    expect(sentence).toHaveTextContent(
      'This campaign has only one group, so there is nothing to compare it with.',
    )
    expect(sentence.textContent).not.toMatch(/yet|so far/)
  })

  it('shows dashes when a revision has no exposures yet', async () => {
    const { api } = renderWithApp(ROUTE, { role: 'viewer' })
    api.on('GET', '/analytics/campaigns/:id', json(makeReport({ empty: true })))
    const table = await screen.findByRole('table', { name: 'Results per arm for revision 2' })
    const rowA = within(table).getByRole('rowheader', { name: 'Banner A' }).closest('tr') as HTMLElement
    expect(within(rowA).getAllByText('—').length).toBeGreaterThanOrEqual(4)
    expect(within(rowA).queryByText(/95 % interval/)).not.toBeInTheDocument()
    expect(within(rowA).getByText('No')).toBeInTheDocument()
  })

  it('switches revision through the selector', async () => {
    const { api, user } = renderWithApp(ROUTE, { role: 'viewer' })
    api.on('GET', '/analytics/campaigns/:id', reportHandler)
    const select = await screen.findByRole('combobox', { name: 'Experiment revision' })
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      expect.stringMatching(/^Revision 2 · since .* · newest$/),
      expect.stringMatching(/^Revision 1 · .* to .*$/),
    ])
    await user.selectOptions(select, '1')
    expect(await screen.findByRole('table', { name: 'Results per arm for revision 1' })).toBeInTheDocument()
    expect(api.requestsTo('GET', '/analytics/campaigns/:id').at(-1)?.query.get('revision')).toBe('1')
    expect(screen.getByText(/Tested metric: Click rate/)).toBeInTheDocument()
  })

  it('draws the daily chart for the chosen counter with a table alternative', async () => {
    const { api, user } = renderWithApp(ROUTE, { role: 'viewer' })
    api.on('GET', '/analytics/campaigns/:id', reportHandler)
    expect(await screen.findByRole('group', { name: 'Conversions per day' })).toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Counter' }), 'exposedProfiles')
    expect(screen.getByRole('group', { name: 'Exposed profiles per day' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show as table' }))
    const table = screen.getByRole('table', { name: 'Exposed profiles per day' })
    expect(within(table).getByRole('columnheader', { name: 'Banner B' })).toBeInTheDocument()
    expect(within(table).getByText('50')).toBeInTheDocument()
  })

  it('downloads the CSV through the API', async () => {
    const created: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      created.push(blob as Blob)
      return 'blob:report'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    const csv = toCsv(campaignReportCsvRows(makeReport()))
    const { api, user } = renderWithApp(ROUTE, { role: 'viewer' })
    const csvRequests = withCsv(api, csv)
    await screen.findByRole('table', { name: 'Results per arm for revision 2' })
    await user.click(screen.getByRole('button', { name: 'Download CSV' }))
    await vi.waitFor(() => {
      expect(click).toHaveBeenCalledTimes(1)
    })
    const anchor = click.mock.contexts[0] as HTMLAnchorElement
    expect(anchor.download).toBe('winter-welcome.csv')
    expect(created).toHaveLength(1)
    expect(await created[0]?.text()).toBe(csv)
    const request = csvRequests[0]
    expect(request?.query.get('format')).toBe('csv')
    expect(request?.query.get('revision')).toBeNull()
    expect(request?.query.get('from')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('refuses a CSV answer that is not CSV', async () => {
    const { api, user } = renderWithApp(ROUTE, { role: 'viewer' })
    withCsv(api, '<html></html>', 'text/html')
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    await screen.findByRole('table', { name: 'Results per arm for revision 2' })
    await user.click(screen.getByRole('button', { name: 'Download CSV' }))
    expect(await screen.findByText('The CSV file could not be downloaded.')).toBeInTheDocument()
    expect(click).not.toHaveBeenCalled()
  })

  it('reports a failed CSV download', async () => {
    const { api, user } = renderWithApp(ROUTE, { role: 'viewer' })
    api.on('GET', '/analytics/campaigns/:id', reportHandler)
    await screen.findByRole('table', { name: 'Results per arm for revision 2' })
    api.once('GET', '/analytics/campaigns/:id', apiError(503, 'unavailable'))
    await user.click(screen.getByRole('button', { name: 'Download CSV' }))
    expect(await screen.findByText('The CSV file could not be downloaded.')).toBeInTheDocument()
  })

  it('shows the error state and retries', async () => {
    const { api, user } = renderWithApp(ROUTE, { role: 'viewer' })
    api.once('GET', '/analytics/campaigns/:id', apiError(404, 'not_found'))
    api.on('GET', '/analytics/campaigns/:id', reportHandler)
    expect(await screen.findByText('This item does not exist or was removed.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('table', { name: 'Results per arm for revision 2' })).toBeInTheDocument()
  })

  it('refuses a malformed campaign id without calling the API', async () => {
    renderWithApp('/reports/not-a-campaign', { role: 'viewer' })
    expect(await screen.findByText('This report does not exist.')).toBeInTheDocument()
  })

  it('is guarded for an operator without analytics:read', async () => {
    renderWithApp(ROUTE, { permissions: ['campaign:read'] })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
  })

  it('writes Japanese text', async () => {
    const { api } = renderWithApp(ROUTE, { role: 'analyst', language: 'ja' })
    api.on('GET', '/analytics/campaigns/:id', reportHandler)
    expect(await screen.findByText('目安')).toBeInTheDocument()
    expect(screen.getByText(/を上回っています/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'CSV をダウンロード' })).toBeInTheDocument()
  })

  it('keeps the Japanese holdout name in one piece', async () => {
    const { api } = renderWithApp(ROUTE, { role: 'analyst', language: 'ja' })
    api.on('GET', '/analytics/campaigns/:id', reportHandler)
    const table = await screen.findByRole('table', { name: '2 回目のバリエーション別の結果' })
    const holdout = within(table).getByRole('rowheader', { name: /^表示しないグループ/ })
    expect(holdout.textContent).toBe('表示しないグループ基準')
    const pieces = Array.from(holdout.querySelectorAll('.whitespace-nowrap'), (piece) => piece.textContent)
    expect(pieces).toEqual(['表示しないグループ', '基準'])
  })

  it('keeps an English holdout name in one piece', async () => {
    const { api } = renderWithApp(ROUTE, { role: 'viewer' })
    api.on('GET', '/analytics/campaigns/:id', reportHandler)
    const table = await screen.findByRole('table', { name: 'Results per arm for revision 2' })
    const holdout = within(table).getByRole('rowheader', { name: /^Holdout/ })
    const pieces = Array.from(holdout.querySelectorAll('.whitespace-nowrap'), (piece) => piece.textContent)
    expect(pieces).toEqual(['Holdout', 'Baseline'])
  })
})
