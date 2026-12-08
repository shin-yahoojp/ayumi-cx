import { expect, it } from 'vitest'
import { TransientStoreError } from '../../src/kernel/ports/document-store.js'
import { createStorage } from '../../src/storage/index.js'
import type { Repositories } from '../../src/storage/index.js'
import { createRecordingLogger, profileOf, storedEvent, userKey, visitorId } from './fixtures.js'
import { describeEachStore } from './harness.js'
import type { StorageHarness } from './harness.js'

const USER = userKey('A')
const OTHER = userKey('B')
const PROFILE_ID = `u:${USER}`
const NONE = { live: [] }

function repositoriesOf(harness: StorageHarness): Repositories {
  return createStorage({
    store: harness.store,
    config: harness.config,
    secrets: harness.secrets,
    clock: harness.clock,
    random: harness.random,
    logger: createRecordingLogger(),
  }).repositories
}

async function eraseEvents(repositories: Repositories, subject: string, owner?: string): Promise<number> {
  let erased = 0
  let cursor: string | undefined
  for (;;) {
    const page = await repositories.events.erase(subject, {
      limit: 2,
      ...(cursor === undefined ? {} : { cursor }),
      ...(owner === undefined ? {} : { select: (event) => event.profileId === owner }),
    })
    erased += page.erased
    if (page.cursor === null) return erased
    cursor = page.cursor
  }
}

async function eraseUser(repositories: Repositories): Promise<void> {
  for (;;) {
    const page = await repositories.profiles.devices(USER, { limit: 2 })
    if (page.items.length === 0) break
    for (const device of page.items) {
      await eraseEvents(repositories, `v:${device.visitorId}`, device.merged ? undefined : PROFILE_ID)
      await repositories.profiles.deleteLink(device.visitorId, PROFILE_ID)
      await repositories.profiles.deleteDevice(USER, device.visitorId)
    }
  }
  await eraseEvents(repositories, PROFILE_ID)
  await repositories.profiles.deleteProfile(PROFILE_ID)
}

async function seed(harness: StorageHarness, repositories: Repositories): Promise<void> {
  const now = harness.clock.now()
  const { profiles, events } = repositories
  await profiles.commit(profileOf(`v:${visitorId(1)}`, now), { ifAbsent: true })
  await events.store(
    `v:${visitorId(1)}`,
    [1, 2, 3].map((index) => storedEvent(index, now + index)),
  )
  await profiles.link(visitorId(1), USER, NONE)
  await profiles.link(visitorId(2), USER, NONE)
  await events.store(`v:${visitorId(2)}`, [
    storedEvent(4, now, { profileId: PROFILE_ID, visitorId: visitorId(2) }),
  ])
  await profiles.link(visitorId(3), USER, NONE)
  await profiles.link(visitorId(3), OTHER, NONE)
  await events.store(`v:${visitorId(3)}`, [
    storedEvent(5, now, { profileId: PROFILE_ID, visitorId: visitorId(3) }),
    storedEvent(6, now + 1, { profileId: `u:${OTHER}`, visitorId: visitorId(3) }),
  ])
  await events.store(
    PROFILE_ID,
    [7, 8, 9].map((index) => storedEvent(index, now + index, { profileId: PROFILE_ID })),
  )
  await events.store(`u:${OTHER}`, [storedEvent(10, now, { profileId: `u:${OTHER}` })])
}

async function partition(harness: StorageHarness, pk: string): Promise<string[]> {
  return (await harness.store.inner.query(pk)).items.map((item) => item.sk)
}

