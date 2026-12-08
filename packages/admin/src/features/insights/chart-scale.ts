export interface LinearScale {
  readonly max: number
  readonly ticks: readonly number[]
  position(value: number): number
}

const NICE_STEPS = [1, 2, 2.5, 5, 10]
const TICK_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10]

function finiteNonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

export function niceMaximum(value: number): number {
  const target = finiteNonNegative(value)
  if (target <= 1) return 1
  const magnitude = 10 ** Math.floor(Math.log10(target))
  const step = NICE_STEPS.find((candidate) => candidate * magnitude >= target) ?? 10
  return step * magnitude
}

function wholeTickStep(raw: number): number {
  if (raw <= 1) return 1
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const steps = magnitude >= 10 ? TICK_STEPS : TICK_STEPS.filter((step) => Number.isInteger(step))
  return (steps.find((step) => step * magnitude >= raw) ?? 10) * magnitude
}

export function linearScale(values: readonly number[], extent: number, tickCount = 4): LinearScale {
  const largest = values.reduce((current, value) => Math.max(current, finiteNonNegative(value)), 0)
  const step = wholeTickStep(largest / tickCount)
  const max = step * tickCount
  const ticks = Array.from({ length: tickCount + 1 }, (_, index) => step * index)
  return {
    max,
    ticks,
    position(value) {
      return (Math.min(finiteNonNegative(value), max) / max) * extent
    },
  }
}

export function bandPositions(count: number, extent: number): number[] {
  if (count <= 0) return []
  if (count === 1) return [extent / 2]
  const step = extent / (count - 1)
  return Array.from({ length: count }, (_, index) => index * step)
}

const NARROW_GLYPH = /[\u0020-\u007e\u00a0-\u024f\u2000-\u206f]/u

export function estimateTextWidth(text: string, fontSize = 12): number {
  let units = 0
  for (const glyph of text) units += NARROW_GLYPH.test(glyph) ? 0.6 : 1
  return Math.ceil(units * fontSize)
}

export interface AxisLabel {
  index: number
  /** Center of the label, moved inward so that the label stays inside the drawing. */
  x: number
}

function centerInside(x: number, width: number, min: number, max: number): number {
  const half = width / 2
  if (max - min <= width) return (min + max) / 2
  return Math.min(Math.max(x, min + half), max - half)
}

function apart(labels: readonly AxisLabel[], widths: readonly number[], gap: number): boolean {
  for (let position = 1; position < labels.length; position += 1) {
    const before = labels[position - 1]
    const after = labels[position]
    if (!before || !after) return false
    const room = after.x - before.x - ((widths[before.index] ?? 0) + (widths[after.index] ?? 0)) / 2
    if (room < gap) return false
  }
  return true
}

/**
 * The category labels to draw, centered on their points and kept inside min..max, so that no two overlap.
 * The first and the last label are kept whenever both fit.
 */
export function axisLabels(
  xs: readonly number[],
  widths: readonly number[],
  min: number,
  max: number,
  gap = 12,
): AxisLabel[] {
  const count = xs.length
  const all = xs.map((x, index) => ({ index, x: centerInside(x, widths[index] ?? 0, min, max) }))
  if (count <= 1) return all
  for (let stride = 1; stride < count; stride += 1) {
    const picked: AxisLabel[] = []
    for (let index = 0; index < count - 1; index += stride) picked.push(all[index] ?? { index, x: 0 })
    const last = all[count - 1] ?? { index: count - 1, x: 0 }
    while (picked.length > 1 && !apart([picked[picked.length - 1] ?? last, last], widths, gap)) picked.pop()
    picked.push(last)
    if (apart(picked, widths, gap)) return picked
  }
  return all.slice(0, 1)
}

export function nearestIndex(xs: readonly number[], x: number): number {
  let best = 0
  xs.forEach((candidate, index) => {
    if (Math.abs(candidate - x) < Math.abs((xs[best] ?? 0) - x)) best = index
  })
  return best
}

/** Moves label positions apart by at least `gap`, keeping them inside 0..limit and in their original order. */
export function spreadApart(positions: readonly number[], gap: number, limit: number): number[] {
  const order = positions.map((_, index) => index).sort((a, b) => (positions[a] ?? 0) - (positions[b] ?? 0))
  const placed = new Array<number>(positions.length).fill(0)
  let previous = Number.NEGATIVE_INFINITY
  for (const index of order) {
    const next = Math.max(positions[index] ?? 0, previous + gap)
    placed[index] = next
    previous = next
  }
  let ceiling = limit
  for (const index of [...order].reverse()) {
    const value = Math.min(placed[index] ?? 0, ceiling)
    placed[index] = value
    ceiling = value - gap
  }
  return placed
}

export function changeRatio(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null
  return (current - previous) / previous
}
