import type { Profile, ProfileLink } from '@ayumi-cx/core'
import { expect, it } from 'vitest'
import { ConditionFailedError, TransientStoreError } from '../../src/kernel/ports/document-store.js'
import { keys } from '../../src/storage/keys.js'
import { createProfilesRepository } from '../../src/storage/profiles.js'
import type { ProfilesRepository } from '../../src/storage/profiles.js'
import { TIMEZONE, profileOf, userKey, visitorId } from './fixtures.js'
import { describeEachStore } from './harness.js'
import type { StorageHarness } from './harness.js'

const DAY_MS = 86_400_000
const INPUT = { live: [] }
const VISITOR = visitorId(1)
const USER = userKey('A')
const OTHER_USER = userKey('B')
const ANONYMOUS = `v:${VISITOR}`
const IDENTIFIED = `u:${USER}`

function repositoryOf(harness: StorageHarness): ProfilesRepository {
  return createProfilesRepository({
    store: harness.store,
    clock: harness.clock,
    retention: harness.config,
    timezone: TIMEZONE,
  })
}

async function seedAnonymous(harness: StorageHarness, profiles: ProfilesRepository): Promise<Profile> {
  const profile = profileOf(ANONYMOUS, harness.clock.now(), {
    sessionCount: 2,
    properties: { plan: 'basic', city: 'Osaka' },
    platforms: ['web'],
  })
  await profiles.commit(profile, { ifAbsent: true })
  return profile
}

async function seedIdentified(harness: StorageHarness, profiles: ProfilesRepository): Promise<Profile> {
  const profile = profileOf(IDENTIFIED, harness.clock.now(), {
    sessionCount: 3,
    properties: { plan: 'premium' },
    platforms: ['ios'],
  })
  await profiles.commit(profile, { ifAbsent: true })
  return profile
}

async function linkData(harness: StorageHarness): Promise<ProfileLink | Profile | undefined> {
  const key = keys.profile(ANONYMOUS)
  return (await harness.store.inner.get<ProfileLink | Profile>(key.pk, key.sk))?.data
}

