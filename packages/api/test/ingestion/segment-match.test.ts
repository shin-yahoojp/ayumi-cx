import { formatTimestamp } from '@ayumi-cx/core'
import type { RuleGroup, Segment, SegmentMatchResponse } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { operatorId, segmentId } from '../storage/fixtures.js'
import { createTestApplication } from '../support/index.js'
import type { CredentialRequests, TestApplication } from '../support/index.js'
import { createVisitor, readJson, uniqueId } from '../support/ingestion.js'
import type { ErrorReply, Reply } from '../support/ingestion.js'

const PATH = '/v1/server/segments/match'
const DAY_MS = 86_400_000

const BUYERS: RuleGroup = {
  kind: 'group',
  op: 'and',
  children: [{ kind: 'event_count', event: { type: 'custom', name: 'purchase' }, operator: 'gte', value: 1 }],
}
const IDENTIFIED: RuleGroup = {
  kind: 'group',
  op: 'and',
  children: [{ kind: 'identity', value: 'identified' }],
}
const AWAY: RuleGroup = {
  kind: 'group',
  op: 'and',
  children: [{ kind: 'last_seen', operator: 'not_within_days', value: 3 }],
}

interface Backend {
  readonly test: TestApplication
  readonly matcher: CredentialRequests
  segment(index: number, name: string, rule: RuleGroup): Promise<string>
  purchase(subject: Record<string, string>): Promise<void>
  match(segments: readonly string[], subjects: readonly unknown[]): Promise<Reply<SegmentMatchResponse>>
}

function backendOf(test: TestApplication): Backend {
  const writer = test.apiKey(test.addApiKey({ scopes: ['events:write'] }))
  const matcher = test.apiKey(test.addApiKey({ scopes: ['segment:match'] }))
  return {
    test,
    matcher,
    async segment(index, name, rule): Promise<string> {
      const now = formatTimestamp(test.clock.now())
      const segment: Segment = {
        id: segmentId(index),
        name,
        rule,
        createdAt: now,
        updatedAt: now,
        createdBy: operatorId(1),
        updatedBy: operatorId(1),
        version: 0,
      }
      return (await test.deps.repositories.segments.create(segment)).id
    },
    async purchase(subject): Promise<void> {
      const event = {
        id: uniqueId('dddddddd'),
        timestamp: formatTimestamp(test.clock.now()),
        type: 'custom',
        subject,
        name: 'purchase',
      }
      const response = await writer.post('/v1/server/events', { events: [event] })
      expect(response.status).toBe(200)
    },
    async match(segments, subjects): Promise<Reply<SegmentMatchResponse>> {
      const response = await matcher.post(PATH, { segments, subjects })
      return { status: response.status, body: await readJson<SegmentMatchResponse>(response), response }
    },
  }
}

async function errorOf(response: Response): Promise<ErrorReply['error'] & { details?: unknown }> {
  return (await readJson<ErrorReply & { error: { details?: unknown } }>(response)).error
}

