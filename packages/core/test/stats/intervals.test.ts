import { describe, expect, it } from 'vitest'
import { liftOf, twoProportionTest, twoSidedPValue, wilsonInterval } from '../../src/stats/index.js'

describe('wilsonInterval', () => {
  it.each([
    [81, 263, 0.2553, 0.3662],
    [15, 148, 0.0624, 0.1605],
    [0, 20, 0, 0.1611],
    [1, 29, 0.0061, 0.1718],
  ])('reproduces the published score interval for %i of %i', (successes, trials, low, high) => {
    const interval = wilsonInterval(successes, trials)
    expect(interval?.value).toBeCloseTo(successes / trials, 12)
    expect(interval?.low).toBeCloseTo(low, 4)
    expect(interval?.high).toBeCloseTo(high, 4)
  })

  it('agrees with the closed form at the extremes', () => {
    const z2 = 1.959963984540054 ** 2
    expect(wilsonInterval(0, 50)).toEqual({ value: 0, low: 0, high: expect.closeTo(z2 / (50 + z2), 12) })
    expect(wilsonInterval(50, 50)).toEqual({ value: 1, low: expect.closeTo(50 / (50 + z2), 12), high: 1 })
    expect(wilsonInterval(1, 2)).toEqual({
      value: 0.5,
      low: expect.closeTo(0.5 - Math.sqrt(z2 * (2 + z2)) / (2 * (2 + z2)), 12),
      high: expect.closeTo(0.5 + Math.sqrt(z2 * (2 + z2)) / (2 * (2 + z2)), 12),
    })
  })

  it('is symmetric and stays inside the unit interval', () => {
    for (const [successes, trials] of [
      [1, 10],
      [3, 7],
      [999, 1000],
      [1, 1_000_000],
      [0, 1],
      [1, 1],
    ] as const) {
      const interval = wilsonInterval(successes, trials)
      const mirror = wilsonInterval(trials - successes, trials)
      expect(interval).not.toBeNull()
      expect(interval!.low).toBeGreaterThanOrEqual(0)
      expect(interval!.high).toBeLessThanOrEqual(1)
      expect(interval!.low).toBeLessThanOrEqual(interval!.value)
      expect(interval!.high).toBeGreaterThanOrEqual(interval!.value)
      expect(mirror!.low).toBeCloseTo(1 - interval!.high, 12)
      expect(mirror!.high).toBeCloseTo(1 - interval!.low, 12)
    }
  })

  it('narrows as the sample grows', () => {
    const small = wilsonInterval(10, 100)
    const large = wilsonInterval(1000, 10_000)
    expect(large!.high - large!.low).toBeLessThan(small!.high - small!.low)
  })

  it('is null for zero trials', () => {
    expect(wilsonInterval(0, 0)).toBeNull()
    expect(wilsonInterval(5, 0)).toBeNull()
  })

  it('clamps successes to trials', () => {
    expect(wilsonInterval(30, 20)).toEqual(wilsonInterval(20, 20))
    expect(wilsonInterval(30, 20)?.value).toBe(1)
  })

  it('is null for input that is not a count', () => {
    for (const [successes, trials] of [
      [-1, 10],
      [1, -10],
      [Number.NaN, 10],
      [1, Number.NaN],
      [1, Number.POSITIVE_INFINITY],
      [Number.POSITIVE_INFINITY, 10],
    ] as const) {
      expect(wilsonInterval(successes, trials)).toBeNull()
    }
  })
})

describe('twoSidedPValue', () => {
  it.each([
    [0, 1],
    [1.6448536269514722, 0.1],
    [1.959963984540054, 0.05],
    [2.5758293035489004, 0.01],
    [3.2905267314919255, 0.001],
    [3.89059188641312, 0.0001],
  ])('gives the published tail probability for z = %f', (z, expected) => {
    expect(twoSidedPValue(z)).toBeCloseTo(expected, 10)
    expect(twoSidedPValue(-z)).toBeCloseTo(expected, 10)
  })

  it.each([
    [0.5, 0.4795001221869535],
    [1, 0.15729920705028513],
    [2, 0.004677734981047266],
    [3, 2.209049699858544e-5],
    [5, 1.5374597944280349e-12],
  ])('matches the tabulated complementary error function at %f', (x, expected) => {
    const actual = twoSidedPValue(x * Math.SQRT2) ?? Number.NaN
    expect(Math.abs(actual - expected) / expected).toBeLessThan(1e-9)
  })

  it('is continuous where the two evaluation methods meet, and decreases', () => {
    const below = twoSidedPValue(2.5 * Math.SQRT2 - 1e-9) ?? 0
    const above = twoSidedPValue(2.5 * Math.SQRT2 + 1e-9) ?? 0
    expect(Math.abs(below - above) / above).toBeLessThan(1e-7)
    let previous = 1
    for (let z = 0.05; z < 12; z += 0.05) {
      const p = twoSidedPValue(z) ?? Number.NaN
      expect(p).toBeLessThan(previous)
      expect(p).toBeGreaterThan(0)
      previous = p
    }
  })

  it('handles extreme and undefined statistics', () => {
    expect(twoSidedPValue(100)).toBe(0)
    expect(twoSidedPValue(Number.POSITIVE_INFINITY)).toBe(0)
    expect(twoSidedPValue(Number.NEGATIVE_INFINITY)).toBe(0)
    expect(twoSidedPValue(Number.NaN)).toBeNull()
  })
})

