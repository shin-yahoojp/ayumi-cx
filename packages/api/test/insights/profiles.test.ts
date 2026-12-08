import { formatTimestamp, profileLookupResponseSchema, userKey } from '@ayumi-cx/core'
import type {
  CampaignState,
  Page,
  ProfileExportPage,
  ProfileLookupResponse,
  StoredEvent,
} from '@ayumi-cx/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { keyedHashHex } from '../../src/storage/documents.js'
import { addOperator, segmentInput, segmentRule, storeProfile } from '../support/campaigns.js'
import type { TestOperator } from '../support/campaigns.js'
import { createVisitor, publishCampaign, uniqueId } from '../support/ingestion.js'
import type { TestVisitor } from '../support/ingestion.js'
import type { TestApplication } from '../support/index.js'
import { auditEntries, expectAbsent, expectError, expectOk, operators, setup } from './helpers.js'

let test: TestApplication

afterEach(async () => {
  await test.close()
})

const USER_ID = 'member-4711'

async function serverEvents(events: unknown[]): Promise<void> {
  const key = test.addApiKey({ scopes: ['events:write'] })
  const response = await test.apiKey(key).post('/v1/server/events', { events })
  expect(response.status).toBe(200)
}

function serverCustom(subject: Record<string, string>, name: string): Record<string, unknown> {
  return {
    id: uniqueId('dddddddd'),
    timestamp: formatTimestamp(test.clock.now()),
    type: 'custom',
    subject,
    name,
  }
}

async function lookup(
  operator: TestOperator,
  subject: Record<string, string>,
): Promise<ProfileLookupResponse> {
  const response = await operator.http.post('/v1/admin/profiles/lookup', { subject })
  return profileLookupResponseSchema.parse(await expectOk<ProfileLookupResponse>(response))
}

async function linkedUser(): Promise<{ merged: TestVisitor; plain: TestVisitor }> {
  const merged = createVisitor(test)
  await merged.send([merged.sessionStart(), merged.custom('browse')])
  test.clock.advance(1000)
  await merged.send([await merged.userLink(USER_ID)])
  test.clock.advance(1000)
  await merged.send([merged.custom('after_link')])
  const plain = createVisitor(test, { platform: 'ios' })
  test.clock.advance(1000)
  await plain.send([await plain.userLink(USER_ID)])
  test.clock.advance(1000)
  await plain.send([plain.custom('on_phone')])
  test.clock.advance(1000)
  await serverEvents([serverCustom({ userId: USER_ID }, 'server_side')])
  return { merged, plain }
}