describeEachStore('erasure primitives', (open) => {
  it('finds every device of a user, including one whose link moved on', async () => {
    const harness = await open()
    const repositories = repositoriesOf(harness)
    await seed(harness, repositories)
    const devices = await repositories.profiles.devices(USER, { limit: 10 })
    expect(devices.items.map((device) => [device.visitorId, device.merged])).toEqual([
      [visitorId(1), true],
      [visitorId(2), false],
      [visitorId(3), false],
    ])
    const first = await repositories.profiles.devices(USER, { limit: 2 })
    expect(first.items).toHaveLength(2)
    const rest = await repositories.profiles.devices(USER, { limit: 2, cursor: first.cursor ?? '' })
    expect(rest.items.map((device) => device.visitorId)).toEqual([visitorId(3)])
    expect(await repositories.profiles.device(USER, visitorId(2))).toMatchObject({ merged: false })
    expect(await repositories.profiles.device(USER, visitorId(9))).toBeNull()
  })

  it('lists the devices of a user from, after and through a visitor id', async () => {
    const harness = await open()
    const repositories = repositoriesOf(harness)
    await seed(harness, repositories)
    const ids = async (page: Parameters<typeof repositories.profiles.devices>[1]): Promise<string[]> =>
      (await repositories.profiles.devices(USER, page)).items.map((device) => device.visitorId)
    expect(await ids({ limit: 10, after: visitorId(1) })).toEqual([visitorId(2), visitorId(3)])
    expect(await ids({ limit: 10, from: visitorId(2), through: visitorId(2) })).toEqual([visitorId(2)])
    expect(await ids({ limit: 10, from: visitorId(1), through: visitorId(2) })).toEqual([
      visitorId(1),
      visitorId(2),
    ])
    expect(await ids({ limit: 10, after: visitorId(3) })).toEqual([])
    await expect(ids({ limit: 10, after: 'not a visitor' })).rejects.toThrow()
  })

  it('erases events, link and device record of each device, then the own events, and the profile last', async () => {
    const harness = await open()
    const repositories = repositoriesOf(harness)
    await seed(harness, repositories)
    harness.store.resetCalls()
    await eraseUser(repositories)
    const removals = harness.store.calls
      .filter(
        (call) =>
          call.operation === 'delete' || (call.operation === 'query' && call.pk?.startsWith('EVENT#')),
      )
      .map((call) => `${call.operation} ${String(call.pk)} ${String(call.sk)}`)
    const position = (text: string): number => removals.findIndex((removal) => removal.startsWith(text))
    for (const index of [1, 2, 3]) {
      const events = position(`query EVENT#v:${visitorId(index)}`)
      const device = position(`delete PROFILE#u:${USER} V#${visitorId(index)}`)
      expect(events).toBeGreaterThanOrEqual(0)
      expect(device).toBeGreaterThan(events)
      const link = position(`delete PROFILE#v:${visitorId(index)} P`)
      if (index === 3) expect(link).toBe(-1)
      else expect(link > events && link < device).toBe(true)
    }
    const ownEvents = position(`query EVENT#u:${USER}`)
    expect(ownEvents).toBeGreaterThan(position(`delete PROFILE#u:${USER} V#${visitorId(3)}`))
    expect(removals.at(-1)).toBe(`delete PROFILE#u:${USER} P`)
    expect(position(`delete PROFILE#u:${USER} P`)).toBe(removals.length - 1)
    expect(await partition(harness, `PROFILE#u:${USER}`)).toEqual([])
    expect(await partition(harness, `EVENT#u:${USER}`)).toEqual([])
    expect(await partition(harness, `EVENT#v:${visitorId(1)}`)).toEqual([])
    expect(await partition(harness, `EVENT#v:${visitorId(2)}`)).toEqual([])
    expect(await partition(harness, `PROFILE#v:${visitorId(1)}`)).toEqual([])
    expect(await partition(harness, `PROFILE#v:${visitorId(2)}`)).toEqual([])
  })

  it('leaves what belongs to another person: the moved link, its events and the other profile', async () => {
    const harness = await open()
    const repositories = repositoriesOf(harness)
    await seed(harness, repositories)
    await eraseUser(repositories)
    const moved = await repositories.profiles.resolveVisitor(visitorId(3), NONE)
    expect(moved).toMatchObject({ profileId: `u:${OTHER}`, linked: true })
    const kept = await repositories.events.history(`v:${visitorId(3)}`, { limit: 10 })
    expect(kept.items.map((event) => event.profileId)).toEqual([`u:${OTHER}`])
    expect((await repositories.events.history(`u:${OTHER}`, { limit: 10 })).items).toHaveLength(1)
    expect((await repositories.profiles.devices(OTHER, { limit: 10 })).items).toHaveLength(1)
    expect((await repositories.profiles.resolveUser(USER)).profile).toBeNull()
    expect(await repositories.profiles.resolveVisitor(visitorId(1), NONE)).toMatchObject({
      profile: null,
      linked: false,
    })
  })

  it.each([
    ['the events of a device', 'batchDelete', `EVENT#v:${visitorId(1)}`],
    ['a link', 'delete', `PROFILE#v:${visitorId(2)}`],
    ['a device record', 'delete', `PROFILE#u:${USER}`],
    ['the own events', 'batchDelete', `EVENT#u:${USER}`],
  ] as const)(
    'keeps the profile findable when it stops at %s and completes when repeated',
    async (_step, operation, pk) => {
      const harness = await open()
      const repositories = repositoriesOf(harness)
      await seed(harness, repositories)
      const lastQuery = (): string | null =>
        harness.store.calls.filter((call) => call.operation === 'query').at(-1)?.pk ?? null
      harness.store.failNext(operation, {
        error: new TransientStoreError(),
        when: (call) => (operation === 'delete' ? call.pk : lastQuery()) === pk,
      })
      await expect(eraseUser(repositories)).rejects.toBeInstanceOf(TransientStoreError)
      expect((await repositories.profiles.resolveUser(USER)).profile).not.toBeNull()
      await eraseUser(repositories)
      await eraseUser(repositories)
      expect(await partition(harness, `PROFILE#u:${USER}`)).toEqual([])
      expect(await partition(harness, `EVENT#u:${USER}`)).toEqual([])
      for (const index of [1, 2]) {
        expect(await partition(harness, `EVENT#v:${visitorId(index)}`)).toEqual([])
        expect(await partition(harness, `PROFILE#v:${visitorId(index)}`)).toEqual([])
      }
      expect(await partition(harness, `EVENT#v:${visitorId(3)}`)).toHaveLength(1)
    },
  )

  it('erases an anonymous profile with its events and its document', async () => {
    const harness = await open()
    const repositories = repositoriesOf(harness)
    const now = harness.clock.now()
    const subject = `v:${visitorId(7)}`
    await repositories.profiles.commit(profileOf(subject, now), { ifAbsent: true })
    await repositories.events.store(subject, [
      storedEvent(1, now, { visitorId: visitorId(7), profileId: subject }),
    ])
    expect(await eraseEvents(repositories, subject)).toBe(1)
    expect((await repositories.profiles.resolveVisitor(visitorId(7), NONE)).profile).not.toBeNull()
    expect(await repositories.profiles.deleteLink(visitorId(7), PROFILE_ID)).toBe(false)
    await repositories.profiles.deleteProfile(subject)
    await repositories.profiles.deleteProfile(subject)
    expect((await repositories.profiles.resolveVisitor(visitorId(7), NONE)).profile).toBeNull()
  })
})
