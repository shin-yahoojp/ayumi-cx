import { describe, expect, it } from 'vitest'
import type { Location, LocationRule, RuleGroup, Targeting } from '../../src/model/index.js'
import { matchTargeting, missingSegments } from '../../src/rules/index.js'
import type { TargetingRequest } from '../../src/rules/index.js'
import { TOKYO, at, group, makeProfile, makeTargeting, safeMap } from './helpers.js'

const SEG_GOLD = 'seg_01jd0000000000000000000001'
const SEG_NEW = 'seg_01jd0000000000000000000002'
const SEG_GONE = 'seg_01jd0000000000000000000003'
const ctx = { now: at('2026-03-10T03:00:00.000Z'), timezone: TOKYO }

const goldRule: RuleGroup = group('and', [{ kind: 'profile', key: 'tier', operator: 'eq', value: 'gold' }])
const newRule: RuleGroup = group('and', [{ kind: 'session_count', operator: 'lte', value: 1 }])
const segmentRules = safeMap<RuleGroup | null>({ [SEG_GOLD]: goldRule, [SEG_NEW]: newRule, [SEG_GONE]: null })

const page = (url: string): Location => ({ kind: 'page', page: { url } })
const screen = (name: string): Location => ({ kind: 'screen', screen: { name } })

function web(url = 'https://shop.example.com/products/42?utm_source=mail'): TargetingRequest {
  return { platform: 'web', deviceType: 'desktop', location: page(url) }
}

function app(name = 'ProductDetail', platform: 'ios' | 'android' = 'ios'): TargetingRequest {
  return { platform, deviceType: 'mobile', location: screen(name) }
}

const gold = makeProfile({ properties: { tier: 'gold' }, sessionCount: 5 })
const fresh = makeProfile({ properties: { tier: 'basic' }, sessionCount: 1 })

function segments(include: string[], includeMode: 'any' | 'all', exclude: string[] = []) {
  return makeTargeting({ segments: { include, includeMode, exclude } })
}

describe('matchTargeting: platform, audience and device type', () => {
  it('matches a campaign without constraints', () => {
    expect(matchTargeting(makeTargeting(), segmentRules, gold, web(), ctx)).toEqual({ matches: true })
    expect(matchTargeting(makeTargeting(), segmentRules, gold, app(), ctx)).toEqual({ matches: true })
  })

  it('requires the request platform to be listed', () => {
    const targeting = makeTargeting({ platforms: ['ios', 'android'] })
    expect(matchTargeting(targeting, segmentRules, gold, web(), ctx)).toEqual({
      matches: false,
      reason: 'platform',
    })
    expect(matchTargeting(targeting, segmentRules, gold, app('Home', 'android'), ctx)).toEqual({
      matches: true,
    })
  })

  it('compares the audience with the profile kind', () => {
    const identified = makeProfile({ kind: 'identified' })
    const anonymous = makeProfile()
    const forAnonymous = makeTargeting({ audience: 'anonymous' })
    const forIdentified = makeTargeting({ audience: 'identified' })
    expect(matchTargeting(forAnonymous, segmentRules, anonymous, web(), ctx).matches).toBe(true)
    expect(matchTargeting(forAnonymous, segmentRules, identified, web(), ctx)).toEqual({
      matches: false,
      reason: 'audience',
    })
    expect(matchTargeting(forIdentified, segmentRules, identified, web(), ctx).matches).toBe(true)
    expect(matchTargeting(forIdentified, segmentRules, anonymous, web(), ctx)).toEqual({
      matches: false,
      reason: 'audience',
    })
    expect(
      matchTargeting(makeTargeting({ audience: 'all' }), segmentRules, identified, web(), ctx).matches,
    ).toBe(true)
  })

  it('accepts every device type when the list is absent, also a request without one', () => {
    const request: TargetingRequest = { platform: 'web', location: page('https://shop.example.com/') }
    expect(matchTargeting(makeTargeting(), segmentRules, gold, request, ctx).matches).toBe(true)
  })

  it('requires a listed device type on a restricted campaign', () => {
    const targeting = makeTargeting({ deviceTypes: ['mobile', 'tablet'] })
    expect(matchTargeting(targeting, segmentRules, gold, app(), ctx).matches).toBe(true)
    expect(matchTargeting(targeting, segmentRules, gold, web(), ctx)).toEqual({
      matches: false,
      reason: 'device_type',
    })
  })

  it('does not match a restricted campaign when the request has no device type', () => {
    const targeting = makeTargeting({ deviceTypes: ['mobile', 'tablet', 'desktop'] })
    const request: TargetingRequest = { platform: 'web', location: page('https://shop.example.com/') }
    expect(matchTargeting(targeting, segmentRules, gold, request, ctx)).toEqual({
      matches: false,
      reason: 'device_type',
    })
  })
})

