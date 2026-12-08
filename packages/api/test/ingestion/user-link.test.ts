import { userKey as userKeyOf } from '@ayumi-cx/core'
import type { Profile } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { TEST_SECRET_VALUES, createTestApplication, testSecret } from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import { createVisitor, dailyCounters } from '../support/ingestion.js'
import type { EventFields, TestVisitor } from '../support/ingestion.js'

const USER = 'user-123'

async function keyOf(test: TestApplication, userId: string): Promise<string> {
  return userKeyOf(test.secrets.keys, userId)
}

async function userProfile(test: TestApplication, userId: string): Promise<Profile | null> {
  const record = await test.deps.repositories.profiles.read(`u:${await keyOf(test, userId)}`)
  return record === null || record.value.kind === 'link' ? null : record.value
}

async function linkRecord(test: TestApplication, visitor: TestVisitor): Promise<unknown> {
  return (await test.deps.repositories.profiles.read(`v:${visitor.visitorId}`))?.value ?? null
}

async function expectUnlinked(test: TestApplication, visitor: TestVisitor, userId = USER): Promise<void> {
  expect(await visitor.profileId()).toBe(`v:${visitor.visitorId}`)
  expect(await userProfile(test, userId)).toBeNull()
  expect(
    await test.deps.repositories.profiles.device(await keyOf(test, userId), visitor.visitorId),
  ).toBeNull()
}

