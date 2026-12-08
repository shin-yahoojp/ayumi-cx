import { describe, expect, it } from 'vitest'
import { type PreparedEvent, hashedValue, prepareEvents, userKey } from '../../src/index.js'
import {
  DAY,
  HOUR,
  MINUTE,
  NOW,
  OTHER_VISITOR_ID,
  SESSION_ID,
  VISITOR_ID,
  campaignId,
  eventId,
  iso,
  ringKeyOf,
  variantId,
} from '../support/builders.js'
import {
  ENVIRONMENT,
  FOREIGN_SECRET,
  PREVIOUS_IDENTITY_SECRET,
  clientInput,
  proof,
  serverInput,
  testKeys,
  token,
} from '../support/keys.js'
import { seededRandom } from '../support/random.js'

function clientEvent(index: number, fields: Record<string, unknown>): Record<string, unknown> {
  return { id: eventId(index), timestamp: iso(NOW), sessionId: SESSION_ID, ...fields }
}

async function prepareOne(
  fields: Record<string, unknown>,
  overrides: Parameters<typeof clientInput>[1] = {},
): Promise<Awaited<ReturnType<typeof prepareEvents>>> {
  return prepareEvents(await clientInput([clientEvent(1, fields)], overrides))
}

function only(result: Awaited<ReturnType<typeof prepareEvents>>): PreparedEvent {
  expect(result.rejected).toEqual([])
  expect(result.prepared).toHaveLength(1)
  return result.prepared[0] as PreparedEvent
}