describe('matchTargeting: segments and the inline rule', () => {
  it('needs any included segment in mode any', () => {
    const targeting = segments([SEG_GOLD, SEG_NEW], 'any')
    expect(matchTargeting(targeting, segmentRules, gold, web(), ctx).matches).toBe(true)
    expect(matchTargeting(targeting, segmentRules, fresh, web(), ctx).matches).toBe(true)
    const neither = makeProfile({ properties: { tier: 'basic' }, sessionCount: 9 })
    expect(matchTargeting(targeting, segmentRules, neither, web(), ctx)).toEqual({
      matches: false,
      reason: 'segment',
      detail: 'the profile is not in the included segments',
    })
  })

  it('needs every included segment in mode all', () => {
    const targeting = segments([SEG_GOLD, SEG_NEW], 'all')
    const both = makeProfile({ properties: { tier: 'gold' }, sessionCount: 1 })
    expect(matchTargeting(targeting, segmentRules, both, web(), ctx).matches).toBe(true)
    expect(matchTargeting(targeting, segmentRules, gold, web(), ctx).matches).toBe(false)
    expect(matchTargeting(targeting, segmentRules, fresh, web(), ctx).matches).toBe(false)
  })

  it('refuses a profile that is in an excluded segment', () => {
    const targeting = segments([], 'any', [SEG_GOLD])
    expect(matchTargeting(targeting, segmentRules, fresh, web(), ctx).matches).toBe(true)
    expect(matchTargeting(targeting, segmentRules, gold, web(), ctx)).toEqual({
      matches: false,
      reason: 'segment',
      detail: 'the profile is in an excluded segment',
    })
    const combined = segments([SEG_NEW], 'any', [SEG_GOLD])
    const newAndGold = makeProfile({ properties: { tier: 'gold' }, sessionCount: 1 })
    expect(matchTargeting(combined, segmentRules, newAndGold, web(), ctx).matches).toBe(false)
    expect(matchTargeting(combined, segmentRules, fresh, web(), ctx).matches).toBe(true)
  })

  it('treats a segment that no longer exists as no match', () => {
    const expected = { matches: false, reason: 'segment', detail: 'an included segment no longer exists' }
    expect(matchTargeting(segments([SEG_GONE], 'any'), segmentRules, gold, web(), ctx)).toEqual(expected)
    expect(matchTargeting(segments([SEG_GOLD, SEG_GONE], 'all'), segmentRules, gold, web(), ctx)).toEqual(
      expected,
    )
    expect(
      matchTargeting(segments([SEG_GOLD, SEG_GONE], 'any'), segmentRules, gold, web(), ctx).matches,
    ).toBe(true)
    expect(matchTargeting(segments([SEG_GOLD, SEG_GONE], 'any'), segmentRules, fresh, web(), ctx)).toEqual(
      expected,
    )
  })

  it('treats a segment that is absent from the map like a missing one', () => {
    const unknown = 'seg_01jd0000000000000000000009'
    expect(matchTargeting(segments([unknown], 'any'), segmentRules, gold, web(), ctx).matches).toBe(false)
    expect(matchTargeting(segments(['constructor'], 'any'), {}, gold, web(), ctx).matches).toBe(false)
    expect(matchTargeting(segments(['__proto__'], 'any'), {}, gold, web(), ctx).matches).toBe(false)
    expect(matchTargeting(segments(['toString'], 'any'), {}, gold, web(), ctx).matches).toBe(false)
  })

  it('fails closed when an excluded segment no longer exists', () => {
    expect(matchTargeting(segments([], 'any', [SEG_GONE]), segmentRules, fresh, web(), ctx)).toEqual({
      matches: false,
      reason: 'segment',
      detail: 'an excluded segment no longer exists',
    })
  })

  it('lists the missing segments once each', () => {
    expect(missingSegments(segments([SEG_GOLD, SEG_GONE], 'any', [SEG_GONE, SEG_NEW]), segmentRules)).toEqual(
      [SEG_GONE],
    )
    expect(missingSegments(segments([SEG_GOLD], 'any', [SEG_NEW]), segmentRules)).toEqual([])
    expect(missingSegments(segments([SEG_GOLD], 'any'), {})).toEqual([SEG_GOLD])
  })

  it('requires the inline rule when present', () => {
    const targeting = makeTargeting({ rule: goldRule })
    expect(matchTargeting(targeting, segmentRules, gold, web(), ctx).matches).toBe(true)
    expect(matchTargeting(targeting, segmentRules, fresh, web(), ctx)).toEqual({
      matches: false,
      reason: 'rule',
    })
  })

  it('passes the request platform to rules', () => {
    const targeting = makeTargeting({ rule: group('and', [{ kind: 'platform', value: ['ios'] }]) })
    const profile = makeProfile({ platforms: ['ios', 'web'] })
    expect(matchTargeting(targeting, segmentRules, profile, app(), ctx).matches).toBe(true)
    expect(matchTargeting(targeting, segmentRules, profile, web(), ctx).matches).toBe(false)
  })

  it('reports the first failing clause in the order of the specification', () => {
    const targeting = makeTargeting({
      platforms: ['ios'],
      audience: 'identified',
      deviceTypes: ['tablet'],
      segments: { include: [SEG_NEW], includeMode: 'any', exclude: [] },
      rule: group('or', []),
      screens: { include: [{ field: 'screen', operator: 'equals', value: 'Cart' }], exclude: [] },
    })
    const identified = makeProfile({ kind: 'identified', sessionCount: 1 })
    const tablet: TargetingRequest = { platform: 'ios', deviceType: 'tablet', location: screen('Home') }
    expect(matchTargeting(targeting, segmentRules, gold, web(), ctx)).toMatchObject({ reason: 'platform' })
    expect(matchTargeting(targeting, segmentRules, gold, app(), ctx)).toMatchObject({ reason: 'audience' })
    expect(matchTargeting(targeting, segmentRules, identified, app(), ctx)).toMatchObject({
      reason: 'device_type',
    })
    const old = makeProfile({ kind: 'identified', sessionCount: 9 })
    expect(matchTargeting(targeting, segmentRules, old, tablet, ctx)).toMatchObject({ reason: 'segment' })
    expect(matchTargeting(targeting, segmentRules, identified, tablet, ctx)).toMatchObject({ reason: 'rule' })
    const withoutRule = { ...targeting, rule: group('and', []) }
    expect(matchTargeting(withoutRule, segmentRules, identified, tablet, ctx)).toMatchObject({
      reason: 'location',
    })
  })
})