describe('twoProportionTest', () => {
  it('reproduces the published example of 15 of 50 against 25 of 50', () => {
    const test = twoProportionTest({ successes: 15, trials: 50 }, { successes: 25, trials: 50 })
    expect(test!.z ** 2).toBeCloseTo(4.1667, 4)
    expect(test!.z).toBeLessThan(0)
    expect(test!.pValue).toBeCloseTo(0.04123, 5)
  })

  it('equals the chi-square statistic of the two-by-two table without continuity correction', () => {
    for (const [a, n1, c, n2] of [
      [45, 100, 30, 100],
      [120, 2000, 90, 2100],
      [3, 40, 9, 35],
      [500, 100_000, 560, 100_000],
    ] as const) {
      const b = n1 - a
      const d = n2 - c
      const chiSquare = ((n1 + n2) * (a * d - b * c) ** 2) / (n1 * n2 * (a + c) * (b + d))
      const test = twoProportionTest({ successes: a, trials: n1 }, { successes: c, trials: n2 })
      expect(test!.z ** 2).toBeCloseTo(chiSquare, 9)
      expect(Math.sign(test!.z)).toBe(Math.sign(a / n1 - c / n2))
    }
  })

  it('gives p = 0.05 at the critical value of chi-square with one degree of freedom', () => {
    expect(twoSidedPValue(Math.sqrt(3.841458820694124))).toBeCloseTo(0.05, 10)
  })

  it('is antisymmetric in its arguments', () => {
    const a = { successes: 45, trials: 100 }
    const b = { successes: 30, trials: 110 }
    const forward = twoProportionTest(a, b)
    const backward = twoProportionTest(b, a)
    expect(forward!.z).toBeCloseTo(-backward!.z, 12)
    expect(forward!.pValue).toBeCloseTo(backward!.pValue, 12)
  })

  it('is one for equal rates', () => {
    const test = twoProportionTest({ successes: 10, trials: 100 }, { successes: 20, trials: 200 })
    expect(test!.z).toBeCloseTo(0, 12)
    expect(test!.pValue).toBeCloseTo(1, 12)
  })

  it('is null for a zero denominator', () => {
    expect(twoProportionTest({ successes: 0, trials: 0 }, { successes: 5, trials: 10 })).toBeNull()
    expect(twoProportionTest({ successes: 5, trials: 10 }, { successes: 0, trials: 0 })).toBeNull()
    expect(twoProportionTest({ successes: 0, trials: 0 }, { successes: 0, trials: 0 })).toBeNull()
  })

  it('is null for zero variance', () => {
    expect(twoProportionTest({ successes: 0, trials: 10 }, { successes: 0, trials: 20 })).toBeNull()
    expect(twoProportionTest({ successes: 10, trials: 10 }, { successes: 20, trials: 20 })).toBeNull()
    expect(twoProportionTest({ successes: 15, trials: 10 }, { successes: 99, trials: 20 })).toBeNull()
  })

  it('clamps successes to trials', () => {
    const clamped = twoProportionTest({ successes: 99, trials: 10 }, { successes: 5, trials: 20 })
    const exact = twoProportionTest({ successes: 10, trials: 10 }, { successes: 5, trials: 20 })
    expect(clamped).toEqual(exact)
  })

  it('is null for input that is not a count', () => {
    expect(twoProportionTest({ successes: -1, trials: 10 }, { successes: 5, trials: 10 })).toBeNull()
    expect(twoProportionTest({ successes: 1, trials: Number.NaN }, { successes: 5, trials: 10 })).toBeNull()
    expect(
      twoProportionTest({ successes: 1, trials: 10 }, { successes: 5, trials: Number.POSITIVE_INFINITY }),
    ).toBeNull()
  })
})

describe('liftOf', () => {
  it('is the relative difference to the baseline', () => {
    expect(liftOf(0.12, 0.1)).toBeCloseTo(0.2, 12)
    expect(liftOf(0.05, 0.1)).toBeCloseTo(-0.5, 12)
    expect(liftOf(0.1, 0.1)).toBe(0)
    expect(liftOf(0, 0.1)).toBe(-1)
  })

  it('is null without a rate or with a zero baseline', () => {
    expect(liftOf(null, 0.1)).toBeNull()
    expect(liftOf(0.1, null)).toBeNull()
    expect(liftOf(0.1, 0)).toBeNull()
    expect(liftOf(0, 0)).toBeNull()
    expect(liftOf(0.1, Number.NaN)).toBeNull()
  })
})