describe('user_link with a valid proof', () => {
  it('merges the anonymous profile into the user profile and applies the event to it', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    await visitor.send([
      visitor.sessionStart(),
      visitor.custom('signup'),
      visitor.profileSet({ plan: 'free', city: 'Kyoto' }),
    ])
    test.clock.advance(1000)
    const link = await visitor.userLink(USER, { profile: { plan: 'pro' } })
    const sent = await visitor.send([link])
    expect(sent.body).toEqual({ accepted: 1, rejected: [], warnings: [] })

    const key = await keyOf(test, USER)
    expect(await linkRecord(test, visitor)).toEqual({ kind: 'link', linkedTo: `u:${key}` })
    expect(await test.deps.repositories.profiles.device(key, visitor.visitorId)).toMatchObject({
      visitorId: visitor.visitorId,
      merged: true,
    })
    const profile = await userProfile(test, USER)
    expect(profile).toMatchObject({
      id: `u:${key}`,
      kind: 'identified',
      properties: { plan: 'pro', city: 'Kyoto' },
      sessionCount: 1,
      mergedVisitors: [visitor.visitorId],
    })
    expect(profile?.counters['custom:signup']?.total).toBe(1)
    expect(profile?.counters.user_link?.total).toBe(1)

    const stored = (await visitor.history()).find((event) => event.type === 'user_link')
    expect(stored).toMatchObject({
      profileId: `u:${key}`,
      visitorId: visitor.visitorId,
      profile: { plan: 'pro' },
    })
    const text = JSON.stringify([await visitor.history(), profile, await linkRecord(test, visitor)])
    expect(text).not.toContain(USER)
    expect(text).not.toContain(String(link.proof))
    expect(await dailyCounters(test)).toMatchObject({ newProfiles: 1, 'e:user_link': 1 })
  })

  it('accepts a proof that is bound to the visitor and one that is not', async () => {
    const test = await createTestApplication()
    const bound = createVisitor(test)
    const unbound = createVisitor(test)
    const first = await bound.send([
      bound.event('user_link', { userId: USER, proof: await bound.proof(USER, { bound: true }) }),
    ])
    const second = await unbound.send([
      unbound.event('user_link', { userId: USER, proof: await unbound.proof(USER) }),
    ])
    expect(first.body.accepted).toBe(1)
    expect(second.body.accepted).toBe(1)
    const key = await keyOf(test, USER)
    expect(await bound.profileId()).toBe(`u:${key}`)
    expect(await unbound.profileId()).toBe(`u:${key}`)
    expect((await userProfile(test, USER))?.counters.user_link?.total).toBe(2)
  })

  it('accepts a proof made with the previous identity secret and refuses one made with an unknown secret', async () => {
    const test = await createTestApplication({
      secrets: { identity: `${testSecret(9)},${TEST_SECRET_VALUES.identity}` },
    })
    const current = createVisitor(test)
    const previous = createVisitor(test)
    const unknown = createVisitor(test)
    const proofs = {
      current: await current.proof(USER, { secret: testSecret(9) }),
      previous: await previous.proof(USER, { secret: TEST_SECRET_VALUES.identity }),
      unknown: await unknown.proof(USER, { secret: testSecret(7) }),
    }
    expect(
      (await current.send([current.event('user_link', { userId: USER, proof: proofs.current })])).body
        .accepted,
    ).toBe(1)
    expect(
      (await previous.send([previous.event('user_link', { userId: USER, proof: proofs.previous })])).body
        .accepted,
    ).toBe(1)
    const refused = await unknown.send([unknown.event('user_link', { userId: USER, proof: proofs.unknown })])
    expect(refused.body.rejected).toEqual([{ id: expect.any(String), reason: 'invalid_proof' }])
    expect(await unknown.profileId()).toBe(`v:${unknown.visitorId}`)
  })

  it('applies the events before the link to the anonymous profile and the events after it to the user', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const before = visitor.custom('browse')
    const link = await visitor.userLink(USER, { profile: { plan: 'pro' } })
    const after = visitor.custom('purchase')
    const sent = await visitor.send([
      visitor.sessionStart(),
      before,
      link,
      after,
      visitor.profileSet({ city: 'Nara' }),
    ])
    expect(sent.body).toEqual({ accepted: 5, rejected: [], warnings: [] })

    const key = await keyOf(test, USER)
    const profile = await userProfile(test, USER)
    expect(profile?.properties).toEqual({ plan: 'pro', city: 'Nara' })
    expect(profile?.sessionCount).toBe(1)
    expect(profile?.counters['custom:browse']?.total).toBe(1)
    expect(profile?.counters['custom:purchase']?.total).toBe(1)
    expect(profile?.recentEventIds).toHaveLength(5)
    const history = await visitor.history()
    const owner = new Map(history.map((event) => [event.id, event.profileId]))
    expect(owner.get(String(before.id))).toBe(`v:${visitor.visitorId}`)
    expect(owner.get(String(link.id))).toBe(`u:${key}`)
    expect(owner.get(String(after.id))).toBe(`u:${key}`)
    expect(await dailyCounters(test)).toEqual({
      activeProfiles: 1,
      newProfiles: 1,
      sessions: 1,
      'e:session_start': 1,
      'e:custom:_other': 2,
      'e:user_link': 1,
      'e:profile_set': 1,
    })

    test.clock.advance(1000)
    const retried = await visitor.send([visitor.sessionStart(), before, link, after])
    expect(retried.body.accepted).toBe(4)
    expect((await userProfile(test, USER))?.counters['custom:purchase']?.total).toBe(1)
    expect((await userProfile(test, USER))?.counters['custom:browse']?.total).toBe(1)
  })

  it('does not cut the batch at a link to the user the visitor is already linked to', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), await visitor.userLink(USER)])
    test.clock.advance(1000)
    test.store.resetCalls()
    const sent = await visitor.send([
      visitor.custom('a'),
      await visitor.userLink(USER, { profile: { plan: 'pro' } }),
      visitor.custom('b'),
    ])
    expect(sent.body.accepted).toBe(3)
    expect(
      test.store.calls.filter((call) => call.operation === 'put' && call.pk?.startsWith('PROFILE#') === true),
    ).toHaveLength(1)
    const profile = await userProfile(test, USER)
    expect(profile?.properties).toEqual({ plan: 'pro' })
    expect(profile?.counters.user_link?.total).toBe(2)
  })

  it('links a visitor that has no profile yet and creates the user profile', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const sent = await visitor.send([await visitor.userLink(USER, { profile: { plan: 'pro' } })])
    expect(sent.body.accepted).toBe(1)
    const key = await keyOf(test, USER)
    expect(await linkRecord(test, visitor)).toEqual({ kind: 'link', linkedTo: `u:${key}` })
    expect(await test.deps.repositories.profiles.device(key, visitor.visitorId)).toMatchObject({
      merged: false,
    })
    expect((await userProfile(test, USER))?.properties).toEqual({ plan: 'pro' })
  })
})