describe('matchTargeting: location', () => {
  const rule = (
    field: LocationRule['field'],
    operator: LocationRule['operator'],
    value: string,
  ): LocationRule => ({
    field,
    operator,
    value,
  })
  const pages = (include: LocationRule[], exclude: LocationRule[] = []) =>
    makeTargeting({ pages: { include, exclude } as Targeting['pages'] })
  const screens = (include: LocationRule[], exclude: LocationRule[] = []) =>
    makeTargeting({ screens: { include, exclude } as Targeting['screens'] })
  const url = 'https://shop.example.com/products/42?utm_source=mail'
  const matches = (targeting: ReturnType<typeof makeTargeting>, request: TargetingRequest): boolean =>
    matchTargeting(targeting, segmentRules, gold, request, ctx).matches

  it.each([
    ['url', 'equals', url, true],
    ['url', 'equals', 'https://shop.example.com/products/42', false],
    ['url', 'starts_with', 'https://shop.example.com/products/', true],
    ['url', 'starts_with', 'https://shop.example.org/', false],
    ['url', 'ends_with', 'utm_source=mail', true],
    ['url', 'ends_with', '/42', false],
    ['url', 'contains', '/products/', true],
    ['url', 'contains', '/PRODUCTS/', false],
    ['url', 'glob', 'https://*.example.com/products/*', true],
    ['url', 'glob', 'https://*.example.com/products/??', false],
    ['path', 'equals', '/products/42', true],
    ['path', 'equals', '/products/42?utm_source=mail', false],
    ['path', 'starts_with', '/products', true],
    ['path', 'starts_with', 'https://', false],
    ['path', 'ends_with', '/42', true],
    ['path', 'contains', 'duct', true],
    ['path', 'glob', '/products/??', true],
    ['path', 'glob', '/products/?', false],
    ['path', 'glob', '/*/42', true],
  ] as const)('page rule %s %s %j is %j', (field, operator, value, expected) => {
    expect(matches(pages([rule(field, operator, value)]), web(url))).toBe(expected)
  })

  it.each([
    ['equals', 'ProductDetail', true],
    ['equals', 'productdetail', false],
    ['starts_with', 'Product', true],
    ['ends_with', 'Detail', true],
    ['contains', 'ctDe', true],
    ['contains', 'Cart', false],
    ['glob', 'Product*', true],
    ['glob', '?roductDetail', true],
    ['glob', 'Product', false],
  ] as const)('screen rule %s %j is %j', (operator, value, expected) => {
    expect(matches(screens([rule('screen', operator, value)]), app('ProductDetail'))).toBe(expected)
  })

  it('matches everywhere when the include list is empty', () => {
    expect(matches(pages([]), web(url))).toBe(true)
    expect(matches(screens([]), app('Anything'))).toBe(true)
  })

  it('needs at least one include rule and no exclude rule', () => {
    const include = [rule('path', 'starts_with', '/cart'), rule('path', 'starts_with', '/products')]
    expect(matches(pages(include), web(url))).toBe(true)
    expect(matches(pages(include, [rule('path', 'ends_with', '/42')]), web(url))).toBe(false)
    expect(matches(pages([], [rule('url', 'contains', 'utm_source')]), web(url))).toBe(false)
    expect(matches(pages([], [rule('path', 'equals', '/checkout')]), web(url))).toBe(true)
    expect(matches(pages([rule('path', 'equals', '/checkout')]), web(url))).toBe(false)
  })

  it('uses the page lists for web and the screen lists for apps', () => {
    const targeting = makeTargeting({
      pages: { include: [{ field: 'path', operator: 'equals', value: '/only-here' }], exclude: [] },
      screens: { include: [{ field: 'screen', operator: 'equals', value: 'OnlyHere' }], exclude: [] },
    })
    expect(matches(targeting, web('https://shop.example.com/only-here'))).toBe(true)
    expect(matches(targeting, web('https://shop.example.com/elsewhere'))).toBe(false)
    expect(matches(targeting, app('OnlyHere'))).toBe(true)
    expect(matches(targeting, app('OnlyHere', 'android'))).toBe(true)
    expect(matches(targeting, app('Elsewhere'))).toBe(false)
  })

  it('does not match include rules against a location of the other kind', () => {
    const webWithScreen: TargetingRequest = { platform: 'web', location: screen('/products/42') }
    const appWithPage: TargetingRequest = { platform: 'ios', location: page(url) }
    expect(matches(pages([rule('path', 'glob', '*')]), webWithScreen)).toBe(false)
    expect(matches(screens([rule('screen', 'glob', '*')]), appWithPage)).toBe(false)
    expect(matches(pages([]), webWithScreen)).toBe(true)
  })

  it('does not match a rule whose field the location does not have', () => {
    expect(matches(pages([rule('screen', 'glob', '*')]), web(url))).toBe(false)
    expect(matches(screens([rule('url', 'glob', '*')]), app())).toBe(false)
    expect(matches(pages([rule('path', 'glob', '*')]), web('not a url'))).toBe(false)
    expect(matches(pages([rule('url', 'glob', '*')]), web('not a url'))).toBe(true)
  })

  it('reports the reason location', () => {
    const result = matchTargeting(pages([rule('path', 'equals', '/cart')]), segmentRules, gold, web(url), ctx)
    expect(result).toEqual({ matches: false, reason: 'location' })
  })
})
