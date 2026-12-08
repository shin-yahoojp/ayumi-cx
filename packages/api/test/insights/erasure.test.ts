import { formatTimestamp, userKey } from '@ayumi-cx/core'
import type { ProfileEraseResponse, ProfileLookupResponse, StoredEvent } from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createMemoryStore } from '../../src/drivers/memory.js'
import { issueHandle, resolveHandle } from '../../src/modules/insights/handles.js'
import { openProfileCursor, sealProfileCursor } from '../../src/modules/insights/shared.js'
import { TransientStoreError } from '../../src/kernel/ports/document-store.js'
import type { TestOperator } from '../support/campaigns.js'
import { createFakeClock } from '../support/fake-clock.js'
import { createVisitor, uniqueId } from '../support/ingestion.js'
import type { TestVisitor } from '../support/ingestion.js'
import type { TestApplication } from '../support/index.js'
import { WRITE_OPERATIONS } from '../support/instrumented-store.js'
import { createScannableStore } from '../support/scannable-store.js'
import type { ScannableStore } from '../support/scannable-store.js'
import { auditEntries, expectAbsent, expectError, expectOk, operators, setup } from './helpers.js'

let test: TestApplication
let scannable: ScannableStore

afterEach(async () => {
  await test.close()
})

const USER_ID = 'member-erase-1'
const OTHER_USER_ID = 'member-erase-2'

interface World {
  readonly merged: TestVisitor
  readonly plain: TestVisitor
  readonly moved: TestVisitor
  readonly stranger: TestVisitor
  readonly userKey: string
  readonly otherKey: string
  readonly erasedEventIds: string[]
  readonly keptEventIds: string[]
}

async function start(): Promise<void> {
  const clock = createFakeClock()
  scannable = createScannableStore(createMemoryStore({ clock }))
  test = await setup({ store: scannable })
  test.clock.set(clock.now())
}

async function eventIds(visitor: TestVisitor): Promise<StoredEvent[]> {
  return visitor.history()
}

async function serverCustom(userId: string, name: string): Promise<string> {
  const id = uniqueId('dddddddd')
  const key = test.addApiKey({ scopes: ['events:write'] })
  const event = {
    id,
    timestamp: formatTimestamp(test.clock.now()),
    type: 'custom',
    subject: { userId },
    name,
  }
  const response = await test.apiKey(key).post('/v1/server/events', { events: [event] })
  expect(response.status).toBe(200)
  return id
}

async function buildWorld(): Promise<World> {
  const merged = createVisitor(test)
  const plain = createVisitor(test, { platform: 'android' })
  const moved = createVisitor(test)
  const stranger = createVisitor(test)
  const tick = (): void => {
    test.clock.advance(1000)
  }
  await merged.send([merged.sessionStart(), merged.custom('browse')])
  tick()
  await merged.send([await merged.userLink(USER_ID)])
  tick()
  await merged.send([merged.custom('after_link')])
  tick()
  await plain.send([await plain.userLink(USER_ID)])
  tick()
  await plain.send([plain.custom('on_phone')])
  tick()
  await moved.send([await moved.userLink(USER_ID)])
  tick()
  await moved.send([moved.custom('while_first_user')])
  tick()
  await moved.send([await moved.userLink(OTHER_USER_ID)])
  tick()
  await moved.send([moved.custom('while_second_user')])
  tick()
  const serverId = await serverCustom(USER_ID, 'server_side')
  const otherServerId = await serverCustom(OTHER_USER_ID, 'other_server_side')
  await stranger.send([stranger.sessionStart()])
  const key = await userKey(test.secrets.keys, USER_ID)
  const otherKey = await userKey(test.secrets.keys, OTHER_USER_ID)
  const profileId = `u:${key}`
  const mine = (event: StoredEvent): boolean =>
    event.profileId === profileId || event.profileId === `v:${merged.visitorId}`
  const movedEvents = await eventIds(moved)
  const erasedEventIds = [
    ...(await eventIds(merged)).map((event) => event.id),
    ...(await eventIds(plain)).map((event) => event.id),
    ...movedEvents.filter(mine).map((event) => event.id),
    serverId,
  ]
  const keptEventIds = [
    ...movedEvents.filter((event) => !mine(event)).map((event) => event.id),
    ...(await eventIds(stranger)).map((event) => event.id),
    otherServerId,
  ]
  expect(erasedEventIds.length).toBeGreaterThanOrEqual(8)
  expect(keptEventIds.length).toBeGreaterThanOrEqual(3)
  return { merged, plain, moved, stranger, userKey: key, otherKey, erasedEventIds, keptEventIds }
}