describe('user_link without a valid proof', () => {
  async function refused(
    build: (visitor: TestVisitor, other: TestVisitor) => Promise<EventFields> | EventFields,
  ) {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const other = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.profileSet({ plan: 'free' })])
    const before = await visitor.profile()
    test.clock.advance(1000)
    test.store.resetCalls()
    const link = await build(visitor, other)
    const sent = await visitor.send([link])
    expect(sent.status).toBe(200)
    expect(sent.body).toEqual({
      accepted: 0,
      rejected: [{ id: link.id, reason: 'invalid_proof' }],
      warnings: [],
    })
    expect(test.store.writes()).toBe(0)
    expect(await visitor.profile()).toEqual(before)
    await expectUnlinked(test, visitor)
    expect((await visitor.history()).some((event) => event.type === 'user_link')).toBe(false)
  }

  it('rejects a link without a proof', () =>
    refused((visitor) => visitor.unprovenLink(USER, { profile: { plan: 'pro' } })))

  it('rejects a proof signed with another secret', () =>
    refused(async (visitor) =>
      visitor.event('user_link', {
        userId: USER,
        proof: await visitor.proof(USER, { secret: testSecret(8) }),
      }),
    ))

  it('rejects a proof that was issued for another user', () =>
    refused(async (visitor) =>
      visitor.event('user_link', { userId: USER, proof: await visitor.proof('user-999') }),
    ))

  it('rejects a proof that is bound to another visitor', () =>
    refused(async (visitor, other) =>
      visitor.event('user_link', { userId: USER, proof: await other.proof(USER, { bound: true }) }),
    ))

  it('rejects a proof for another environment', () =>
    refused(async (visitor) =>
      visitor.event('user_link', { userId: USER, proof: await visitor.proof(USER, { environment: 'prod' }) }),
    ))

  it('rejects an expired proof', () =>
    refused(async (visitor) =>
      visitor.event('user_link', {
        userId: USER,
        proof: await visitor.proof(USER, { expiresInSeconds: -1 }),
      }),
    ))

  it('rejects a proof that expires more than 24 hours and 5 minutes ahead', () =>
    refused(async (visitor) =>
      visitor.event('user_link', {
        userId: USER,
        proof: await visitor.proof(USER, { expiresInSeconds: 24 * 3600 + 301 }),
      }),
    ))

  it('rejects a proof whose signature was altered', () =>
    refused(async (visitor) => {
      const proof = await visitor.proof(USER)
      const last = proof.endsWith('A') ? 'B' : 'A'
      return visitor.event('user_link', { userId: USER, proof: proof.slice(0, -1) + last })
    }))

  it('does not cut a batch at a rejected link: the other events stay on the anonymous profile', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    const sent = await visitor.send([
      visitor.sessionStart(),
      visitor.unprovenLink(USER),
      visitor.custom('signup'),
    ])
    expect(sent.body.accepted).toBe(2)
    expect(sent.body.rejected).toHaveLength(1)
    expect((await visitor.profile())?.id).toBe(`v:${visitor.visitorId}`)
    expect((await visitor.profile())?.counters['custom:signup']?.total).toBe(1)
    await expectUnlinked(test, visitor)
  })
})

describe('user_link in unverified mode', () => {
  it('accepts a link without a proof when identity verification is switched off', async () => {
    const test = await createTestApplication({ environment: { AYUMI_IDENTITY_VERIFICATION: 'unverified' } })
    const visitor = createVisitor(test)
    const sent = await visitor.send([visitor.sessionStart(), visitor.unprovenLink(USER)])
    expect(sent.body).toEqual({ accepted: 2, rejected: [], warnings: [] })
    expect(await visitor.profileId()).toBe(`u:${await keyOf(test, USER)}`)
  })

  it('charges the new-profile limiter for every user profile a client creates', async () => {
    const test = await createTestApplication({ environment: { AYUMI_IDENTITY_VERIFICATION: 'unverified' } })
    const visitor = createVisitor(test, { address: '198.51.100.77' })
    const links = Array.from({ length: 40 }, (_, index) => visitor.unprovenLink(`user-${String(index)}`))
    const sent = await visitor.send(links)
    expect(sent.status).toBe(429)
    expect(sent.response.headers.get('Retry-After')).toBe('2')
    const created = test.store.calls.filter(
      (call) =>
        call.operation === 'put' &&
        call.pk?.startsWith('PROFILE#u:') === true &&
        call.sk === 'P' &&
        !call.failed,
    )
    expect(new Set(created.map((call) => call.pk)).size).toBe(30)
  })
})

