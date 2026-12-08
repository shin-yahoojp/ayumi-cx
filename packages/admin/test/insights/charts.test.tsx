import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BarChart, LineChart } from '../../src/features/insights/charts.js'
import {
  axisLabels,
  bandPositions,
  changeRatio,
  estimateTextWidth,
  linearScale,
  nearestIndex,
  niceMaximum,
  spreadApart,
} from '../../src/features/insights/chart-scale.js'
import { renderWithApp } from '../support/index.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('chart scales', () => {
  it('rounds the maximum up to a readable value', () => {
    expect(niceMaximum(0)).toBe(1)
    expect(niceMaximum(-5)).toBe(1)
    expect(niceMaximum(Number.NaN)).toBe(1)
    expect(niceMaximum(Number.POSITIVE_INFINITY)).toBe(1)
    expect(niceMaximum(1)).toBe(1)
    expect(niceMaximum(7)).toBe(10)
    expect(niceMaximum(13)).toBe(20)
    expect(niceMaximum(240)).toBe(250)
    expect(niceMaximum(4100)).toBe(5000)
    expect(niceMaximum(1000)).toBe(1000)
  })

  it('maps values linearly and clamps what lies outside the domain', () => {
    const scale = linearScale([0, 30, 80], 200)
    expect(scale.max).toBe(80)
    expect(scale.ticks).toEqual([0, 20, 40, 60, 80])
    expect(scale.position(0)).toBe(0)
    expect(scale.position(40)).toBe(100)
    expect(scale.position(100)).toBe(200)
    expect(scale.position(500)).toBe(200)
    expect(scale.position(-3)).toBe(0)
    expect(scale.position(Number.NaN)).toBe(0)
  })

  it('handles an all-zero series without dividing by zero', () => {
    const scale = linearScale([0, 0], 100)
    expect(scale.max).toBe(4)
    expect(scale.ticks).toEqual([0, 1, 2, 3, 4])
    expect(scale.position(0)).toBe(0)
  })

  it('keeps every tick a distinct whole number so that counts never show repeated labels', () => {
    for (const largest of [0, 1, 2, 3, 5, 7, 9, 11, 37, 99, 240, 4100]) {
      const { ticks, max } = linearScale([largest], 100)
      expect(
        ticks.every((tick) => Number.isInteger(tick)),
        String(largest),
      ).toBe(true)
      expect(new Set(ticks).size).toBe(ticks.length)
      expect(max).toBeGreaterThanOrEqual(largest)
    }
    expect(linearScale([240], 100).ticks).toEqual([0, 60, 120, 180, 240])
  })

  it('spreads categories over the width', () => {
    expect(bandPositions(0, 100)).toEqual([])
    expect(bandPositions(1, 100)).toEqual([50])
    expect(bandPositions(3, 100)).toEqual([0, 50, 100])
  })

  it('estimates label widths with wide glyphs for Japanese text', () => {
    expect(estimateTextWidth('')).toBe(0)
    expect(estimateTextWidth('12/03')).toBe(36)
    expect(estimateTextWidth('今日')).toBe(24)
    expect(estimateTextWidth('12/03(木)')).toBe(Math.ceil(7 * 0.6 * 12 + 12))
    expect(estimateTextWidth('ab', 20)).toBe(24)
  })

  it('picks category labels that never overlap and stay inside the drawing', () => {
    const gap = 12
    for (const count of [2, 3, 7, 14, 30, 31, 60, 90, 93]) {
      for (const plot of [200, 300, 700, 1100, 1700]) {
        const labels = Array.from({ length: count }, (_, index) =>
          index === count - 1 ? '今日' : 'Wed, 12/02',
        )
        const widths = labels.map((label) => estimateTextWidth(label))
        const xs = bandPositions(count, plot)
        const shown = axisLabels(xs, widths, -40, plot + 12, gap)
        const where = `${String(count)} in ${String(plot)}`
        expect(shown[0]?.index, where).toBe(0)
        expect(shown.at(-1)?.index, where).toBe(count - 1)
        for (const label of shown) {
          const half = (widths[label.index] ?? 0) / 2
          expect(label.x - half, where).toBeGreaterThanOrEqual(-40)
          expect(label.x + half, where).toBeLessThanOrEqual(plot + 12)
        }
        for (let position = 1; position < shown.length; position += 1) {
          const before = shown[position - 1] ?? { index: 0, x: 0 }
          const after = shown[position] ?? { index: 0, x: 0 }
          const room = after.x - before.x - ((widths[before.index] ?? 0) + (widths[after.index] ?? 0)) / 2
          expect(room, where).toBeGreaterThanOrEqual(gap)
        }
      }
    }
    const week = axisLabels(bandPositions(7, 600), new Array<number>(7).fill(72), -50, 720)
    expect(week.map((label) => label.index)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(week[0]?.x).toBe(0)
    expect(axisLabels(bandPositions(7, 300), new Array<number>(7).fill(72), -50, 312).length).toBeLessThan(7)
    expect(axisLabels([], [], 0, 100)).toEqual([])
    expect(axisLabels([50], [400], 0, 100)).toEqual([{ index: 0, x: 50 }])
    expect(axisLabels([0, 10], [100, 100], 0, 300)).toEqual([{ index: 0, x: 50 }])
  })

  it('finds the nearest category and keeps end labels apart inside the plot', () => {
    expect(nearestIndex([0, 50, 100], 60)).toBe(1)
    expect(nearestIndex([0, 50, 100], 200)).toBe(2)
    expect(nearestIndex([0, 50, 100], -20)).toBe(0)
    expect(spreadApart([100, 105], 16, 220)).toEqual([100, 116])
    expect(spreadApart([215, 218], 16, 220)).toEqual([204, 220])
    expect(spreadApart([50, 10], 16, 220)).toEqual([50, 10])
  })

  it('computes the change against the preceding period, without a ratio from nothing', () => {
    expect(changeRatio(110, 100)).toBeCloseTo(0.1)
    expect(changeRatio(50, 100)).toBeCloseTo(-0.5)
    expect(changeRatio(100, 100)).toBe(0)
    expect(changeRatio(5, 0)).toBeNull()
    expect(changeRatio(Number.NaN, 4)).toBeNull()
  })
})