describe('POST /v1/server/segments/match: access', () => {
  it('needs an API key with the scope segment:match and writes nothing when refused', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const buyers = await backend.segment(1, 'Buyers', BUYERS)
    const body = { segments: [buyers], subjects: [{ userId: 'user-1' }] }
    const writes = test.store.writes()

    const anonymous = await test.request(PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    expect([anonymous.status, (await errorOf(anonymous)).code]).toEqual([401, 'invalid_api_key'])

    const others = test.apiKey(
      test.addApiKey({ scopes: ['events:write', 'analytics:read', 'campaign:read', 'segment:read'] }),
    )
    const forbidden = await others.post(PATH, body)
    expect([forbidden.status, (await errorOf(forbidden)).code]).toEqual([403, 'forbidden'])

    const session = test.operator(await test.signIn({ role: 'owner' }))
    expect((await session.post(PATH, body)).status).toBe(401)
    expect((await test.client('web').post(PATH, body)).status).toBe(401)
    expect(test.store.writes()).toBe(writes)

    const accepted = await backend.matcher.post(PATH, body)
    expect(accepted.status).toBe(200)
    expect(accepted.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  it('accepts JSON only', async () => {
    const test = await createTestApplication()
    const key = test.addApiKey({ scopes: ['segment:match'] })
    const text = await test.request(PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', Authorization: `Bearer ${key.secret}` },
      body: JSON.stringify({ segments: [segmentId(1)], subjects: [{ userId: 'user-1' }] }),
    })
    expect(text.status).toBe(415)
  })
})

describe('POST /v1/server/segments/match: answers', () => {
  it('answers one entry per subject, in the order of the request and without identifiers', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const buyers = await backend.segment(1, 'Buyers', BUYERS)
    const identified = await backend.segment(2, 'Identified', IDENTIFIED)
    await backend.purchase({ userId: 'buyer-1' })
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.pageView()])

    const reply = await backend.match(
      [identified, buyers],
      [
        { userId: 'buyer-1' },
        { userId: 'nobody' },
        { visitorId: visitor.visitorId },
        { userId: 'buyer-1' },
        { visitorId: uniqueId('eeeeeeee') },
      ],
    )
    expect(reply.status).toBe(200)
    expect(reply.body).toEqual({
      results: [
        { known: true, matched: [identified, buyers] },
        { known: false, matched: [] },
        { known: true, matched: [] },
        { known: true, matched: [identified, buyers] },
        { known: false, matched: [] },
      ],
    })
    const text = JSON.stringify(reply.body)
    for (const identifier of ['buyer-1', 'nobody', visitor.visitorId]) expect(text).not.toContain(identifier)
  })

  it('answers a linked visitor with the profile of its user', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const buyers = await backend.segment(1, 'Buyers', BUYERS)
    const identified = await backend.segment(2, 'Identified', IDENTIFIED)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), await visitor.userLink('member-7')])
    await backend.purchase({ userId: 'member-7' })

    const reply = await backend.match([buyers, identified], [{ visitorId: visitor.visitorId }])
    expect(reply.body.results).toEqual([{ known: true, matched: [buyers, identified] }])
  })

  it('evaluates the current rule of a segment, not an earlier one', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const id = await backend.segment(1, 'Audience', BUYERS)
    await backend.purchase({ userId: 'buyer-1' })
    expect((await backend.match([id], [{ userId: 'buyer-1' }])).body.results[0]?.matched).toEqual([id])

    const { segments } = test.deps.repositories
    const stored = await segments.get(id)
    if (stored === null) throw new Error('the segment was not stored')
    const anonymous: RuleGroup = {
      kind: 'group',
      op: 'and',
      children: [{ kind: 'identity', value: 'anonymous' }],
    }
    await segments.update({ ...stored, rule: anonymous }, stored.version)
    expect((await backend.match([id], [{ userId: 'buyer-1' }])).body.results[0]?.matched).toEqual([])
  })

  it('counts a person as away by the last activity, so someone who is back today is not away', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const away = await backend.segment(1, 'Away', AWAY)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.pageView()])
    const subject = [{ visitorId: visitor.visitorId }]
    expect((await backend.match([away], subject)).body.results[0]?.matched).toEqual([])

    test.clock.advance(3 * DAY_MS)
    expect((await backend.match([away], subject)).body.results[0]?.matched).toEqual([away])

    visitor.sessionId = uniqueId('cccccccc')
    await visitor.send([visitor.sessionStart(), visitor.pageView()])
    expect((await backend.match([away], subject)).body.results[0]?.matched).toEqual([])
  })

  it('creates and changes nothing', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const buyers = await backend.segment(1, 'Buyers', BUYERS)
    await backend.purchase({ userId: 'buyer-1' })
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    const subjects = [{ userId: 'buyer-1' }, { userId: 'nobody' }, { visitorId: visitor.visitorId }]
    await backend.match([buyers], subjects)
    const writes = test.store.writes()
    const before = await visitor.profile()

    expect((await backend.match([buyers], subjects)).status).toBe(200)
    expect(test.store.writes()).toBe(writes)
    expect(await visitor.profile()).toEqual(before)
  })
})