describe('the merge protocol survives an interruption at every storage call', () => {
  async function scenario(interrupt: number | null) {
    const test = await createTestApplication()
    const owner = createVisitor(test)
    await owner.send([
      owner.sessionStart(),
      await owner.userLink(USER, { profile: { tier: 'gold' } }),
      owner.custom('purchase'),
    ])
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.custom('browse'), visitor.custom('browse')])
    await test.deps.liveSet.get()
    test.clock.advance(1000)
    const events = [
      visitor.custom('browse'),
      await visitor.userLink(USER, { profile: { plan: 'pro' } }),
      visitor.custom('purchase'),
    ]
    test.store.resetCalls()
    let interrupted = false
    if (interrupt !== null) {
      test.store.failNext('any', { skip: interrupt })
      const failed = await visitor.send(events)
      interrupted = failed.status === 503
      test.store.clearFailures()
    }
    const sent = await visitor.send(events)
    const calls = test.store.calls.length
    const key = await keyOf(test, USER)
    return {
      interrupted,
      calls,
      status: sent.status,
      body: sent.body,
      link: await linkRecord(test, visitor),
      device: await test.deps.repositories.profiles.device(key, visitor.visitorId),
      profile: await userProfile(test, USER),
      daily: await dailyCounters(test),
      history: (await visitor.history())
        .map((event) => `${event.type}:${event.profileId.slice(0, 2)}`)
        .sort(),
    }
  }

  it('ends in the same state as an uninterrupted request, whichever call fails', async () => {
    const clean = await scenario(null)
    expect(clean.status).toBe(200)
    expect(clean.link).toMatchObject({ kind: 'link' })
    expect(clean.link).not.toHaveProperty('pending')
    expect(clean.device).toMatchObject({ merged: true })
    expect(clean.profile?.counters['custom:browse']?.total).toBe(3)
    expect(clean.profile?.counters['custom:purchase']?.total).toBe(2)
    expect(clean.profile?.sessionCount).toBe(2)
    expect(clean.profile?.properties).toEqual({ tier: 'gold', plan: 'pro' })
    expect(clean.profile?.mergedVisitors).toHaveLength(2)
    expect(clean.profile?.recentEventIds).toHaveLength(9)
    expect(clean.daily).toMatchObject({ 'e:user_link': 2, sessions: 2, newProfiles: 2 })
    const customTotal = Object.entries(clean.daily)
      .filter(([field]) => field.startsWith('e:custom:'))
      .reduce((total, [, value]) => total + value, 0)
    expect(customTotal).toBe(5)

    let interruptions = 0
    for (let index = 0; index < clean.calls; index += 1) {
      const outcome = await scenario(index)
      if (outcome.interrupted) interruptions += 1
      expect(outcome.status, `interrupted at call ${String(index)}`).toBe(200)
      expect(outcome.body, `interrupted at call ${String(index)}`).toEqual(clean.body)
      expect(outcome.link, `interrupted at call ${String(index)}`).toEqual(clean.link)
      expect(outcome.device?.merged, `interrupted at call ${String(index)}`).toBe(true)
      expect(outcome.history, `interrupted at call ${String(index)}`).toEqual(clean.history)
      expect(outcome.profile?.counters, `interrupted at call ${String(index)}`).toEqual(
        clean.profile?.counters,
      )
      expect(outcome.profile?.properties, `interrupted at call ${String(index)}`).toEqual(
        clean.profile?.properties,
      )
      expect(outcome.profile?.sessionCount, `interrupted at call ${String(index)}`).toBe(2)
      expect(outcome.profile?.mergedVisitors, `interrupted at call ${String(index)}`).toHaveLength(2)
      for (const [field, value] of Object.entries(outcome.daily)) {
        expect(value, `${field} after an interruption at call ${String(index)}`).toBeLessThanOrEqual(
          clean.daily[field] ?? 0,
        )
      }
      expect(outcome.profile?.recentEventIds, `interrupted at call ${String(index)}`).toHaveLength(
        clean.profile?.recentEventIds.length ?? -1,
      )
    }
    expect(clean.calls).toBeGreaterThanOrEqual(10)
    expect(interruptions).toBeGreaterThanOrEqual(8)
  })

  it('counts the committed part of a batch when the link after it fails, and nothing twice on the retry', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    await test.deps.liveSet.get()
    const events = [
      visitor.sessionStart(),
      visitor.custom('browse'),
      await visitor.userLink(USER),
      visitor.custom('purchase'),
    ]
    test.store.failNext('put', { skip: 1, when: (call) => call.pk?.startsWith('PROFILE#') === true })
    const failed = await visitor.send(events)
    expect(failed.status).toBe(503)
    expect((await visitor.profile())?.counters['custom:browse']?.total).toBe(1)
    expect(await userProfile(test, USER)).toBeNull()
    expect(await dailyCounters(test)).toEqual({
      activeProfiles: 1,
      newProfiles: 1,
      sessions: 1,
      'e:session_start': 1,
      'e:custom:_other': 1,
    })

    const sent = await visitor.send(events)
    expect(sent.body).toEqual({ accepted: 4, rejected: [], warnings: [] })
    const profile = await userProfile(test, USER)
    expect(profile?.sessionCount).toBe(1)
    expect(profile?.counters['custom:browse']?.total).toBe(1)
    expect(profile?.counters['custom:purchase']?.total).toBe(1)
    const daily = await dailyCounters(test)
    expect(daily).toMatchObject({ newProfiles: 1, sessions: 1, 'e:session_start': 1, 'e:user_link': 1 })
    const customTotal = Object.entries(daily)
      .filter(([field]) => field.startsWith('e:custom:'))
      .reduce((total, [, value]) => total + value, 0)
    expect(customTotal).toBe(2)
  })
})

