import { describe, expect, it } from 'vitest'
import {
  type PreparedEvent,
  type Profile,
  buildPushOpenTokenPayload,
  mergeProfiles,
  prepareEvents,
  profileSchema,
  signPushOpenToken,
} from '../../src/index.js'
import { apply, deepFreeze } from '../support/apply.js'
import {
  DAY,
  NOW,
  OTHER_VISITOR_ID,
  SESSION_ID,
  USER_PROFILE_ID,
  VISITOR_ID,
  eventId,
  iso,
  makeProfile,
  prepared,
  safeMap,
} from '../support/builders.js'
import { clientInput, testKeys } from '../support/keys.js'

const PUSH_ID = 'psh_01jd0000000000000000000001'
const OTHER_PUSH_ID = 'psh_01jd0000000000000000000002'

async function openToken(options: { pushCampaignId?: string; visitorId?: string; key?: CryptoKey } = {}) {
  const keys = await testKeys()
  const payload = await buildPushOpenTokenPayload({
    pushCampaignId: options.pushCampaignId ?? PUSH_ID,
    visitorId: options.visitorId ?? VISITOR_ID,
    issuedAt: NOW - DAY,
  })
  return signPushOpenToken(options.key ?? keys.tokenKey, payload)
}

const known = (id: string): Promise<boolean> => Promise.resolve(id === PUSH_ID)

async function preparePushOpen(
  tokenValue: string,
  overrides: Parameters<typeof clientInput>[1] = {},
): Promise<Awaited<ReturnType<typeof prepareEvents>>> {
  const event = {
    id: eventId(1),
    timestamp: iso(NOW),
    sessionId: SESSION_ID,
    type: 'push_open',
    token: tokenValue,
  }
  return prepareEvents(
    await clientInput([event], { origin: { platform: 'ios' }, pushCampaignExists: known, ...overrides }),
  )
}

function pushOpen(overrides: Partial<PreparedEvent> & { at?: number } = {}): PreparedEvent {
  return prepared({ type: 'push_open', platform: 'android', pushOpen: { campaignId: PUSH_ID }, ...overrides })
}

describe('prepareEvents: push_open', () => {
  it('accepts a verified token of a stored push campaign from an app', async () => {
    const result = await preparePushOpen(await openToken())
    expect(result.rejected).toEqual([])
    expect(result.prepared[0]).toMatchObject({
      type: 'push_open',
      platform: 'ios',
      pushOpen: { campaignId: PUSH_ID },
    })
    const keys = await testKeys()
    const previous = await preparePushOpen(await openToken({ key: keys.previousTokenKey }))
    expect(previous.rejected).toEqual([])
  })

  it.each([
    ['a token of another visitor', { visitorId: OTHER_VISITOR_ID }],
    ['a token of an unknown push campaign', { pushCampaignId: OTHER_PUSH_ID }],
  ])('rejects %s as invalid_token', async (_name, options) => {
    const result = await preparePushOpen(await openToken(options))
    expect(result.rejected).toEqual([{ id: eventId(1), reason: 'invalid_token' }])
  })

  it('rejects a token of a foreign key, a decision token and a token from the web', async () => {
    const keys = await testKeys()
    const reasons = async (result: Promise<Awaited<ReturnType<typeof prepareEvents>>>) =>
      (await result).rejected.map((issue) => issue.reason)
    expect(await reasons(preparePushOpen(await openToken({ key: keys.foreignTokenKey })))).toEqual([
      'invalid_token',
    ])
    expect(await reasons(preparePushOpen('a.b'))).toEqual(['invalid_token'])
    expect(await reasons(preparePushOpen(await openToken(), { origin: { platform: 'web' } }))).toEqual([
      'invalid_token',
    ])
  })

  it('fails closed when the caller gives no way to check the push campaign', async () => {
    const result = await preparePushOpen(await openToken(), { pushCampaignExists: undefined })
    expect(result.rejected).toEqual([{ id: eventId(1), reason: 'invalid_token' }])
  })
})