describe('profile lookup', () => {
  it('PRIV-09: finds an anonymous visitor, writes an audit entry without identifiers and shows pseudonymized values', async () => {
    test = await setup()
    const { analyst } = await operators(test)
    const visitor = createVisitor(test)
    await visitor.send([
      visitor.sessionStart(),
      visitor.profileSet({ email: 'someone@example.com', plan: 'gold' }),
    ])
    const result = await lookup(analyst, { visitorId: visitor.visitorId })
    expect(result.profile).toMatchObject({ id: `v:${visitor.visitorId}`, kind: 'anonymous' })
    expect(result.linked).toBe(false)
    expect(result.devices).toEqual([])
    expect(result.moreDevices).toBe(false)
    expect(result.profile.properties.plan).toBe('gold')
    expect(result.profile.properties.email).toMatchObject({
      hashed: expect.stringMatching(/^k1\./) as unknown,
    })
    expectAbsent(result, ['someone@example.com'])
    const [entry] = (await auditEntries(test)).filter((item) => item.action === 'profile.lookup')
    expect(entry).toMatchObject({
      outcome: 'success',
      actor: { type: 'operator', id: analyst.id },
      target: {
        type: 'profile',
        id: await keyedHashHex(test.secrets.keys.auditTarget, `v:${visitor.visitorId}`),
      },
      details: { subject: 'visitor', found: true },
    })
    expect(entry?.target?.id).not.toBe(await keyedHashHex(test.secrets.keys.audit, `v:${visitor.visitorId}`))
    expectAbsent(await auditEntries(test), [visitor.visitorId])
    expectAbsent(test.logs, [visitor.visitorId, 'someone@example.com'])
  })

  it('finds a linked visitor and the user, with devices, segments and campaign states', async () => {
    test = await setup()
    const { analyst, editor } = await operators(test)
    const { merged, plain } = await linkedUser()
    const everyone = await expectOk<{ segment: { id: string } }>(
      await editor.http.post(
        '/v1/admin/segments',
        segmentInput('Everyone', { kind: 'group', op: 'and', children: [] }),
      ),
      201,
    )
    await editor.http.post('/v1/admin/segments', segmentInput('Returning', segmentRule()))
    const key = await userKey(test.secrets.keys, USER_ID)
    const byVisitor = await lookup(analyst, { visitorId: merged.visitorId })
    expect(byVisitor.linked).toBe(true)
    expect(byVisitor.profile).toMatchObject({ id: `u:${key}`, kind: 'identified' })
    expect(byVisitor.devices.map((device) => [device.visitorId, device.merged]).sort()).toEqual(
      [
        [merged.visitorId, true],
        [plain.visitorId, false],
      ].sort(),
    )
    expect(byVisitor.segments.find((segment) => segment.id === everyone.segment.id)?.matches).toBe(true)
    expect(byVisitor.segments.find((segment) => segment.name === 'Returning')?.matches).toBe(false)
    const byUser = await lookup(analyst, { userId: `  ${USER_ID} ` })
    expect(byUser.profile.id).toBe(`u:${key}`)
    expect(byUser.linked).toBe(false)
    expectAbsent([byUser, await auditEntries(test), test.logs], [USER_ID])
    expectAbsent([await auditEntries(test), test.logs], [key, merged.visitorId, plain.visitorId])

    const campaign = await publishCampaign(test, 1)
    const state: CampaignState = {
      impressions: 2,
      clicks: 1,
      dismissals: 0,
      converted: false,
      sessionImpressions: 0,
      dayImpressions: 0,
      revision: 1,
      arm: campaign.definition.variants[0]?.id ?? 'holdout',
      exposedAt: '2026-12-01T00:00:00.000Z',
      lastExposureAt: '2026-12-01T00:00:00.000Z',
      lastTokenIat: 0,
      clicked: true,
    }
    const stored = await storeProfile(test, `v:${uniqueId('eeeeeeee')}`, {
      campaigns: { [campaign.id]: state },
    })
    const withState = await lookup(analyst, { visitorId: stored.id.slice(2) })
    expect(withState.campaigns).toEqual([{ campaignId: campaign.id, name: campaign.name, state }])
  })

  it('answers 404 for unknown subjects and checks input, authentication, permission and CSRF', async () => {
    test = await setup()
    const { analyst, editor, viewer } = await operators(test)
    await expectError(
      await analyst.http.post('/v1/admin/profiles/lookup', { subject: { visitorId: uniqueId() } }),
      404,
      'not_found',
    )
    await expectError(
      await analyst.http.post('/v1/admin/profiles/lookup', { subject: { userId: 'nobody' } }),
      404,
      'not_found',
    )
    expect((await auditEntries(test)).map((entry) => entry.details?.found)).toEqual([false, false])
    for (const subject of [
      {},
      { visitorId: 'x' },
      { visitorId: uniqueId(), userId: 'a' },
      { userId: '   ' },
    ]) {
      await expectError(
        await analyst.http.post('/v1/admin/profiles/lookup', { subject }),
        400,
        'validation_failed',
      )
    }
    await expectError(
      await analyst.http.post('/v1/admin/profiles/lookup', { subject: { visitorId: uniqueId() }, extra: 1 }),
      400,
      'validation_failed',
    )
    const subject = { visitorId: uniqueId() }
    await expectError(await editor.http.post('/v1/admin/profiles/lookup', { subject }), 403, 'forbidden')
    await expectError(await viewer.http.post('/v1/admin/profiles/lookup', { subject }), 403, 'forbidden')
    await expectError(
      await test.anonymous().post('/v1/admin/profiles/lookup', { subject }),
      401,
      'unauthenticated',
    )
    const noToken = await test.request('/v1/admin/profiles/lookup', {
      method: 'POST',
      headers: {
        Cookie: analyst.session.cookie,
        Origin: test.config.publicUrl,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ subject }),
    })
    await expectError(noToken, 403, 'csrf_failed')
  })
})