const series = [
  { id: 'events', label: 'Events', values: [3, 12, 7] },
  { id: 'sessions', label: 'Sessions', values: [1, 4, 2] },
]
const categories = ['Dec 1', 'Dec 2', 'Dec 3']

function liveText(): string {
  return Array.from(document.querySelectorAll('[aria-live="polite"]'))
    .map((node) => node.textContent)
    .join(' ')
}

function chartSvg(name: string): SVGSVGElement {
  return screen.getByRole('group', { name }) as unknown as SVGSVGElement
}

describe('LineChart', () => {
  it('offers a data table as a text alternative', async () => {
    const { user } = renderWithApp(
      <LineChart title="Activity" categories={categories} series={series} formatValue={String} width={640} />,
    )
    expect(screen.getByRole('group', { name: 'Activity' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show as table' }))
    const table = screen.getByRole('table', { name: 'Activity' })
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(4)
    expect(within(rows[2] as HTMLElement).getByRole('rowheader', { name: 'Dec 2' })).toBeInTheDocument()
    expect(within(rows[2] as HTMLElement).getByText('12')).toBeInTheDocument()
    expect(within(rows[2] as HTMLElement).getByText('4')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show as chart' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Show as chart' }))
    expect(screen.getByRole('group', { name: 'Activity' })).toBeInTheDocument()
  })

  it('lets the keyboard reach every point with one tab stop', async () => {
    const { user } = renderWithApp(
      <LineChart title="Activity" categories={categories} series={series} formatValue={String} width={640} />,
    )
    const chart = screen.getByRole('group', { name: 'Activity' })
    const focusable = chart.querySelectorAll('[tabindex="0"]')
    expect(focusable).toHaveLength(1)
    expect(screen.queryByText('Use the arrow keys to move between points.')).not.toBeInTheDocument()
    await user.tab()
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('img', { name: 'Events, Dec 1: 3' }))
    expect(screen.getByText('Use the arrow keys to move between points.')).toBeInTheDocument()
    await user.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(screen.getByRole('img', { name: 'Events, Dec 2: 12' }))
    expect(liveText()).not.toContain('Events, Dec 2: 12')
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(screen.getByRole('img', { name: 'Sessions, Dec 2: 4' }))
    await user.keyboard('{End}')
    expect(document.activeElement).toBe(screen.getByRole('img', { name: 'Sessions, Dec 3: 2' }))
    await user.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(screen.getByRole('img', { name: 'Sessions, Dec 3: 2' }))
    await user.keyboard('{Home}{ArrowUp}')
    expect(document.activeElement).toBe(screen.getByRole('img', { name: 'Events, Dec 1: 3' }))
    await user.tab()
    expect(screen.queryByText('Use the arrow keys to move between points.')).not.toBeInTheDocument()
  })

  it('draws at its own width so that text keeps one size', () => {
    for (const width of [358, 640, 1100, 1500]) {
      const { unmount } = renderWithApp(
        <LineChart
          title="Activity"
          categories={categories}
          series={series}
          formatValue={String}
          width={width}
          tall
        />,
      )
      const svg = chartSvg('Activity')
      const height = width >= 520 ? 292 : 220
      expect(svg.getAttribute('width')).toBe(String(width))
      expect(svg.getAttribute('height')).toBe(String(height))
      expect(svg.getAttribute('viewBox')).toBe(`0 0 ${String(width)} ${String(height)}`)
      const sizes = Array.from(svg.querySelectorAll('text')).map((text) => text.getAttribute('font-size'))
      expect(sizes.length).toBeGreaterThan(0)
      expect(new Set(sizes)).toEqual(new Set(['12']))
      unmount()
    }
  })

  it('measures its container when no width is given', () => {
    const observed: Element[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(element: Element) {
          observed.push(element)
        }
        disconnect() {
          observed.length = 0
        }
      },
    )
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(812)
    renderWithApp(<LineChart title="Activity" categories={categories} series={series} formatValue={String} />)
    expect(chartSvg('Activity').getAttribute('width')).toBe('812')
    expect(observed).toHaveLength(1)
  })

  it('names the lines at their ends when wide and with a legend when narrow', () => {
    const { unmount } = renderWithApp(
      <LineChart title="Activity" categories={categories} series={series} formatValue={String} width={800} />,
    )
    const svg = chartSvg('Activity')
    expect(within(svg as unknown as HTMLElement).getByText('Sessions')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Legend' })).not.toBeInTheDocument()
    unmount()
    renderWithApp(
      <LineChart title="Activity" categories={categories} series={series} formatValue={String} width={358} />,
    )
    const legend = screen.getByRole('list', { name: 'Legend' })
    expect(
      within(legend)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Events', 'Sessions'])
  })

  it('marks the unfinished day, the peak and the comparison line', () => {
    renderWithApp(
      <LineChart
        title="Activity"
        categories={categories}
        series={[
          series[0] ?? { id: 'none', label: '', values: [] },
          { id: 'previous', label: 'Previous 3 days', values: [5, 5, 5], reference: true },
        ]}
        formatValue={String}
        width={800}
        partialLast
        showPeak
      />,
    )
    expect(screen.getByText('Today is still being counted (dotted)')).toBeInTheDocument()
    const svg = chartSvg('Activity')
    const texts = Array.from(svg.querySelectorAll('text')).map((text) => text.textContent)
    expect(texts).toContain('Today')
    expect(texts).toContain('Peak in this period: 12')
    const dashes = Array.from(svg.querySelectorAll('polyline')).map((line) =>
      line.getAttribute('stroke-dasharray'),
    )
    expect(dashes).toContain('2 4')
    expect(dashes).toContain('5 4')
    expect(svg.querySelector('.text-chart-ref')).not.toBeNull()
  })

  it('follows the pointer to the nearest day and shows every value there', () => {
    renderWithApp(
      <LineChart title="Activity" categories={categories} series={series} formatValue={String} width={800} />,
    )
    const svg = chartSvg('Activity')
    fireEvent.pointerMove(svg, { clientX: 790 })
    const texts = Array.from(svg.querySelectorAll('text')).map((text) => text.textContent)
    expect(texts).toEqual(expect.arrayContaining(['Dec 3', '7', '2']))
    expect(liveText()).toBe('')
    fireEvent.pointerLeave(svg)
    expect(svg.querySelectorAll('text').length).toBeLessThan(texts.length)
  })

  it('announces the readout of a narrow chart for the keyboard but not while the pointer moves', async () => {
    const { user } = renderWithApp(
      <LineChart title="Activity" categories={categories} series={series} formatValue={String} width={358} />,
    )
    fireEvent.pointerMove(chartSvg('Activity'), { clientX: 340 })
    const readout = screen.getByText('Dec 3 · Events 7 · Sessions 2', { selector: 'p' })
    expect(readout).toHaveAttribute('aria-live', 'off')
    fireEvent.pointerLeave(chartSvg('Activity'))
    await user.tab()
    await user.tab()
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByText('Dec 2 · Events 12 · Sessions 4', { selector: 'p' })).toHaveAttribute(
      'aria-live',
      'polite',
    )
  })

  it('writes the values of the day above a narrow chart instead of a tooltip', async () => {
    const { user } = renderWithApp(
      <LineChart title="Activity" categories={categories} series={series} formatValue={String} width={358} />,
    )
    await user.tab()
    await user.tab()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByText('Dec 2 · Events 12 · Sessions 4', { selector: 'p' })).toBeVisible()
    expect(chartSvg('Activity').querySelector('rect')).toBeNull()
  })

  it('says so when there is no data', () => {
    renderWithApp(<LineChart title="Activity" categories={[]} series={series} formatValue={String} />)
    expect(screen.getByText('No data for this period.')).toBeInTheDocument()
  })

  it('writes Japanese text', () => {
    renderWithApp(
      <LineChart title="推移" categories={categories} series={series} formatValue={String} partialLast />,
      {
        language: 'ja',
      },
    )
    expect(screen.getByRole('button', { name: '表で見る' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Events、Dec 1: 3' })).toBeInTheDocument()
    expect(screen.getByText('今日は集計の途中です(点線)')).toBeInTheDocument()
  })
})

describe('BarChart', () => {
  it('names each row and moves with the arrow keys', async () => {
    const { user } = renderWithApp(
      <BarChart
        title="Top custom events"
        categories={['signup', 'purchase']}
        series={[{ id: 'count', label: 'Events', values: [40, 10] }]}
        formatValue={String}
      />,
    )
    await user.tab()
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('img', { name: 'Events, signup: 40' }))
    await user.keyboard('{ArrowDown}{ArrowRight}')
    expect(document.activeElement).toBe(screen.getByRole('img', { name: 'Events, purchase: 10' }))
    expect(liveText()).not.toContain('Events, purchase: 10')
    const widths = screen
      .getAllByRole('img')
      .map((row) => Number(row.querySelector('rect')?.getAttribute('width')))
    expect(widths).toEqual([100, 25])
    await user.click(screen.getByRole('button', { name: 'Show as table' }))
    expect(screen.getByRole('rowheader', { name: 'purchase' })).toBeInTheDocument()
  })

  it('draws ten rows and keeps the rest in the table', async () => {
    const names = Array.from({ length: 12 }, (_, index) => `event_${String(index)}`)
    const { user } = renderWithApp(
      <BarChart
        title="Top custom events"
        categories={names}
        series={[{ id: 'count', label: 'Events', values: names.map((_, index) => 120 - index) }]}
        formatValue={String}
      />,
    )
    expect(screen.getAllByRole('img')).toHaveLength(10)
    await user.click(screen.getByRole('button', { name: 'Show as table' }))
    expect(screen.getByRole('rowheader', { name: 'event_11' })).toBeInTheDocument()
  })
})