describe('prepareEvents: schema checks event by event', () => {
  it('keeps the valid events of a batch that contains invalid ones, in order', async () => {
    const events = [
      clientEvent(1, { type: 'session_start' }),
      clientEvent(2, { type: 'teleport' }),
      clientEvent(3, { type: 'custom', name: 'added_to_cart', properties: { nested: { a: 1 } } }),
      clientEvent(4, { type: 'custom', name: 'Ayumi_internal' }),
      clientEvent(5, { type: 'custom', name: 'added_to_cart', properties: { sku: 'A-1' } }),
      { type: 'session_start', timestamp: iso(NOW), sessionId: SESSION_ID },
      null,
      42,
      'text',
      [],
    ]
    const result = await prepareEvents(await clientInput(events))
    expect(result.prepared.map((event) => event.id)).toEqual([eventId(1), eventId(5)])
    expect(result.rejected).toEqual([
      { id: eventId(2), reason: 'invalid_event' },
      { id: eventId(3), reason: 'invalid_property' },
      { id: eventId(4), reason: 'reserved_name' },
      { id: '', reason: 'invalid_event' },
      { id: '', reason: 'invalid_event' },
      { id: '', reason: 'invalid_event' },
      { id: '', reason: 'invalid_event' },
      { id: '', reason: 'invalid_event' },
    ])
    expect(result.warnings).toEqual([])
  })

  it('never echoes an identifier that does not have the identifier format', async () => {
    const result = await prepareEvents(
      await clientInput([
        {
          id: '<script>alert(1)</script>',
          type: 'session_start',
          timestamp: iso(NOW),
          sessionId: SESSION_ID,
        },
        { id: 'x'.repeat(5000), type: 'session_start', timestamp: iso(NOW), sessionId: SESSION_ID },
        { id: { toString: () => 'boom' }, type: 'session_start' },
      ]),
    )
    expect(result.rejected).toEqual([
      { id: '', reason: 'invalid_event' },
      { id: '', reason: 'invalid_event' },
      { id: '', reason: 'invalid_event' },
    ])
  })

  it('rejects forbidden property keys as invalid_property', async () => {
    const hostile = JSON.parse('{"__proto__": {"polluted": true}, "plan": "pro"}') as unknown
    const result = await prepareOne({ type: 'profile_set', profile: hostile })
    expect(result.rejected).toEqual([{ id: eventId(1), reason: 'invalid_property' }])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('ignores unknown fields of a client event', async () => {
    const event = only(await prepareOne({ type: 'session_start', futureField: { deep: true } }))
    expect(Object.keys(event).sort()).toEqual([
      'id',
      'occurredAt',
      'platform',
      'receivedAt',
      'ringKey',
      'sessionId',
      'source',
      'subject',
      'timestamp',
      'type',
      'visitorId',
    ])
  })

  it('describes a client event with the facts of the envelope', async () => {
    const event = only(
      await prepareOne(
        { type: 'app_foreground' },
        { origin: { platform: 'ios', device: { locale: 'ja-JP', deviceType: 'mobile', osVersion: '27.2' } } },
      ),
    )
    expect(event).toEqual({
      id: eventId(1),
      type: 'app_foreground',
      timestamp: iso(NOW),
      occurredAt: iso(NOW),
      receivedAt: iso(NOW),
      visitorId: VISITOR_ID,
      sessionId: SESSION_ID,
      platform: 'ios',
      source: 'client',
      device: { locale: 'ja-JP', deviceType: 'mobile', osVersion: '27.2' },
      ringKey: ringKeyOf(eventId(1)),
      subject: { visitorId: VISITOR_ID },
    })
  })

  it('omits an empty device and a device that is not storable', async () => {
    expect(
      only(await prepareOne({ type: 'session_start' }, { origin: { device: {} } })).device,
    ).toBeUndefined()
    const hostile = { locale: 'x'.repeat(500) } as never
    expect(
      only(await prepareOne({ type: 'session_start' }, { origin: { device: hostile } })).device,
    ).toBeUndefined()
  })

  it('refuses input the caller should have validated', async () => {
    const event = clientEvent(1, { type: 'session_start' })
    await expect(
      prepareEvents(await clientInput([event], { origin: { clientTime: 'yesterday' } })),
    ).rejects.toThrow(TypeError)
    await expect(
      prepareEvents(await clientInput([event], { origin: { visitorId: 'short' } })),
    ).rejects.toThrow(TypeError)
    await expect(
      prepareEvents(await clientInput([event], { origin: { platform: 'server' as never } })),
    ).rejects.toThrow(TypeError)
    await expect(prepareEvents(await clientInput([event], { now: Number.NaN }))).rejects.toThrow(TypeError)
    const unknownOrigin = { ...(await clientInput([event])), origin: { kind: 'file' } as never }
    await expect(prepareEvents(unknownOrigin)).rejects.toThrow(TypeError)
    await expect(
      prepareEvents(
        await clientInput([event], {
          identity: { verification: 'off' as never, environment: ENVIRONMENT, secrets: [] },
        }),
      ),
    ).rejects.toThrow(TypeError)
    const many = Array.from({ length: 51 }, (_, index) => clientEvent(index, { type: 'session_start' }))
    await expect(prepareEvents(await clientInput(many))).rejects.toThrow(RangeError)
    const serverMany = Array.from({ length: 101 }, () => ({}))
    await expect(prepareEvents(await serverInput(serverMany))).rejects.toThrow(RangeError)
    expect((await prepareEvents(await clientInput(many.slice(0, 50)))).prepared).toHaveLength(50)
    expect((await prepareEvents(await clientInput([]))).prepared).toEqual([])
  })
})

describe('prepareEvents: time correction', () => {
  it('corrects the client clock with the difference between the server and the client time', async () => {
    const skew = 3 * HOUR
    const event = only(
      await prepareOne(
        { type: 'session_start', timestamp: iso(NOW + skew - 10_000) },
        { origin: { clientTime: iso(NOW + skew) } },
      ),
    )
    expect(event.timestamp).toBe(iso(NOW + skew - 10_000))
    expect(event.occurredAt).toBe(iso(NOW - 10_000))
    expect(event.receivedAt).toBe(iso(NOW))
  })

  it.each([
    ['exactly 7 days old', NOW - 7 * DAY, true],
    ['one millisecond older than 7 days', NOW - 7 * DAY - 1, false],
    ['exactly 5 minutes ahead', NOW + 5 * MINUTE, true],
    ['one millisecond more than 5 minutes ahead', NOW + 5 * MINUTE + 1, false],
  ])('an event %s', async (_name, timestamp, accepted) => {
    const result = await prepareOne({ type: 'session_start', timestamp: iso(timestamp) })
    expect(result.prepared).toHaveLength(accepted ? 1 : 0)
    expect(result.rejected).toEqual(accepted ? [] : [{ id: eventId(1), reason: 'timestamp_out_of_range' }])
  })

  it('judges the range after the correction', async () => {
    const result = await prepareEvents(
      await clientInput(
        [
          clientEvent(1, { type: 'session_start', timestamp: iso(NOW - 30 * DAY) }),
          clientEvent(2, { type: 'session_start', timestamp: iso(NOW) }),
        ],
        { origin: { clientTime: iso(NOW - 30 * DAY) } },
      ),
    )
    expect(result.prepared.map((event) => event.id)).toEqual([eventId(1)])
    expect(result.rejected).toEqual([{ id: eventId(2), reason: 'timestamp_out_of_range' }])
  })

  it('uses the timestamp of a server event as it is', async () => {
    const result = await prepareEvents(
      await serverInput([
        {
          id: 'order-000000000001',
          timestamp: iso(NOW - 2 * DAY),
          type: 'custom',
          subject: { visitorId: VISITOR_ID },
          name: 'order_completed',
        },
        {
          id: 'order-000000000002',
          timestamp: iso(NOW - 8 * DAY),
          type: 'custom',
          subject: { visitorId: VISITOR_ID },
          name: 'order_completed',
        },
      ]),
    )
    expect(result.prepared.map((event) => event.occurredAt)).toEqual([iso(NOW - 2 * DAY)])
    expect(result.rejected).toEqual([{ id: 'order-000000000002', reason: 'timestamp_out_of_range' }])
  })
})

describe('prepareEvents: URL hygiene and redaction', () => {
  it('cleans the page URL, the referrer and the title', async () => {
    const event = only(
      await prepareOne({
        type: 'page_view',
        page: {
          url: 'https://user:secret@shop.example.com/orders/0123456789abcdef0123456789abcdef/view?utm_source=mail&session=abc&utm_campaign=spring#top',
          title: 'Order for jane.doe@example.org',
          referrer: 'https://search.example.org/results/550e8400-e29b-41d4-a716-446655440000?q=private#x',
        },
      }),
    )
    expect(event.page).toEqual({
      url: 'https://shop.example.com/orders/~/view?utm_source=mail&utm_campaign=spring',
      path: '/orders/~/view',
      title: 'Order for [redacted:email]',
      referrer: 'https://search.example.org/results/~',
    })
  })

  it('uses the operator allow-list for query parameters', async () => {
    const event = only(
      await prepareOne(
        { type: 'page_view', page: { url: 'https://shop.example.com/list?page=2&utm_source=mail&q=shoes' } },
        { privacy: { pii: {}, pathPatterns: [], queryAllowlist: ['page', 'q'] } },
      ),
    )
    expect(event.page?.url).toBe('https://shop.example.com/list?page=2&q=shoes')
  })

  it('replaces personal data inside the path and the kept query values', async () => {
    const event = only(
      await prepareOne({
        type: 'page_leave',
        dwellMs: 1200,
        maxScrollPercent: 80,
        page: {
          url: 'https://shop.example.com/account/jane.doe%40example.org/edit?utm_term=4111+1111+1111+1111',
        },
      }),
    )
    expect(event.page).toEqual({
      url: 'https://shop.example.com/account/[redacted:email]/edit?utm_term=[redacted:card]',
      path: '/account/[redacted:email]/edit',
    })
    expect(event.dwellMs).toBe(1200)
    expect(event.maxScrollPercent).toBe(80)
  })

  it('stores the operator pattern instead of a matching path, in the path and in both URLs', async () => {
    const event = only(
      await prepareOne(
        {
          type: 'page_view',
          page: {
            url: 'https://shop.example.com/members/jane/settings?utm_source=mail',
            referrer: 'https://shop.example.com/members/jane/inbox',
          },
        },
        { privacy: { pii: {}, pathPatterns: ['/members/*', '/m?/x'] } },
      ),
    )
    expect(event.page).toEqual({
      url: 'https://shop.example.com/members/*?utm_source=mail',
      path: '/members/*',
      referrer: 'https://shop.example.com/members/*',
    })
    expect(JSON.stringify(event)).not.toContain('jane')
  })

  it('keeps a pattern with a question mark or without a leading slash inside the path of the URL', async () => {
    const question = only(
      await prepareOne(
        { type: 'page_view', page: { url: 'https://shop.example.com/m1/x?utm_source=mail' } },
        { privacy: { pii: {}, pathPatterns: ['/m?/x'] } },
      ),
    )
    expect(question.page).toEqual({ url: 'https://shop.example.com/m%3F/x?utm_source=mail', path: '/m?/x' })
    const bare = only(
      await prepareOne(
        { type: 'page_view', page: { url: 'https://shop.example.com/private/area' } },
        { privacy: { pii: {}, pathPatterns: ['*private*'] } },
      ),
    )
    expect(bare.page).toEqual({ url: 'https://shop.example.com/*private*', path: '*private*' })
    expect(new URL(bare.page?.url ?? '').hostname).toBe('shop.example.com')
  })

  it('drops an unusable referrer or title without rejecting the event', async () => {
    const event = only(
      await prepareOne({
        type: 'page_view',
        page: { url: 'https://shop.example.com/', referrer: 'android-app://com.example.app', title: 7 },
      }),
    )
    expect(event.page).toEqual({ url: 'https://shop.example.com/', path: '/' })
  })

  it('rejects a page event whose URL cannot be stored', async () => {
    const result = await prepareOne({ type: 'page_view', page: { url: 'ftp://files.example.com/a' } })
    expect(result.rejected).toEqual([{ id: eventId(1), reason: 'invalid_event' }])
    const long = await prepareOne(
      { type: 'page_view', page: { url: 'https://shop.example.com/members/a' } },
      { privacy: { pii: {}, pathPatterns: [`/members/*${'x'.repeat(9000)}*`, '/members/*'] } },
    )
    expect(long.prepared[0]?.page?.path).toBe('/members/*')
  })

  it('redacts screen names', async () => {
    const view = only(
      await prepareOne(
        { type: 'screen_view', screen: { name: 'Profile of jane.doe@example.org' } },
        {
          origin: { platform: 'android' },
        },
      ),
    )
    expect(view.screen).toEqual({ name: 'Profile of [redacted:email]' })
    const leave = only(
      await prepareOne({ type: 'screen_leave', dwellMs: 5, screen: { name: 'Card 4111 1111 1111 1111' } }),
    )
    expect(leave.screen).toEqual({ name: 'Card [redacted:card]' })
    expect(leave.dwellMs).toBe(5)
  })

  it('never stores a string longer than the stored limit', async () => {
    const dense = 'a@b.cc '.repeat(146).slice(0, 1024)
    const event = only(await prepareOne({ type: 'custom', name: 'search', properties: { query: dense } }))
    const stored = event.properties?.query as string
    expect(stored.includes('@')).toBe(false)
    expect(stored.length).toBeGreaterThan(1024)
    expect(stored.length).toBeLessThanOrEqual(4096)
  })
})

describe('prepareEvents: personal data in properties', () => {
  it('drops event properties with a personal key and reports one warning', async () => {
    const result = await prepareOne({
      type: 'custom',
      name: 'signup',
      properties: {
        email: 'jane.doe@example.org',
        Phone_Number: '0312345678',
        plan: 'pro',
        note: 'call 4111 1111 1111 1111',
      },
    })
    expect(only(result).properties).toEqual({ plan: 'pro', note: 'call [redacted:card]' })
    expect(Object.getPrototypeOf(only(result).properties)).toBeNull()
    expect(result.warnings).toEqual([{ id: eventId(1), reason: 'pii_property' }])
  })

  it('omits the properties of an event when nothing is left', async () => {
    const result = await prepareOne({
      type: 'custom',
      name: 'signup',
      properties: { email: 'jane@example.org', gone: null },
    })
    expect('properties' in only(result)).toBe(false)
    expect(result.warnings).toEqual([{ id: eventId(1), reason: 'pii_property' }])
    expect('properties' in only(await prepareOne({ type: 'custom', name: 'signup' }))).toBe(false)
  })

  it('pseudonymizes profile properties with a personal key and redacts the others', async () => {
    const keys = await testKeys()
    const result = await prepareOne({
      type: 'profile_set',
      profile: {
        email: 'jane.doe@example.org',
        plan: 'pro',
        age: 34,
        vip: true,
        bio: 'write to jane.doe@example.org',
        dob: 19900101,
        gone: null,
      },
    })
    const profile = only(result).profile
    expect(profile).toEqual({
      email: await hashedValue(keys.derived, 'email', 'jane.doe@example.org'),
      plan: 'pro',
      age: 34,
      vip: true,
      bio: 'write to [redacted:email]',
      dob: await hashedValue(keys.derived, 'dob', 19900101),
    })
    expect(Object.getPrototypeOf(profile)).toBeNull()
    expect((profile?.email as { hashed: string }).hashed).toMatch(/^k1\.[A-Za-z0-9_-]{43}$/)
    expect(result.warnings).toEqual([])
    expect(JSON.stringify(result)).not.toContain('jane')
  })

  it('applies the operator additions and exemptions', async () => {
    const keys = await testKeys()
    const pii = { piiKeys: ['member_no'], plainKeys: ['first_name'] }
    const profile = only(
      await prepareOne(
        { type: 'profile_set', profile: { memberNo: 'M-1', first_name: 'Jane', firstName: 'Jane' } },
        { privacy: { pii, pathPatterns: [] } },
      ),
    ).profile
    expect(profile).toEqual({
      memberNo: await hashedValue(keys.derived, 'memberNo', 'M-1'),
      first_name: 'Jane',
      firstName: await hashedValue(keys.derived, 'firstName', 'Jane'),
    })
    const custom = await prepareOne(
      { type: 'custom', name: 'signup', properties: { member_no: 'M-1', first_name: 'Jane' } },
      { privacy: { pii, pathPatterns: [] } },
    )
    expect(only(custom).properties).toEqual({ first_name: 'Jane' })
  })
})

describe('prepareEvents: identity proofs', () => {
  const link = {
    type: 'user_link',
    userId: ' user-123 ',
    profile: { plan: 'pro', email: 'jane@example.org' },
  }

  it('accepts a valid proof and prepares the link without the user id or the proof', async () => {
    const keys = await testKeys()
    const unbound = await proof()
    const result = await prepareOne({ ...link, proof: unbound })
    const event = only(result)
    expect(event.link).toEqual({ userKey: await userKey(keys.derived, 'user-123') })
    expect(event.subject).toEqual({ visitorId: VISITOR_ID })
    expect(event.profile).toEqual({
      plan: 'pro',
      email: await hashedValue(keys.derived, 'email', 'jane@example.org'),
    })
    const text = JSON.stringify(result)
    expect(text).not.toContain('user-123')
    expect(text).not.toContain(unbound)
    expect('userId' in event || 'proof' in event).toBe(false)
  })

  it('reproduces the test vector of the specification', async () => {
    const now = 1_800_000_000_000 - HOUR
    for (const value of [
      'v1.1800000000.LinTWKhg-W81Mw4ka5FYGUzTS0mnd9IXqdVND0BO8Ro',
      'v1.1800000000.wo8eN52QWHUKOGtHk3wEC7HCPrtK3epXVa2LfzCfQho',
    ]) {
      const result = await prepareEvents(
        await clientInput(
          [{ id: eventId(1), timestamp: iso(now), sessionId: SESSION_ID, ...link, proof: value }],
          {
            now,
            origin: { clientTime: iso(now) },
          },
        ),
      )
      expect(result.prepared).toHaveLength(1)
    }
  })

  it('accepts a proof bound to this visitor and one made with the previous secret', async () => {
    expect(
      (await prepareOne({ ...link, proof: await proof({ binding: VISITOR_ID }) })).prepared,
    ).toHaveLength(1)
    expect(
      (await prepareOne({ ...link, proof: await proof({ secret: PREVIOUS_IDENTITY_SECRET }) })).prepared,
    ).toHaveLength(1)
  })

  it.each([
    ['no proof', async () => undefined],
    ['an empty proof', async () => ''],
    ['a proof for another user', () => proof({ userId: 'user-124' })],
    ['a proof for another environment', () => proof({ environment: 'staging' })],
    ['a proof bound to another visitor', () => proof({ binding: OTHER_VISITOR_ID })],
    ['a proof made with an unknown secret', () => proof({ secret: FOREIGN_SECRET })],
    ['an expired proof', () => proof({ expiry: Math.floor(NOW / 1000) })],
    ['a proof that expires too far ahead', () => proof({ expiry: Math.floor(NOW / 1000) + 86_701 })],
    ['a proof of another format', async () => `v2.${(await proof()).slice(3)}`],
    ['a truncated proof', async () => (await proof()).slice(0, -2)],
    ['a number', async () => 12345],
  ])('rejects %s with invalid_proof and prepares nothing', async (_name, make) => {
    const result = await prepareOne({ ...link, proof: await make() })
    expect(result.prepared).toEqual([])
    expect(result.rejected).toHaveLength(1)
    expect(result.rejected[0]?.id).toBe(eventId(1))
    expect(['invalid_proof', 'invalid_event']).toContain(result.rejected[0]?.reason)
  })

  it('names invalid_proof for a missing and for a wrong proof', async () => {
    expect((await prepareOne(link)).rejected).toEqual([{ id: eventId(1), reason: 'invalid_proof' }])
    expect((await prepareOne({ ...link, proof: await proof({ userId: 'user-124' }) })).rejected).toEqual([
      { id: eventId(1), reason: 'invalid_proof' },
    ])
  })

  it('rejects every link when verification is required and no secret is configured', async () => {
    const result = await prepareOne(
      { ...link, proof: await proof() },
      { identity: { verification: 'required', environment: ENVIRONMENT, secrets: [] } },
    )
    expect(result.rejected).toEqual([{ id: eventId(1), reason: 'invalid_proof' }])
  })

  it('accepts a link without a proof only when verification is switched off', async () => {
    const identity = { verification: 'unverified' as const, environment: ENVIRONMENT, secrets: [] }
    expect(only(await prepareOne(link, { identity })).link).toBeDefined()
    expect(only(await prepareOne({ ...link, proof: 'v1.1.x' }, { identity })).link).toBeDefined()
  })

  it('keeps the other events of a batch when a link is rejected', async () => {
    const result = await prepareEvents(
      await clientInput([
        clientEvent(1, { type: 'session_start' }),
        clientEvent(2, link),
        clientEvent(3, { type: 'profile_set', profile: { plan: 'pro' } }),
      ]),
    )
    expect(result.prepared.map((event) => event.id)).toEqual([eventId(1), eventId(3)])
    expect(result.prepared.some((event) => event.link !== undefined)).toBe(false)
  })

  it('never prepares a link without a valid proof while verification is required', async () => {
    const random = seededRandom(20261204)
    const valid = await proof()
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.'
    const mutate = (text: string): string => {
      const at = random.int(0, text.length - 1)
      const replacement = random.pick(alphabet.split('').filter((unit) => unit !== text[at]))
      return text.slice(0, at) + replacement + text.slice(at + 1)
    }
    const candidates: unknown[] = [
      undefined,
      null,
      '',
      valid.toUpperCase(),
      ` ${valid}`,
      `${valid} `,
      [valid],
      { proof: valid },
    ]
    for (let round = 0; round < 150; round += 1) candidates.push(mutate(valid))
    for (let round = 0; round < 40; round += 1) {
      candidates.push(`v1.${random.int(0, 4_000_000_000)}.${random.hex(43)}`)
    }
    const events = candidates.map((candidate, index) => clientEvent(index, { ...link, proof: candidate }))
    for (let start = 0; start < events.length; start += 50) {
      const result = await prepareEvents(await clientInput(events.slice(start, start + 50)))
      expect(result.prepared).toEqual([])
      for (const issue of result.rejected) expect(['invalid_proof', 'invalid_event']).toContain(issue.reason)
    }
    const otherUser = await prepareOne({ ...link, userId: 'user-999', proof: valid })
    expect(otherUser.prepared).toEqual([])
    const otherVisitor = await prepareOne(
      { ...link, proof: await proof({ binding: VISITOR_ID }) },
      { origin: { visitorId: OTHER_VISITOR_ID } },
    )
    expect(otherVisitor.prepared).toEqual([])
  })
})

describe('prepareEvents: decision tokens', () => {
  it('turns a verified token into the decision of the event and drops the token', async () => {
    const signed = await token({ issuedAt: NOW - 5000 })
    const result = await prepareOne({ type: 'campaign_impression', token: signed })
    const event = only(result)
    expect(event.decision).toEqual({
      campaignId: campaignId(1),
      arm: variantId(1),
      revision: 1,
      issuedAt: NOW - 5000,
      preview: false,
    })
    expect(JSON.stringify(result)).not.toContain(signed)
    expect('token' in event).toBe(false)
  })

  it('carries the label, the reason and the render error', async () => {
    const signed = await token()
    const click = only(await prepareOne({ type: 'campaign_click', token: signed, label: 'cta' }))
    expect(click.decision?.label).toBe('cta')
    const dismiss = only(await prepareOne({ type: 'campaign_dismiss', token: signed, reason: 'navigation' }))
    expect(dismiss.decision?.reason).toBe('navigation')
    const exposure = only(
      await prepareOne({ type: 'campaign_exposure', token: signed, renderError: 'occupied' }),
    )
    expect(exposure.decision?.renderError).toBe('occupied')
    const plain = only(await prepareOne({ type: 'campaign_exposure', token: signed }))
    expect(plain.decision).toEqual({
      campaignId: campaignId(1),
      arm: variantId(1),
      revision: 1,
      issuedAt: NOW - MINUTE,
      preview: false,
    })
  })

  it('names the holdout arm and the preview flag', async () => {
    const holdout = only(
      await prepareOne({ type: 'campaign_exposure', token: await token({ variantId: null }) }),
    )
    expect(holdout.decision?.arm).toBe('holdout')
    const preview = only(
      await prepareOne({ type: 'campaign_impression', token: await token({ preview: true }) }),
    )
    expect(preview.decision?.preview).toBe(true)
  })

  it('accepts a token signed with the previous token key', async () => {
    const keys = await testKeys()
    const signed = await token({ key: keys.previousTokenKey })
    expect((await prepareOne({ type: 'campaign_click', token: signed })).prepared).toHaveLength(1)
  })

  it.each([
    ['a token signed with an unknown key', async () => token({ key: (await testKeys()).foreignTokenKey })],
    ['a token of another visitor', () => token({ visitorId: OTHER_VISITOR_ID })],
    ['an expired token', () => token({ issuedAt: NOW - 7 * DAY })],
    ['a token without a signature', async () => (await token()).split('.')[0]],
    ['a token with a changed payload', async () => `A${(await token()).slice(1)}`],
    ['a token for something that is not a campaign', () => token({ campaignId: 'ayumi_pairing' })],
    ['a token for something that is not a variant', () => token({ variantId: 'system' })],
    ['a token with revision 0', () => token({ revision: 0 })],
    ['plain text', async () => 'not-a-token'],
  ])('rejects %s with invalid_token', async (_name, make) => {
    for (const type of ['campaign_impression', 'campaign_exposure', 'campaign_click']) {
      const result = await prepareOne({ type, token: await make() })
      expect(result.prepared).toEqual([])
      expect(result.rejected).toEqual([{ id: eventId(1), reason: 'invalid_token' }])
    }
  })

  it('accepts a token until the moment it expires', async () => {
    const issuedAt = NOW - 7 * DAY + 1000
    expect(
      (await prepareOne({ type: 'campaign_click', token: await token({ issuedAt }) })).prepared,
    ).toHaveLength(1)
  })

  it('rejects every campaign event when no token key is configured', async () => {
    const result = await prepareOne({ type: 'campaign_click', token: await token() }, { tokenKeys: [] })
    expect(result.rejected).toEqual([{ id: eventId(1), reason: 'invalid_token' }])
  })
})

describe('prepareEvents: server ingestion', () => {
  const base = { id: 'order-000000000001', timestamp: iso(NOW - HOUR) }

  it('prepares an event for a visitor', async () => {
    const result = await prepareEvents(
      await serverInput([
        {
          ...base,
          type: 'custom',
          subject: { visitorId: VISITOR_ID },
          name: 'order_completed',
          properties: { total: 3, email: 'a@example.org' },
        },
      ]),
    )
    expect(result.prepared).toEqual([
      {
        id: base.id,
        type: 'custom',
        name: 'order_completed',
        timestamp: base.timestamp,
        occurredAt: base.timestamp,
        receivedAt: iso(NOW),
        visitorId: VISITOR_ID,
        platform: 'server',
        source: 'server',
        properties: { total: 3 },
        ringKey: ringKeyOf(base.id),
        subject: { visitorId: VISITOR_ID },
      },
    ])
    expect(result.warnings).toEqual([{ id: base.id, reason: 'pii_property' }])
  })

  it('addresses a user by the pseudonym of the user id', async () => {
    const keys = await testKeys()
    const result = await prepareEvents(
      await serverInput([
        {
          ...base,
          type: 'profile_set',
          subject: { userId: ' user-123 ' },
          profile: { tier: 'gold', phone: '0312345678' },
        },
      ]),
    )
    const event = only(result)
    expect(event.subject).toEqual({ userKey: await userKey(keys.derived, 'user-123') })
    expect('visitorId' in event || 'sessionId' in event || 'device' in event).toBe(false)
    expect(event.profile).toEqual({
      tier: 'gold',
      phone: await hashedValue(keys.derived, 'phone', '0312345678'),
    })
    expect(JSON.stringify(result)).not.toContain('user-123')
  })

  it('accepts a link without a proof', async () => {
    const keys = await testKeys()
    const event = only(
      await prepareEvents(
        await serverInput([
          { ...base, type: 'user_link', subject: { visitorId: VISITOR_ID }, userId: 'user-123' },
        ]),
      ),
    )
    expect(event.link).toEqual({ userKey: await userKey(keys.derived, 'user-123') })
    expect(event.subject).toEqual({ visitorId: VISITOR_ID })
    expect('profile' in event).toBe(false)
  })

  it('rejects what server ingestion does not accept, event by event', async () => {
    const result = await prepareEvents(
      await serverInput([
        { ...base, type: 'custom', subject: { visitorId: VISITOR_ID }, name: 'order_completed', extra: 1 },
        { ...base, type: 'session_start', subject: { visitorId: VISITOR_ID } },
        { ...base, type: 'user_link', subject: { userId: 'user-123' }, userId: 'user-123' },
        {
          ...base,
          type: 'custom',
          subject: { visitorId: VISITOR_ID, userId: 'user-123' },
          name: 'order_completed',
        },
        { ...base, type: 'custom', subject: { visitorId: VISITOR_ID }, name: 'ayumi.order' },
        {
          ...base,
          type: 'custom',
          subject: { visitorId: VISITOR_ID },
          name: 'order_completed',
          properties: { list: [1] },
        },
        {
          ...base,
          id: 'order-000000000002',
          type: 'custom',
          subject: { visitorId: VISITOR_ID },
          name: 'order_completed',
        },
      ]),
    )
    expect(result.rejected.map((issue) => issue.reason)).toEqual([
      'invalid_event',
      'invalid_event',
      'invalid_event',
      'invalid_event',
      'reserved_name',
      'invalid_property',
    ])
    expect(result.prepared.map((event) => event.id)).toEqual(['order-000000000002'])
  })
})

describe('prepareEvents: hostile input', () => {
  it('answers every generated item with a rejection or a storable event and never throws', async () => {
    const random = seededRandom(7)
    const values: unknown[] = [
      null,
      0,
      -1,
      1e308,
      'x',
      '',
      [],
      {},
      true,
      { a: { b: { c: [] } } },
      'x'.repeat(3000),
    ]
    const fields = [
      'id',
      'timestamp',
      'sessionId',
      'type',
      'page',
      'screen',
      'name',
      'properties',
      'profile',
      'token',
      'userId',
      'proof',
      'dwellMs',
      'reason',
      'label',
      'constructor',
      'prototype',
    ]
    const types = [
      'session_start',
      'page_view',
      'page_leave',
      'screen_view',
      'custom',
      'user_link',
      'profile_set',
      'campaign_click',
      'campaign_dismiss',
      'nope',
    ]
    const events: unknown[] = []
    for (let index = 0; index < 400; index += 1) {
      const event: Record<string, unknown> = clientEvent(index, { type: random.pick(types) })
      if (random.chance(0.6)) event.page = { url: 'https://shop.example.com/a', title: random.pick(values) }
      if (random.chance(0.4)) event.name = 'viewed'
      for (let change = random.int(0, 3); change > 0; change -= 1)
        event[random.pick(fields)] = random.pick(values)
      events.push(event)
    }
    let prepared = 0
    for (let start = 0; start < events.length; start += 50) {
      const batch = events.slice(start, start + 50)
      const result = await prepareEvents(await clientInput(batch))
      expect(result.prepared.length + result.rejected.length).toBe(batch.length)
      prepared += result.prepared.length
      for (const event of result.prepared) expect(event.link).toBeUndefined()
    }
    expect(prepared).toBeGreaterThan(20)
  })
})