describe('handles and history', () => {
  async function history(operator: TestOperator, handle: string, limit: number): Promise<StoredEvent[]> {
    const events: StoredEvent[] = []
    let cursor: string | undefined
    for (let pageIndex = 0; pageIndex < 50; pageIndex += 1) {
      const response = await operator.http.post('/v1/admin/profiles/events', {
        handle,
        limit,
        ...(cursor === undefined ? {} : { cursor }),
      })
      const page = await expectOk<Page<StoredEvent>>(response)
      expect(page.items.length).toBeLessThanOrEqual(limit)
      events.push(...page.items)
      if (page.nextCursor === null) return events
      cursor = page.nextCursor
    }
    throw new Error('the history did not end')
  }

  it('merges the own partition and the device partitions newest first, page by page', async () => {
    test = await setup()
    const { analyst } = await operators(test)
    const { merged } = await linkedUser()
    const other = createVisitor(test)
    await other.send([other.custom('someone_else')])
    const { handle } = await lookup(analyst, { visitorId: merged.visitorId })
    const all = await history(analyst, handle, 100)
    const names = all.map((event) => event.name ?? event.type)
    expect(names).toEqual([
      'server_side',
      'on_phone',
      'user_link',
      'after_link',
      'user_link',
      'browse',
      'session_start',
    ])
    const timestamps = all.map((event) => event.timestamp)
    expect([...timestamps].sort().reverse()).toEqual(timestamps)
    for (const limit of [1, 2, 3]) expect(await history(analyst, handle, limit)).toEqual(all)
  })

  it('§12.4: reads a bounded number of device partitions per page and continues with the next ones', async () => {
    test = await setup()
    const { analyst, admin } = await operators(test)
    const expected = new Set<string>()
    const visitors: string[] = []
    for (let device = 0; device < 120; device += 1) {
      const visitorId = `bbbbbbbb-0000-4000-8000-${String(device).padStart(12, '0')}`
      visitors.push(visitorId)
      const link: Record<string, unknown> = {
        id: uniqueId('dddddddd'),
        timestamp: formatTimestamp(test.clock.now()),
        type: 'user_link',
        subject: { visitorId },
        userId: USER_ID,
      }
      const events = [link, ...Array.from({ length: 19 }, () => serverCustom({ visitorId }, 'many_devices'))]
      for (const event of events) expected.add(String(event.id))
      await serverEvents(events)
      test.clock.advance(1000)
    }
    let documents = 0
    const query = test.store.query.bind(test.store)
    vi.spyOn(test.store, 'query').mockImplementation(async (pk, options) => {
      const result = await query(pk, options)
      documents += result.items.length
      return result
    })
    const examined = (): number => {
      const counted = documents + test.store.count('get')
      documents = 0
      return counted
    }
    const { handle } = await lookup(analyst, { visitorId: visitors[0] ?? '' })
    const seen: string[] = []
    let cursor: string | undefined
    for (let pageIndex = 0; pageIndex < 200; pageIndex += 1) {
      test.store.resetCalls()
      examined()
      const response = await analyst.http.post('/v1/admin/profiles/events', {
        handle,
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      })
      const page = await expectOk<Page<StoredEvent>>(response)
      expect(examined()).toBeLessThanOrEqual(2000)
      seen.push(...page.items.map((event) => event.id))
      if (page.nextCursor === null) break
      cursor = page.nextCursor
    }
    expect(seen).toHaveLength(expected.size)
    expect(new Set(seen)).toEqual(expected)
    const { handle: exportHandle } = await lookup(admin, { visitorId: visitors[0] ?? '' })
    const exported: string[] = []
    const devices: string[] = []
    let exportCursor: string | undefined
    for (let pageIndex = 0; pageIndex < 200; pageIndex += 1) {
      test.store.resetCalls()
      examined()
      const response = await admin.http.post('/v1/admin/profiles/export', {
        handle: exportHandle,
        ...(exportCursor === undefined ? {} : { cursor: exportCursor }),
      })
      const page = await expectOk<ProfileExportPage>(response)
      expect(examined()).toBeLessThanOrEqual(2000)
      exported.push(...page.events.map((event) => event.id))
      devices.push(...(page.devices ?? []).map((device) => device.visitorId))
      if (page.nextCursor === null) break
      exportCursor = page.nextCursor
    }
    expect(new Set(exported)).toEqual(expected)
    expect(exported).toHaveLength(expected.size)
    expect([...devices].sort()).toEqual(visitors)
  })

  async function linkDevices(
    count: number,
  ): Promise<{ visitors: string[]; byVisitor: Map<string, string[]> }> {
    const visitors: string[] = []
    const byVisitor = new Map<string, string[]>()
    for (let device = 0; device < count; device += 1) {
      const visitorId = `bbbbbbbb-0000-4000-8000-${String(device).padStart(12, '0')}`
      visitors.push(visitorId)
      byVisitor.set(visitorId, await linkDevice(visitorId, 19))
    }
    return { visitors, byVisitor }
  }

  async function linkDevice(visitorId: string, extra: number): Promise<string[]> {
    const link: Record<string, unknown> = {
      id: uniqueId('dddddddd'),
      timestamp: formatTimestamp(test.clock.now()),
      type: 'user_link',
      subject: { visitorId },
      userId: USER_ID,
    }
    const events = [link, ...Array.from({ length: extra }, () => serverCustom({ visitorId }, 'many_devices'))]
    await serverEvents(events)
    test.clock.advance(1000)
    return events.map((event) => String(event.id))
  }

  async function eventsPage(operator: TestOperator, handle: string, cursor?: string): Promise<Response> {
    return operator.http.post('/v1/admin/profiles/events', {
      handle,
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    })
  }

  it('§12.4: a device record removed between pages does not move a device into the group being read', async () => {
    test = await setup()
    const { analyst } = await operators(test)
    const { visitors, byVisitor } = await linkDevices(120)
    const { handle } = await lookup(analyst, { visitorId: visitors[0] ?? '' })
    const first = await expectOk<Page<StoredEvent>>(await eventsPage(analyst, handle))
    expect(first.nextCursor).not.toBeNull()
    const seen = first.items.map((event) => event.id)
    const key = await userKey(test.secrets.keys, USER_ID)
    await test.deps.repositories.profiles.deleteDevice(key, visitors[0] ?? '')
    let cursor = first.nextCursor ?? undefined
    for (let pageIndex = 0; pageIndex < 200 && cursor !== undefined; pageIndex += 1) {
      const page = await expectOk<Page<StoredEvent>>(await eventsPage(analyst, handle, cursor))
      seen.push(...page.items.map((event) => event.id))
      cursor = page.nextCursor ?? undefined
    }
    expect(cursor).toBeUndefined()
    expect(new Set(seen).size).toBe(seen.length)
    const remaining = visitors.slice(1).flatMap((visitorId) => byVisitor.get(visitorId) ?? [])
    expect(remaining.filter((id) => !seen.includes(id))).toEqual([])
  })

  it('§12.4: a device linked into the range of the group being read ends the cursor with a conflict', async () => {
    test = await setup()
    const { analyst } = await operators(test)
    const { visitors, byVisitor } = await linkDevices(110)
    const { handle } = await lookup(analyst, { visitorId: visitors[0] ?? '' })
    const first = await expectOk<Page<StoredEvent>>(await eventsPage(analyst, handle))
    const cursor = first.nextCursor ?? ''
    const added = await linkDevice('bbbbbbbb-0000-4000-8000-00000000005a', 2)
    await expectError(await eventsPage(analyst, handle, cursor), 409, 'version_conflict')
    const again = await lookup(analyst, { visitorId: visitors[0] ?? '' })
    const seen: string[] = []
    let next: string | undefined
    for (let pageIndex = 0; pageIndex < 200; pageIndex += 1) {
      const page = await expectOk<Page<StoredEvent>>(await eventsPage(analyst, again.handle, next))
      seen.push(...page.items.map((event) => event.id))
      if (page.nextCursor === null) break
      next = page.nextCursor
    }
    expect(new Set(seen).size).toBe(seen.length)
    expect(new Set(seen)).toEqual(new Set([...[...byVisitor.values()].flat(), ...added]))
  })

  it('refuses tampered, expired and foreign handles and invalid cursors', async () => {
    test = await setup()
    const { analyst } = await operators(test)
    const colleague = await addOperator(test, 'analyst')
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    const { handle } = await lookup(analyst, { visitorId: visitor.visitorId })
    const events = (body: Record<string, unknown>, operator = analyst) =>
      operator.http.post('/v1/admin/profiles/events', body)
    expect((await events({ handle })).status).toBe(200)
    const flipped = handle.slice(0, 10) + (handle.charAt(10) === 'A' ? 'B' : 'A') + handle.slice(11)
    const lastFlipped = handle.slice(0, -1) + (handle.endsWith('A') ? 'B' : 'A')
    for (const bad of [flipped, lastFlipped, 'h1.nothing', `${handle}x`, handle.split('~')[0] ?? '']) {
      await expectError(await events({ handle: bad }), 400, 'validation_failed')
    }
    await expectError(await events({ handle }, colleague), 400, 'validation_failed')
    await expectError(await events({ handle, cursor: 'h1.e30' }), 400, 'validation_failed')
    await expectError(await events({ handle, cursor: 'h2.e30' }), 400, 'validation_failed')
    await expectError(await events({ handle, limit: 0 }), 400, 'validation_failed')
    test.clock.advance(15 * 60_000 - 1)
    expect((await events({ handle })).status).toBe(200)
    test.clock.advance(2)
    await expectError(await events({ handle }), 400, 'validation_failed')
  })

  it('§12.4: continues a history cursor only under the handle of the lookup that issued it', async () => {
    test = await setup()
    const { analyst } = await operators(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.custom('first'), visitor.custom('second')])
    const first = await lookup(analyst, { visitorId: visitor.visitorId })
    const page = await expectOk<Page<StoredEvent>>(
      await analyst.http.post('/v1/admin/profiles/events', { handle: first.handle, limit: 1 }),
    )
    expect(page.nextCursor).not.toBeNull()
    const cursor = page.nextCursor ?? ''
    const second = await lookup(analyst, { visitorId: visitor.visitorId })
    expect(second.handle).not.toBe(first.handle)
    await expectError(
      await analyst.http.post('/v1/admin/profiles/events', { handle: second.handle, limit: 1, cursor }),
      400,
      'validation_failed',
    )
    const resumed = await analyst.http.post('/v1/admin/profiles/events', {
      handle: first.handle,
      limit: 1,
      cursor,
    })
    expect((await expectOk<Page<StoredEvent>>(resumed)).items).toHaveLength(1)
  })
})