describeEachStore('profiles repository', (open) => {
  it('resolves an unknown visitor with one read and nothing to commit against', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    expect(await profiles.resolveVisitor(VISITOR, INPUT)).toEqual({
      profileId: ANONYMOUS,
      profile: null,
      version: null,
      linked: false,
    })
    expect(harness.store.counts()).toMatchObject({ get: 1, put: 0, query: 0 })
  })

  it('commits a new profile with ifAbsent and later versions with ifVersion', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    const profile = profileOf(ANONYMOUS, harness.clock.now())
    expect(await profiles.commit(profile, { ifAbsent: true })).toBe(1)
    await expect(profiles.commit(profile, { ifAbsent: true })).rejects.toBeInstanceOf(ConditionFailedError)
    expect(await profiles.commit({ ...profile, sessionCount: 1 }, { ifVersion: 1 })).toBe(2)
    await expect(profiles.commit(profile, { ifVersion: 1 })).rejects.toBeInstanceOf(ConditionFailedError)
    harness.store.resetCalls()
    const resolved = await profiles.resolveVisitor(VISITOR, INPUT)
    expect(resolved).toMatchObject({ profileId: ANONYMOUS, version: 2, linked: false })
    expect(resolved.profile?.sessionCount).toBe(1)
    expect(harness.store.reads()).toBe(1)
    expect(harness.store.writes()).toBe(0)
  })

  it('PRIV-07: expires a one-session anonymous profile after 7 days and any other with the retention period', async () => {
    const harness = await open({ AYUMI_PROFILE_RETENTION_DAYS: '100' })
    const profiles = repositoryOf(harness)
    const now = harness.clock.now()
    await profiles.commit(profileOf(ANONYMOUS, now, { sessionCount: 1 }), { ifAbsent: true })
    await profiles.commit(profileOf(IDENTIFIED, now, { sessionCount: 1 }), { ifAbsent: true })
    harness.clock.advance(7 * DAY_MS - 1000)
    expect((await profiles.read(ANONYMOUS))?.expiresAt).toBe((now + 7 * DAY_MS) / 1000)
    harness.clock.advance(1000)
    expect(await profiles.read(ANONYMOUS)).toBeNull()
    expect((await profiles.read(IDENTIFIED))?.expiresAt).toBe((now + 100 * DAY_MS) / 1000)
    harness.clock.set(now + 100 * DAY_MS)
    expect(await profiles.read(IDENTIFIED)).toBeNull()
    await profiles.commit(profileOf(ANONYMOUS, harness.clock.now(), { sessionCount: 2 }), { ifAbsent: true })
    expect((await profiles.read(ANONYMOUS))?.expiresAt).toBe((harness.clock.now() + 100 * DAY_MS) / 1000)
  })

  it('merges an anonymous profile into the identified one in the order of the protocol', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    await seedAnonymous(harness, profiles)
    await seedIdentified(harness, profiles)
    harness.store.resetCalls()
    const resolved = await profiles.link(VISITOR, USER, INPUT)
    const writes = harness.store.calls.filter((call) => call.operation === 'put')
    expect(writes.map((call) => `${call.pk ?? ''}/${call.sk ?? ''}`)).toEqual([
      `PROFILE#${ANONYMOUS}/P`,
      `PROFILE#${IDENTIFIED}/V#${VISITOR}`,
      `PROFILE#${IDENTIFIED}/P`,
      `PROFILE#${ANONYMOUS}/P`,
    ])
    expect(resolved.profileId).toBe(IDENTIFIED)
    expect(resolved.linked).toBe(true)
    expect(resolved.profile).toMatchObject({
      id: IDENTIFIED,
      kind: 'identified',
      sessionCount: 5,
      properties: { plan: 'premium', city: 'Osaka' },
      mergedVisitors: [VISITOR],
    })
    expect(new Set(resolved.profile?.platforms)).toEqual(new Set(['web', 'ios']))
    expect(await linkData(harness)).toEqual({ kind: 'link', linkedTo: IDENTIFIED })
    expect(await profiles.device(USER, VISITOR)).toMatchObject({ visitorId: VISITOR, merged: true })
    harness.store.resetCalls()
    const again = await profiles.resolveVisitor(VISITOR, INPUT)
    expect(again).toEqual(resolved)
    expect(harness.store.reads()).toBe(2)
    expect(harness.store.writes()).toBe(0)
  })

  it('creates the identified profile from the anonymous one when it does not exist yet', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    await seedAnonymous(harness, profiles)
    const resolved = await profiles.link(VISITOR, USER, INPUT)
    expect(resolved.version).toBe(1)
    expect(resolved.profile).toMatchObject({ id: IDENTIFIED, kind: 'identified', sessionCount: 2 })
    expect(resolved.profile?.mergedVisitors).toEqual([VISITOR])
  })

  it.each([
    { step: 2, timing: 'before' as const },
    { step: 2, timing: 'after' as const },
    { step: 3, timing: 'before' as const },
    { step: 3, timing: 'after' as const },
    { step: 4, timing: 'before' as const },
    { step: 4, timing: 'after' as const },
  ])(
    'completes a merge that stopped $timing write $step when the visitor is resolved next',
    async ({ step, timing }) => {
      const harness = await open()
      const profiles = repositoryOf(harness)
      await seedAnonymous(harness, profiles)
      await seedIdentified(harness, profiles)
      harness.store.failNext('put', { skip: step - 1, timing })
      await expect(profiles.link(VISITOR, USER, INPUT)).rejects.toBeInstanceOf(TransientStoreError)
      const resumed = await profiles.resolveVisitor(VISITOR, INPUT)
      expect(resumed.profileId).toBe(IDENTIFIED)
      expect(resumed.profile).toMatchObject({ sessionCount: 5, mergedVisitors: [VISITOR] })
      expect(await linkData(harness)).toEqual({ kind: 'link', linkedTo: IDENTIFIED })
      expect(await profiles.device(USER, VISITOR)).toMatchObject({ merged: true })
      const settled = await profiles.resolveVisitor(VISITOR, INPUT)
      expect(settled.profile?.sessionCount).toBe(5)
      expect(settled.version).toBe(resumed.version)
    },
  )

  it('leaves the anonymous profile untouched when the first write of a merge fails', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    const anonymous = await seedAnonymous(harness, profiles)
    harness.store.failNext('put')
    await expect(profiles.link(VISITOR, USER, INPUT)).rejects.toBeInstanceOf(TransientStoreError)
    expect(await linkData(harness)).toEqual(anonymous)
    expect(await profiles.read(IDENTIFIED)).toBeNull()
  })

  it('also completes a pending merge when the same link is requested again', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    await seedAnonymous(harness, profiles)
    await seedIdentified(harness, profiles)
    harness.store.failNext('put', { skip: 2 })
    await expect(profiles.link(VISITOR, USER, INPUT)).rejects.toBeInstanceOf(TransientStoreError)
    const resolved = await profiles.link(VISITOR, USER, INPUT)
    expect(resolved.profile?.sessionCount).toBe(5)
    expect(await linkData(harness)).toEqual({ kind: 'link', linkedTo: IDENTIFIED })
  })

  it('restarts the link when the anonymous profile changed between the read and the first write', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    const anonymous = await seedAnonymous(harness, profiles)
    await profiles.commit({ ...anonymous, sessionCount: 4 }, { ifVersion: 1 })
    harness.store.failNext('put', { error: new ConditionFailedError() })
    const resolved = await profiles.link(VISITOR, USER, INPUT)
    expect(resolved.profile?.sessionCount).toBe(4)
    expect(harness.store.calls.filter((call) => call.failed)).toHaveLength(1)
  })

  it('links a visitor without a profile: device record first, then the link, then the profile', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    const resolved = await profiles.link(VISITOR, USER, INPUT)
    const writes = harness.store.calls.filter((call) => call.operation === 'put')
    expect(writes.map((call) => `${call.pk ?? ''}/${call.sk ?? ''}`)).toEqual([
      `PROFILE#${IDENTIFIED}/V#${VISITOR}`,
      `PROFILE#${ANONYMOUS}/P`,
      `PROFILE#${IDENTIFIED}/P`,
    ])
    expect(resolved).toMatchObject({ profileId: IDENTIFIED, version: 1, linked: true })
    expect(resolved.profile).toMatchObject({ kind: 'identified', mergedVisitors: [], sessionCount: 0 })
    expect(await linkData(harness)).toEqual({ kind: 'link', linkedTo: IDENTIFIED })
    expect(await profiles.device(USER, VISITOR)).toMatchObject({ visitorId: VISITOR, merged: false })
  })

  it('never leaves a link without its device record when a link without merge is interrupted', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    harness.store.failNext('put', { skip: 1 })
    await expect(profiles.link(VISITOR, USER, INPUT)).rejects.toBeInstanceOf(TransientStoreError)
    expect(await linkData(harness)).toBeUndefined()
    expect(await profiles.device(USER, VISITOR)).toMatchObject({ merged: false })
  })

  it('re-points a linked visitor to another user without moving data', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    await seedAnonymous(harness, profiles)
    const first = await profiles.link(VISITOR, USER, INPUT)
    const second = await profiles.link(VISITOR, OTHER_USER, INPUT)
    expect(second.profileId).toBe(`u:${OTHER_USER}`)
    expect(second.profile).toMatchObject({ sessionCount: 0, mergedVisitors: [] })
    expect(await linkData(harness)).toEqual({ kind: 'link', linkedTo: `u:${OTHER_USER}` })
    expect(await profiles.device(OTHER_USER, VISITOR)).toMatchObject({ merged: false })
    expect(await profiles.device(USER, VISITOR)).toMatchObject({ merged: true })
    expect((await profiles.resolveUser(USER)).profile).toEqual(first.profile)
  })

  it('finishes a pending merge into the earlier user before re-pointing', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    await seedAnonymous(harness, profiles)
    harness.store.failNext('put', { skip: 1 })
    await expect(profiles.link(VISITOR, USER, INPUT)).rejects.toBeInstanceOf(TransientStoreError)
    const second = await profiles.link(VISITOR, OTHER_USER, INPUT)
    expect(second.profile?.sessionCount).toBe(0)
    expect((await profiles.resolveUser(USER)).profile).toMatchObject({
      sessionCount: 2,
      mergedVisitors: [VISITOR],
    })
    expect(await linkData(harness)).toEqual({ kind: 'link', linkedTo: `u:${OTHER_USER}` })
  })

  it('does not merge twice when the visitor is already in mergedVisitors', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    const anonymous = await seedAnonymous(harness, profiles)
    await profiles.link(VISITOR, USER, INPUT)
    const key = keys.profile(ANONYMOUS)
    const stale: ProfileLink = { kind: 'link', linkedTo: IDENTIFIED, pending: anonymous }
    await harness.store.inner.put({ ...key, data: stale })
    const resolved = await profiles.resolveVisitor(VISITOR, INPUT)
    expect(resolved.profile?.sessionCount).toBe(2)
    expect(await linkData(harness)).toEqual({ kind: 'link', linkedTo: IDENTIFIED })
  })

  it('deletes a link whose target no longer exists and treats the visitor as new', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    await profiles.link(VISITOR, USER, INPUT)
    await profiles.deleteProfile(IDENTIFIED)
    expect(await profiles.resolveVisitor(VISITOR, INPUT)).toEqual({
      profileId: ANONYMOUS,
      profile: null,
      version: null,
      linked: false,
    })
    expect(await linkData(harness)).toBeUndefined()
  })

  it('rewrites the link and the device record when less than the retention minus 30 days is left', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    await seedAnonymous(harness, profiles)
    const linked = await profiles.link(VISITOR, USER, INPUT)
    const linkedAt = harness.clock.now()
    harness.clock.advance(30 * DAY_MS)
    harness.store.resetCalls()
    await profiles.resolveVisitor(VISITOR, INPUT)
    expect(harness.store.writes()).toBe(0)
    harness.clock.advance(DAY_MS)
    if (linked.profile === null) throw new Error('the profile is missing')
    await profiles.commit(
      { ...linked.profile, lastSeenAt: new Date(harness.clock.now()).toISOString() },
      { ifVersion: linked.version ?? 0 },
    )
    harness.store.resetCalls()
    const resolved = await profiles.resolveVisitor(VISITOR, INPUT)
    expect(resolved.linked).toBe(true)
    expect(harness.store.count('put')).toBe(2)
    const expected = (harness.clock.now() + 395 * DAY_MS) / 1000
    expect((await profiles.read(ANONYMOUS))?.expiresAt).toBe(expected)
    const deviceKey = keys.device(USER, VISITOR)
    const device = await harness.store.inner.get<{ linkedAt: string; merged: boolean }>(
      deviceKey.pk,
      deviceKey.sk,
    )
    expect(device?.expiresAt).toBe(expected)
    expect(device?.data).toMatchObject({ merged: true, linkedAt: new Date(linkedAt).toISOString() })
  })

  it('offers the erasure primitives: link only when it points to the profile, device, profile', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    await seedAnonymous(harness, profiles)
    await profiles.link(VISITOR, USER, INPUT)
    await profiles.link(visitorId(2), USER, INPUT)
    const page = await profiles.devices(USER, { limit: 1 })
    expect(page.items.map((item) => item.visitorId)).toEqual([VISITOR])
    expect(page.cursor).not.toBeNull()
    const rest = await profiles.devices(USER, { limit: 1, cursor: page.cursor ?? '' })
    expect(rest.items.map((item) => item.visitorId)).toEqual([visitorId(2)])
    expect(rest.cursor).toBeNull()
    expect(await profiles.deleteLink(VISITOR, `u:${OTHER_USER}`)).toBe(false)
    expect(await linkData(harness)).toEqual({ kind: 'link', linkedTo: IDENTIFIED })
    expect(await profiles.deleteLink(VISITOR, IDENTIFIED)).toBe(true)
    expect(await profiles.deleteLink(VISITOR, IDENTIFIED)).toBe(false)
    await profiles.deleteDevice(USER, VISITOR)
    await profiles.deleteDevice(USER, VISITOR)
    expect(await profiles.device(USER, VISITOR)).toBeNull()
    expect((await profiles.resolveUser(USER)).profile).not.toBeNull()
    await profiles.deleteProfile(IDENTIFIED)
    expect(await profiles.resolveUser(USER)).toEqual({
      profileId: IDENTIFIED,
      profile: null,
      version: null,
      linked: false,
    })
  })

  it('never deletes an anonymous profile through deleteLink', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    await seedAnonymous(harness, profiles)
    expect(await profiles.deleteLink(VISITOR, ANONYMOUS)).toBe(false)
    expect((await profiles.resolveVisitor(VISITOR, INPUT)).profile).not.toBeNull()
  })

  it('refuses a stored document that is not a profile record', async () => {
    const harness = await open()
    const profiles = repositoryOf(harness)
    const key = keys.profile(ANONYMOUS)
    await harness.store.inner.put({ ...key, data: { kind: 'anonymous', id: ANONYMOUS, extra: true } })
    await expect(profiles.resolveVisitor(VISITOR, INPUT)).rejects.toMatchObject({ name: 'StoredDataError' })
  })
})