async function handleFor(operator: TestOperator, subject: Record<string, string>): Promise<string> {
  const response = await operator.http.post('/v1/admin/profiles/lookup', { subject })
  return (await expectOk<ProfileLookupResponse>(response)).handle
}

async function eraseAll(operator: TestOperator, handle: string): Promise<{ calls: number; erased: number }> {
  let cursor: string | undefined
  let erased = 0
  for (let calls = 1; calls <= 50; calls += 1) {
    const response = await operator.http.post('/v1/admin/profiles/erase', {
      handle,
      ...(cursor === undefined ? {} : { cursor }),
    })
    const page = await expectOk<ProfileEraseResponse>(response)
    erased += page.erased
    if (page.done) {
      expect(page.cursor).toBeNull()
      return { calls, erased }
    }
    expect(page.cursor).not.toBeNull()
    cursor = page.cursor ?? undefined
  }
  throw new Error('the erasure did not end')
}

async function expectErased(world: World): Promise<void> {
  const dump = JSON.stringify(await scannable.dump())
  for (const id of world.erasedEventIds) expect(dump.includes(id), `event ${id} is gone`).toBe(false)
  expect(dump.includes(world.merged.visitorId)).toBe(false)
  expect(dump.includes(world.plain.visitorId)).toBe(false)
  expect(dump.includes(`u:${world.userKey}`)).toBe(false)
  expect(dump.includes(`PROFILE#u:${world.userKey}`)).toBe(false)
  for (const id of world.keptEventIds) expect(dump.includes(id), `event ${id} is kept`).toBe(true)
  expect(dump.includes(world.moved.visitorId)).toBe(true)
  expect(dump.includes(`u:${world.otherKey}`)).toBe(true)
  expect(dump.includes(world.stranger.visitorId)).toBe(true)
}