describe('export', () => {
  it('pages through the profile, the devices and the history, with re-authentication and an audit entry per page', async () => {
    test = await setup()
    const { analyst, admin } = await operators(test)
    const { merged } = await linkedUser()
    const { handle } = await lookup(admin, { visitorId: merged.visitorId })
    const pages: ProfileExportPage[] = []
    let cursor: string | undefined
    do {
      const response = await admin.http.post('/v1/admin/profiles/export', {
        handle,
        ...(cursor === undefined ? {} : { cursor }),
      })
      const page = await expectOk<ProfileExportPage>(response)
      pages.push(page)
      cursor = page.nextCursor ?? undefined
    } while (cursor !== undefined && pages.length < 20)
    expect(pages[0]?.profile?.kind).toBe('identified')
    expect(pages[0]?.devices).toHaveLength(2)
    const exported = pages.flatMap((page) => page.events)
    expect(exported).toHaveLength(7)
    const exports = (await auditEntries(test)).filter((entry) => entry.action === 'profile.export')
    expect(exports).toHaveLength(pages.length)
    expectAbsent(exports, [merged.visitorId, USER_ID])

    const stale = await addOperator(test, 'admin', { authenticatedAt: test.clock.now() - 20 * 60_000 })
    const { handle: staleHandle } = await lookup(stale, { visitorId: merged.visitorId })
    await expectError(
      await stale.http.post('/v1/admin/profiles/export', { handle: staleHandle }),
      403,
      'reauth_required',
    )
    const { handle: analystHandle } = await lookup(analyst, { visitorId: merged.visitorId })
    await expectError(
      await analyst.http.post('/v1/admin/profiles/export', { handle: analystHandle }),
      403,
      'forbidden',
    )
    await expectError(
      await admin.http.post('/v1/admin/profiles/export', { handle, cursor: 'x1.bogus' }),
      400,
      'validation_failed',
    )
  })

  it('answers 404 when the profile of a handle no longer exists', async () => {
    test = await setup()
    const { admin } = await operators(test)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    const { handle } = await lookup(admin, { visitorId: visitor.visitorId })
    await test.deps.repositories.profiles.deleteProfile(`v:${visitor.visitorId}`)
    await expectError(await admin.http.post('/v1/admin/profiles/export', { handle }), 404, 'not_found')
  })
})