describe('re-pointing and expired targets', () => {
  it('re-points a linked visitor to another user without moving data', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.custom('browse'), await visitor.userLink('user-one')])
    const first = await userProfile(test, 'user-one')
    test.clock.advance(1000)
    const sent = await visitor.send([await visitor.userLink('user-two'), visitor.custom('purchase')])
    expect(sent.body.accepted).toBe(2)

    const keyOne = await keyOf(test, 'user-one')
    const keyTwo = await keyOf(test, 'user-two')
    expect(await linkRecord(test, visitor)).toEqual({ kind: 'link', linkedTo: `u:${keyTwo}` })
    expect(await test.deps.repositories.profiles.device(keyTwo, visitor.visitorId)).toMatchObject({
      merged: false,
    })
    expect(await test.deps.repositories.profiles.device(keyOne, visitor.visitorId)).toMatchObject({
      merged: true,
    })
    expect(await userProfile(test, 'user-one')).toEqual(first)
    const second = await userProfile(test, 'user-two')
    expect(second?.counters['custom:browse']).toBeUndefined()
    expect(second?.counters['custom:purchase']?.total).toBe(1)
    expect(second?.sessionCount).toBe(0)
    expect(second?.mergedVisitors).toEqual([])
  })

  it('treats the visitor as new when the user profile it is linked to no longer exists', async () => {
    const test = await createTestApplication()
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), await visitor.userLink(USER, { profile: { plan: 'pro' } })])
    await test.deps.repositories.profiles.deleteProfile(`u:${await keyOf(test, USER)}`)
    test.clock.advance(1000)
    const sent = await visitor.send([visitor.custom('signup')])
    expect(sent.body.accepted).toBe(1)
    const profile = await visitor.profile()
    expect(profile).toMatchObject({ id: `v:${visitor.visitorId}`, kind: 'anonymous', properties: {} })
    expect(profile?.counters['custom:signup']?.total).toBe(1)
    expect(await userProfile(test, USER)).toBeNull()
  })

  it('treats the visitor as new when the user profile expired with the retention period', async () => {
    const test = await createTestApplication({ environment: { AYUMI_PROFILE_RETENTION_DAYS: '30' } })
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), await visitor.userLink(USER)])
    const linkedAt = test.clock.now()
    test.clock.set(linkedAt + 30 * 86_400_000 - 60_000)
    await test.deps.repositories.profiles.resolveVisitor(visitor.visitorId, { live: [] })
    test.clock.set(linkedAt + 30 * 86_400_000 + 60_000)
    const sent = await visitor.send([visitor.sessionStart()])
    expect(sent.body.accepted).toBe(1)
    expect((await visitor.profile())?.id).toBe(`v:${visitor.visitorId}`)
  })
})
