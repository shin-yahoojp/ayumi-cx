import type { Rate } from '../model/index.js'

export interface Proportion {
  successes: number
  trials: number
}

export interface ProportionTest {
  z: number
  pValue: number
}

const Z_95 = 1.959963984540054
const SQRT_PI = 1.7724538509055159
const SERIES_LIMIT = 2.5
const MAX_SERIES_TERMS = 500
const FRACTION_TERMS = 120

function isCount(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

function normalized(input: Proportion): Proportion | null {
  if (!isCount(input.successes) || !isCount(input.trials) || input.trials === 0) return null
  return { successes: Math.min(input.successes, input.trials), trials: input.trials }
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value))
}

export function wilsonInterval(successes: number, trials: number): Rate | null {
  const input = normalized({ successes, trials })
  if (input === null) return null
  const n = input.trials
  const p = input.successes / n
  const z2 = Z_95 * Z_95
  const denominator = 1 + z2 / n
  const centre = (p + z2 / (2 * n)) / denominator
  const half = (Z_95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator
  const low = input.successes === 0 ? 0 : clampUnit(centre - half)
  const high = input.successes === n ? 1 : clampUnit(centre + half)
  return { value: p, low, high }
}

function erfSeries(x: number): number {
  let term = x
  let sum = x
  for (let n = 0; n < MAX_SERIES_TERMS; n += 1) {
    term *= (2 * x * x) / (2 * n + 3)
    sum += term
    if (term < sum * 1e-17) break
  }
  return (2 / SQRT_PI) * Math.exp(-x * x) * sum
}

function erfcFraction(x: number): number {
  let fraction = 1
  for (let k = FRACTION_TERMS; k >= 1; k -= 1) fraction = 1 + k / (2 * x * x) / fraction
  return Math.exp(-x * x) / (x * SQRT_PI) / fraction
}

function erfc(x: number): number {
  return x < SERIES_LIMIT ? 1 - erfSeries(x) : erfcFraction(x)
}

export function twoSidedPValue(z: number): number | null {
  if (Number.isNaN(z)) return null
  return clampUnit(erfc(Math.abs(z) / Math.SQRT2))
}

export function twoProportionTest(a: Proportion, b: Proportion): ProportionTest | null {
  const first = normalized(a)
  const second = normalized(b)
  if (first === null || second === null) return null
  const pooled = (first.successes + second.successes) / (first.trials + second.trials)
  const variance = pooled * (1 - pooled) * (1 / first.trials + 1 / second.trials)
  if (!(variance > 0)) return null
  const z = (first.successes / first.trials - second.successes / second.trials) / Math.sqrt(variance)
  const pValue = twoSidedPValue(z)
  return pValue === null ? null : { z, pValue }
}

export function liftOf(rate: number | null, baselineRate: number | null): number | null {
  if (rate === null || baselineRate === null || !(baselineRate > 0)) return null
  const lift = (rate - baselineRate) / baselineRate
  return Number.isFinite(lift) ? lift : null
}