describe('erasure', () => {
  it('removes everything of the person in the order of 12.4, keeps the re-pointed visitor of another user, and a second run is a no-op', async () => {
    await start()
    const { admin } = await operators(test)
    const world = await buildWorld()
    const handle = await handleFor(admin, { userId: USER_ID })
    test.store.resetCalls()
    const result = await eraseAll(admin, handle)
    expect(result.erased).toBe(world.erasedEventIds.length)
    await expectErased(world)
    const steps = test.store.calls
      .filter(
        (call) =>
          (call.operation === 'delete' ||
            (call.operation === 'query' && String(call.pk).startsWith('EVENT#'))) &&
          !call.failed,
      )
      .map((call) => `${call.operation} ${String(call.pk)} ${String(call.sk)}`)
    const at = (prefix: string): number => steps.findIndex((step) => step.startsWith(prefix))
    const devicesDone: number[] = []
    for (const visitor of [world.merged, world.plain, world.moved]) {
      const events = at(`query EVENT#v:${visitor.visitorId}`)
      const device = at(`delete PROFILE#u:${world.userKey} V#${visitor.visitorId}`)
      expect(events).toBeGreaterThanOrEqual(0)
      expect(device).toBeGreaterThan(events)
      const link = at(`delete PROFILE#v:${visitor.visitorId} P`)
      if (visitor === world.moved) expect(link).toBe(-1)
      else expect(link > events && link < device).toBe(true)
      devicesDone.push(device)
    }
    expect(at(`query EVENT#u:${world.userKey}`)).toBeGreaterThan(Math.max(...devicesDone))
    expect(steps.at(-1)).toBe(`delete PROFILE#u:${world.userKey} P`)
    expect(steps.filter((step) => step === `delete PROFILE#u:${world.userKey} P`)).toHaveLength(1)

    const again = await admin.http.post('/v1/admin/profiles/erase', { handle })
    expect(await expectOk<ProfileEraseResponse>(again)).toEqual({ done: true, cursor: null, erased: 0 })
    await expectError(
      await admin.http.post('/v1/admin/profiles/lookup', { subject: { userId: USER_ID } }),
      404,
      'not_found',
    )
    const other = await expectOk<ProfileLookupResponse>(
      await admin.http.post('/v1/admin/profiles/lookup', { subject: { visitorId: world.moved.visitorId } }),
    )
    expect(other.profile.id).toBe(`u:${world.otherKey}`)

    const erasures = (await auditEntries(test)).filter((entry) => entry.action === 'profile.erase')
    expect(erasures.length).toBe(result.calls + 1)
    expect(erasures.every((entry) => entry.outcome === 'success' && entry.target?.type === 'profile')).toBe(
      true,
    )
    expectAbsent(
      [await auditEntries(test), test.logs],
      [
        world.userKey,
        world.merged.visitorId,
        world.plain.visitorId,
        world.moved.visitorId,
        USER_ID,
        ...world.erasedEventIds,
      ],
    )
  })

  it('resumes after an interruption at every write and still removes everything', async () => {
    await start()
    const { admin } = await operators(test)
    const world = await buildWorld()
    const handle = await handleFor(admin, { userId: USER_ID })
    let failures = 0
    let cursor: string | undefined
    for (let attempt = 0; attempt < 200; attempt += 1) {
      test.store.failNext('any', {
        error: new TransientStoreError(),
        when: (call) => WRITE_OPERATIONS.includes(call.operation) && !String(call.pk).startsWith('AUDIT'),
        skip: attempt % 3,
      })
      const response = await admin.http.post('/v1/admin/profiles/erase', {
        handle,
        ...(cursor === undefined ? {} : { cursor }),
      })
      test.store.clearFailures()
      if (response.status === 503) {
        failures += 1
        continue
      }
      const page = await expectOk<ProfileEraseResponse>(response)
      if (page.done) break
      cursor = page.cursor ?? undefined
    }
    expect(failures).toBeGreaterThan(0)
    await expectErased(world)
    const outcomes = (await auditEntries(test))
      .filter((entry) => entry.action === 'profile.erase')
      .map((entry) => entry.outcome)
    expect(outcomes.filter((outcome) => outcome === 'failure')).toHaveLength(failures)
  })

  it('completes with a new handle after an interrupted run, as long as the profile is still there', async () => {
    await start()
    const { admin } = await operators(test)
    const world = await buildWorld()
    const first = await handleFor(admin, { userId: USER_ID })
    test.store.failNext('delete', { error: new TransientStoreError(), skip: 1 })
    await expectError(
      await admin.http.post('/v1/admin/profiles/erase', { handle: first }),
      503,
      'unavailable',
    )
    test.store.clearFailures()
    const second = await handleFor(admin, { userId: USER_ID })
    await eraseAll(admin, second)
    await expectErased(world)
  })

  it('erases an anonymous visitor with steps 2 and 3 only', async () => {
    await start()
    const { admin } = await operators(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.custom('lonely')])
    const kept = createVisitor(test)
    await kept.send([kept.sessionStart()])
    const ids = (await visitor.history()).map((event) => event.id)
    const handle = await handleFor(admin, { visitorId: visitor.visitorId })
    expect(await eraseAll(admin, handle)).toEqual({ calls: 1, erased: 2 })
    const dump = JSON.stringify(await scannable.dump())
    expect(dump.includes(visitor.visitorId)).toBe(false)
    for (const id of ids) expect(dump.includes(id)).toBe(false)
    expect(dump.includes(kept.visitorId)).toBe(true)
  })

  it('leaves the link of a visitor that was merged after its anonymous handle was issued', async () => {
    await start()
    const { admin } = await operators(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    const handle = await handleFor(admin, { visitorId: visitor.visitorId })
    test.clock.advance(1000)
    await visitor.send([await visitor.userLink(USER_ID)])
    await eraseAll(admin, handle)
    const found = await expectOk<ProfileLookupResponse>(
      await admin.http.post('/v1/admin/profiles/lookup', { subject: { visitorId: visitor.visitorId } }),
    )
    expect(found.profile.id).toBe(`u:${await userKey(test.secrets.keys, USER_ID)}`)
    expect(found.linked).toBe(true)
  })

  it('§12.4: removes a link whose conditional delete lost to a concurrent rewrite before the device record', async () => {
    await start()
    const { admin } = await operators(test)
    const world = await buildWorld()
    const profiles = test.deps.repositories.profiles
    const original = profiles.deleteLink.bind(profiles)
    let lost = 0
    profiles.deleteLink = async (visitorId, profileId) => {
      if (lost < 2) {
        lost += 1
        return false
      }
      return original(visitorId, profileId)
    }
    const handle = await handleFor(admin, { userId: USER_ID })
    await eraseAll(admin, handle)
    profiles.deleteLink = original
    expect(lost).toBe(2)
    await expectErased(world)
  })

  it('§12.4: answers unavailable instead of advancing while the link keeps pointing to the profile', async () => {
    await start()
    const { admin } = await operators(test)
    await buildWorld()
    const profiles = test.deps.repositories.profiles
    const original = profiles.deleteLink.bind(profiles)
    profiles.deleteLink = () => Promise.resolve(false)
    const handle = await handleFor(admin, { userId: USER_ID })
    await expectError(await admin.http.post('/v1/admin/profiles/erase', { handle }), 503, 'unavailable')
    profiles.deleteLink = original
    expect(await profiles.read(`u:${await userKey(test.secrets.keys, USER_ID)}`)).not.toBeNull()
  })

  it('PRIV-09: refuses an unsealed or forged cursor and leaves the profile in place', async () => {
    await start()
    const { admin } = await operators(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.custom('kept_until_erased')])
    const handle = await handleFor(admin, { visitorId: visitor.visitorId })
    const jumpToProfile = Buffer.from(JSON.stringify({ s: 'profile' })).toString('base64url')
    for (const cursor of [`e1.${jumpToProfile}`, `e2.${jumpToProfile}`]) {
      await expectError(
        await admin.http.post('/v1/admin/profiles/erase', { handle, cursor }),
        400,
        'validation_failed',
      )
    }
    expect(await visitor.profile()).not.toBeNull()
    expect(await visitor.history()).toHaveLength(2)
  })

  it('PRIV-09: binds a sealed cursor to the profile and the handle it was issued for', async () => {
    await start()
    const schema = z.strictObject({ s: z.literal('own'), c: z.string() })
    const scope = { profileId: 'v:first', handle: 'handle-a' }
    const cursor = await sealProfileCursor(test.deps, 'e2', scope, { s: 'own', c: 'c1.abc' })
    expect(await openProfileCursor(test.deps, 'e2', scope, cursor, schema)).toEqual({
      s: 'own',
      c: 'c1.abc',
    })
    for (const [prefix, other] of [
      ['e2', { ...scope, profileId: 'v:second' }],
      ['e2', { ...scope, handle: 'handle-b' }],
      ['x2', scope],
    ] as const) {
      await expect(openProfileCursor(test.deps, prefix, other, cursor, schema)).rejects.toMatchObject({
        code: 'validation_failed',
      })
    }
  })

  it('§12.4: an erase cursor of an earlier lookup is refused under a new handle, which starts at step 1', async () => {
    await start()
    const { admin } = await operators(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.custom('kept_until_erased')])
    const earlier = await handleFor(admin, { visitorId: visitor.visitorId })
    const profileId = await resolveHandle(test.deps, earlier, admin.session.sessionId)
    const cursor = await sealProfileCursor(test.deps, 'e2', { profileId, handle: earlier }, { s: 'profile' })
    const later = await handleFor(admin, { visitorId: visitor.visitorId })
    await expectError(
      await admin.http.post('/v1/admin/profiles/erase', { handle: later, cursor }),
      400,
      'validation_failed',
    )
    expect(await visitor.profile()).not.toBeNull()
    expect(await visitor.history()).toHaveLength(2)
  })

  it('§16.7: binds a profile handle to its session with the handle key, not the marker key', async () => {
    await start()
    const profileId = `v:${createVisitor(test).visitorId}`
    const handle = await issueHandle(test.deps, profileId, 'ses_one')
    expect(await resolveHandle(test.deps, handle, 'ses_one')).toBe(profileId)
    await expect(resolveHandle(test.deps, handle, 'ses_two')).rejects.toMatchObject({
      code: 'validation_failed',
    })
    const sealed = handle.slice(0, handle.lastIndexOf('~'))
    const { keyedHash } = await import('@ayumi-cx/core')
    const markerBinding = await keyedHash(
      test.deps.secrets.keys.meta,
      `ayumi:profile-handle-binding:v1\nses_one\n${sealed}`,
    )
    await expect(resolveHandle(test.deps, `${sealed}~${markerBinding}`, 'ses_one')).rejects.toMatchObject({
      code: 'validation_failed',
    })
  })

  it('requires profile:erase, recent authentication, CSRF and a valid handle and cursor', async () => {
    await start()
    const { admin, analyst, owner } = await operators(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    const handle = await handleFor(admin, { visitorId: visitor.visitorId })
    const analystHandle = await handleFor(analyst, { visitorId: visitor.visitorId })
    await expectError(
      await analyst.http.post('/v1/admin/profiles/erase', { handle: analystHandle }),
      403,
      'forbidden',
    )
    test.clock.advance(11 * 60_000)
    await expectError(await admin.http.post('/v1/admin/profiles/erase', { handle }), 403, 'reauth_required')
    const fresh = await test.signIn({ role: 'admin', operatorId: admin.id })
    const freshHttp = test.operator(fresh)
    await expectError(await freshHttp.post('/v1/admin/profiles/erase', { handle }), 400, 'validation_failed')
    const ownerHandle = await handleFor(owner, { visitorId: visitor.visitorId })
    await expectError(
      await owner.http.post('/v1/admin/profiles/erase', { handle: ownerHandle }),
      403,
      'reauth_required',
    )
    const current = await test.signIn({ role: 'owner' })
    const http = test.operator(current)
    const currentHandle = (
      await expectOk<ProfileLookupResponse>(
        await http.post('/v1/admin/profiles/lookup', { subject: { visitorId: visitor.visitorId } }),
      )
    ).handle
    await expectError(
      await http.post('/v1/admin/profiles/erase', { handle: currentHandle, cursor: 'e1.eyJzIjoibm9uZSJ9' }),
      400,
      'validation_failed',
    )
    await expectError(
      await http.post('/v1/admin/profiles/erase', { handle: currentHandle, unknown: true }),
      400,
      'validation_failed',
    )
    const noToken = await test.request('/v1/admin/profiles/erase', {
      method: 'POST',
      headers: { Cookie: current.cookie, Origin: test.config.publicUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: currentHandle }),
    })
    await expectError(noToken, 403, 'csrf_failed')
    expect(await visitor.profile()).not.toBeNull()
  })
})