describe('applyEvents: push_open', () => {
  it('applies the first open: sets pushOpens, counts the event and emits one open delta', () => {
    const result = apply(null, [pushOpen()])
    expect(result.profile.pushOpens).toEqual({ [PUSH_ID]: iso(NOW) })
    expect(Object.getPrototypeOf(result.profile.pushOpens)).toBeNull()
    expect(result.stored[0]?.push).toEqual({ campaignId: PUSH_ID, applied: true })
    expect(result.profile.counters.push_open?.total).toBe(1)
    expect(result.deltas).toContainEqual({
      kind: 'push_open',
      pushCampaignId: PUSH_ID,
      day: '20261201',
      platform: 'android',
    })
  })

  it('stores a repeated open as not applied and changes nothing else', () => {
    const first = apply(null, [pushOpen()])
    const second = apply(first.profile, [pushOpen({ at: NOW + 1000 })])
    expect(second.stored[0]?.push).toEqual({ campaignId: PUSH_ID, applied: false })
    expect(second.profile.pushOpens).toEqual(first.profile.pushOpens)
    expect(second.profile.counters).toEqual(first.profile.counters)
    expect(second.deltas.filter((delta) => delta.kind === 'push_open')).toEqual([])
  })

  it('throws for a push_open without pushOpen and for pushOpen on another event', () => {
    expect(() => apply(null, [prepared({ type: 'push_open', platform: 'ios' })])).toThrow(TypeError)
    expect(() => apply(null, [prepared({ pushOpen: { campaignId: PUSH_ID } })])).toThrow(TypeError)
    expect(() => apply(null, [pushOpen({ platform: 'web' })])).toThrow(TypeError)
  })

  it('keeps at most 50 opens and evicts the oldest', () => {
    const opens: Record<string, string> = {}
    for (let index = 0; index < 50; index += 1) {
      opens[`psh_01jd00000000000000000001${index.toString().padStart(2, '0')}`] = iso(
        NOW - (60 - index) * DAY,
      )
    }
    const profile = makeProfile()
    const full: Profile = { ...profile, pushOpens: safeMap(opens) }
    const result = apply(full, [pushOpen()])
    const keys = Object.keys(result.profile.pushOpens ?? {})
    expect(keys).toHaveLength(50)
    expect(keys).toContain(PUSH_ID)
    expect(keys).not.toContain('psh_01jd0000000000000000000100')
  })
})

describe('mergeProfiles: pushOpens', () => {
  it('unites the opens and keeps the earlier time of a campaign on both sides', () => {
    const anonymous = makeProfile({})
    const identified = makeProfile({ id: USER_PROFILE_ID })
    const withAnonymous: Profile = {
      ...anonymous,
      pushOpens: safeMap({ [PUSH_ID]: iso(NOW - DAY), [OTHER_PUSH_ID]: iso(NOW) }),
    }
    const withIdentified: Profile = { ...identified, pushOpens: safeMap({ [PUSH_ID]: iso(NOW) }) }
    deepFreeze(withAnonymous)
    deepFreeze(withIdentified)
    const merged = mergeProfiles(withIdentified, withAnonymous, {
      profileId: USER_PROFILE_ID,
      visitorId: VISITOR_ID,
      now: NOW,
      live: [],
    })
    expect(merged.pushOpens).toEqual({ [PUSH_ID]: iso(NOW - DAY), [OTHER_PUSH_ID]: iso(NOW) })
    expect(profileSchema.safeParse(merged).success).toBe(true)
    const adopted = mergeProfiles(null, withAnonymous, {
      profileId: USER_PROFILE_ID,
      visitorId: VISITOR_ID,
      now: NOW,
      live: [],
    })
    expect(adopted.pushOpens).toEqual(withAnonymous.pushOpens)
    expect(adopted.pushOpens).not.toBe(withAnonymous.pushOpens)
  })

  it('refuses a stored profile with more than 50 opens or a key that is not a push campaign id', () => {
    const opens: Record<string, string> = {}
    for (let index = 0; index < 51; index += 1)
      opens[`psh_01jd00000000000000000001${index.toString().padStart(2, '0')}`] = iso(NOW)
    expect(profileSchema.safeParse({ ...makeProfile(), pushOpens: safeMap(opens) }).success).toBe(false)
    expect(
      profileSchema.safeParse({ ...makeProfile(), pushOpens: safeMap({ cmp_x: iso(NOW) }) }).success,
    ).toBe(false)
  })
})