describe('POST /v1/server/segments/match: validation and limits', () => {
  it('refuses an id that is not a segment, naming its position, and evaluates nothing', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const buyers = await backend.segment(1, 'Buyers', BUYERS)
    const response = await backend.matcher.post(PATH, {
      segments: [buyers, segmentId(8), segmentId(9)],
      subjects: [{ userId: 'user-1' }],
    })
    const error = await errorOf(response)
    expect([response.status, error.code]).toEqual([400, 'validation_failed'])
    expect(error.details).toEqual([
      { path: 'segments.1', message: 'is not a segment' },
      { path: 'segments.2', message: 'is not a segment' },
    ])
  })

  it('holds 1-10 distinct segments, 1-100 subjects and no unknown field', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const subject = { userId: 'user-1' }
    const ids = Array.from({ length: 11 }, (_, index) => segmentId(index + 1))
    const refused: unknown[] = [
      { segments: ids, subjects: [subject] },
      { segments: [], subjects: [subject] },
      { segments: [ids[0], ids[0]], subjects: [subject] },
      { segments: ['buyers'], subjects: [subject] },
      { segments: [ids[0]], subjects: [] },
      { segments: [ids[0]], subjects: Array.from({ length: 101 }, () => subject) },
      { segments: [ids[0]], subjects: [{ userId: 'user-1', visitorId: uniqueId('eeeeeeee') }] },
      { segments: [ids[0]], subjects: [{ userKey: 'k1.unknown' }] },
      { segments: [ids[0]], subjects: [subject], now: 0 },
    ]
    for (const body of refused) {
      const response = await backend.matcher.post(PATH, body)
      expect([response.status, (await errorOf(response)).code]).toEqual([400, 'validation_failed'])
    }
  })

  it('limits one key to a burst of 2,000 subjects and refills 200 per second', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const other = backendOf(test)
    const buyers = await backend.segment(1, 'Buyers', BUYERS)
    const hundred = Array.from({ length: 100 }, (_, index) => ({ userId: `user-${String(index)}` }))
    const spread = (index: number) => ({ bindings: { socketAddress: `198.51.100.${String(index % 200)}` } })
    const body = { segments: [buyers], subjects: hundred }
    for (let index = 0; index < 20; index += 1) {
      expect((await backend.matcher.post(PATH, body, spread(index))).status).toBe(200)
    }
    const limited = await backend.matcher.post(PATH, body, spread(20))
    expect([limited.status, (await errorOf(limited)).code]).toEqual([429, 'rate_limited'])
    expect(limited.headers.get('Retry-After')).toBe('1')
    expect((await other.matcher.post(PATH, body)).status).toBe(200)

    test.clock.advance(500)
    expect((await backend.matcher.post(PATH, body, spread(21))).status).toBe(200)
    expect((await backend.matcher.post(PATH, body, spread(22))).status).toBe(429)
  })

  it('reads one document per requested segment and per user subject', async () => {
    const test = await createTestApplication()
    const backend = backendOf(test)
    const buyers = await backend.segment(1, 'Buyers', BUYERS)
    const identified = await backend.segment(2, 'Identified', IDENTIFIED)
    await backend.purchase({ userId: 'buyer-1' })
    const subjects = [{ userId: 'buyer-1' }, { userId: 'nobody' }, { userId: 'buyer-1' }]
    await backend.match([buyers, identified], subjects)
    const reads = test.store.reads()

    await backend.match([buyers, identified], subjects)
    expect(test.store.reads() - reads).toBe(4)
  })
})
