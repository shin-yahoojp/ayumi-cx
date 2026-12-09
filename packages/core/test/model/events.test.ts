import { describe, expect, it } from 'vitest'
import {
  EVENT_REJECTION_REASONS,
  EVENT_TYPES,
  EVENT_WARNING_REASONS,
  clientEventSchema,
  clientVersionSchema,
  decideRequestSchema,
  deviceSchema,
  envelopeSchema,
  eventIssueSchema,
  eventRejectionReason,
  eventTypeSchema,
  exceedsSubjectLimit,
  ingestResultSchema,
  locationSchema,
  pageContextSchema,
  previewCodeSchema,
  screenContextSchema,
  segmentMatchRequestSchema,
  segmentMatchResponseSchema,
  serverEventSchema,
  serverEventsRequestSchema,
  storedDeviceSchema,
  strictLocationSchema,
  strictPageContextSchema,
  subjectSchema,
} from '../../src/model/events.js'
import type { ClientEvent, ServerEvent } from '../../src/model/events.js'
import {
  CLIENT_SESSION_ID,
  EVENT_ID,
  SEGMENT_ID,
  TIME,
  ULID,
  VISITOR_ID,
  accepts,
  fromJson,
  rejects,
  rejectsUnknownKey,
  without,
} from './helpers.js'

const base = { id: EVENT_ID, timestamp: TIME, sessionId: CLIENT_SESSION_ID }
const page = { url: 'https://example.com/pricing', title: 'Plans', referrer: 'https://example.org/' }
const token = 'eyJ0IjoiZCJ9.c2lnbmF0dXJl'

const completeEvents: Record<(typeof EVENT_TYPES)[number], Record<string, unknown>> = {
  session_start: { ...base, type: 'session_start' },
  page_view: { ...base, type: 'page_view', page },
  page_leave: { ...base, type: 'page_leave', page, dwellMs: 1200, maxScrollPercent: 80 },
  screen_view: { ...base, type: 'screen_view', screen: { name: 'Home' } },
  screen_leave: { ...base, type: 'screen_leave', screen: { name: 'Home' }, dwellMs: 900 },
  app_foreground: { ...base, type: 'app_foreground' },
  app_background: { ...base, type: 'app_background' },
  user_link: {
    ...base,
    type: 'user_link',
    userId: 'user-123',
    proof: 'v1.1800000000.abc',
    profile: { plan: 'pro' },
  },
  profile_set: { ...base, type: 'profile_set', profile: { plan: 'pro', visits: 3 } },
  custom: { ...base, type: 'custom', name: 'purchase', properties: { items: 2, coupon: true } },
  campaign_exposure: { ...base, type: 'campaign_exposure', token, renderError: 'occupied' },
  campaign_impression: { ...base, type: 'campaign_impression', token },
  campaign_click: { ...base, type: 'campaign_click', token, label: 'primary' },
  campaign_dismiss: { ...base, type: 'campaign_dismiss', token, reason: 'user' },
  push_open: { ...base, type: 'push_open', token },
}

const minimalEvents: Record<string, Record<string, unknown>> = {
  page_view: { ...base, type: 'page_view', page: { url: 'https://example.com/' } },
  page_leave: { ...base, type: 'page_leave', page: { url: 'https://example.com/' }, dwellMs: 0 },
  user_link: { ...base, type: 'user_link', userId: 'u' },
  custom: { ...base, type: 'custom', name: 'a' },
  campaign_exposure: { ...base, type: 'campaign_exposure', token },
  campaign_click: { ...base, type: 'campaign_click', token },
}

describe('eventTypeSchema', () => {
  it('is the closed set of the specification', () => {
    expect(EVENT_TYPES).toHaveLength(15)
    for (const type of EVENT_TYPES) accepts(eventTypeSchema, type)
    rejects(eventTypeSchema, 'purchase')
    rejects(eventTypeSchema, 'server')
  })
})

describe('clientEventSchema', () => {
  it.each(EVENT_TYPES)('accepts a complete %s event', (type) => {
    expect(accepts(clientEventSchema, completeEvents[type])).toMatchObject(completeEvents[type])
  })

  it.each(Object.keys(minimalEvents))('accepts a minimal %s event', (type) => {
    accepts(clientEventSchema, minimalEvents[type])
  })

  it.each(EVENT_TYPES)('strips unknown fields of a %s event instead of rejecting them', (type) => {
    const parsed = accepts(clientEventSchema, { ...completeEvents[type], futureField: { nested: true } })
    expect(parsed).not.toHaveProperty('futureField')
  })

  it.each(EVENT_TYPES)('requires id, timestamp and sessionId on %s', (type) => {
    for (const key of ['id', 'timestamp', 'sessionId'])
      rejects(clientEventSchema, without(completeEvents[type], key))
  })

  it('rejects an unknown or missing type', () => {
    rejects(clientEventSchema, { ...base, type: 'purchase' })
    rejects(clientEventSchema, base)
    rejects(clientEventSchema, null)
    rejects(clientEventSchema, 'session_start')
    rejects(clientEventSchema, [completeEvents.session_start])
  })

  it('rejects malformed identifiers and timestamps', () => {
    rejects(clientEventSchema, { ...completeEvents.session_start, id: 'short' })
    rejects(clientEventSchema, { ...completeEvents.session_start, sessionId: 'UPPER-CASE-SESSION-ID' })
    rejects(clientEventSchema, { ...completeEvents.session_start, timestamp: '2026-12-01T09:30:00Z' })
    rejects(clientEventSchema, { ...completeEvents.session_start, timestamp: '2286-11-20T17:46:40.000Z' })
  })

  it('requires the fields of each variant', () => {
    rejects(clientEventSchema, without(completeEvents.page_view, 'page'))
    rejects(clientEventSchema, without(completeEvents.page_leave, 'dwellMs'))
    rejects(clientEventSchema, without(completeEvents.screen_view, 'screen'))
    rejects(clientEventSchema, without(completeEvents.screen_leave, 'dwellMs'))
    rejects(clientEventSchema, without(completeEvents.user_link, 'userId'))
    rejects(clientEventSchema, without(completeEvents.profile_set, 'profile'))
    rejects(clientEventSchema, without(completeEvents.custom, 'name'))
    rejects(clientEventSchema, without(completeEvents.campaign_exposure, 'token'))
    rejects(clientEventSchema, without(completeEvents.campaign_impression, 'token'))
    rejects(clientEventSchema, without(completeEvents.campaign_click, 'token'))
    rejects(clientEventSchema, without(completeEvents.campaign_dismiss, 'reason'))
  })

  it('bounds dwell time and scroll depth', () => {
    accepts(clientEventSchema, { ...completeEvents.page_leave, dwellMs: 86_400_000, maxScrollPercent: 100 })
    accepts(clientEventSchema, { ...completeEvents.page_leave, dwellMs: 0, maxScrollPercent: 0 })
    rejects(clientEventSchema, { ...completeEvents.page_leave, dwellMs: 86_400_001 })
    rejects(clientEventSchema, { ...completeEvents.page_leave, dwellMs: -1 })
    rejects(clientEventSchema, { ...completeEvents.page_leave, dwellMs: 1.5 })
    rejects(clientEventSchema, { ...completeEvents.page_leave, maxScrollPercent: 101 })
    rejects(clientEventSchema, { ...completeEvents.page_leave, maxScrollPercent: -1 })
    rejects(clientEventSchema, { ...completeEvents.page_leave, maxScrollPercent: 50.5 })
    rejects(clientEventSchema, { ...completeEvents.screen_leave, dwellMs: 86_400_001 })
  })

  it('drops an invalid title or referrer but rejects an invalid URL', () => {
    const parsed = accepts(clientEventSchema, {
      ...completeEvents.page_view,
      page: { url: 'https://example.com/', title: 't'.repeat(257), referrer: 'not a url' },
    }) as Extract<ClientEvent, { type: 'page_view' }>
    expect(parsed.page.url).toBe('https://example.com/')
    expect(parsed.page.title).toBeUndefined()
    expect(parsed.page.referrer).toBeUndefined()
    rejects(clientEventSchema, { ...completeEvents.page_view, page: { url: 'ftp://example.com/' } })
    rejects(clientEventSchema, { ...completeEvents.page_view, page: { title: 'Plans' } })
  })

  it('bounds screen names, labels, tokens and proofs', () => {
    rejects(clientEventSchema, { ...completeEvents.screen_view, screen: { name: '' } })
    rejects(clientEventSchema, { ...completeEvents.screen_view, screen: { name: 's'.repeat(129) } })
    accepts(clientEventSchema, { ...completeEvents.campaign_click, label: 'l'.repeat(64) })
    rejects(clientEventSchema, { ...completeEvents.campaign_click, label: 'l'.repeat(65) })
    accepts(clientEventSchema, { ...completeEvents.campaign_impression, token: 't'.repeat(1024) })
    rejects(clientEventSchema, { ...completeEvents.campaign_impression, token: 't'.repeat(1025) })
    rejects(clientEventSchema, { ...completeEvents.campaign_impression, token: '' })
    accepts(clientEventSchema, { ...completeEvents.user_link, proof: 'p'.repeat(512) })
    rejects(clientEventSchema, { ...completeEvents.user_link, proof: 'p'.repeat(513) })
  })

  it('accepts only the documented render errors and dismissal reasons', () => {
    for (const renderError of ['unsupported', 'load_failed', 'timeout', 'occupied']) {
      accepts(clientEventSchema, { ...completeEvents.campaign_exposure, renderError })
    }
    rejects(clientEventSchema, { ...completeEvents.campaign_exposure, renderError: 'crashed' })
    accepts(clientEventSchema, { ...completeEvents.campaign_dismiss, reason: 'navigation' })
    rejects(clientEventSchema, { ...completeEvents.campaign_dismiss, reason: 'timeout' })
  })

  it('trims the user id of a user_link', () => {
    const parsed = accepts(clientEventSchema, { ...completeEvents.user_link, userId: ' user-123 ' })
    expect(parsed).toMatchObject({ userId: 'user-123' })
  })

  it('parses property maps without a prototype and rejects prototype keys', () => {
    const custom = accepts(clientEventSchema, completeEvents.custom) as Extract<
      ClientEvent,
      { type: 'custom' }
    >
    expect(Object.getPrototypeOf(custom.properties)).toBeNull()
    const set = accepts(clientEventSchema, completeEvents.profile_set) as Extract<
      ClientEvent,
      { type: 'profile_set' }
    >
    expect(Object.getPrototypeOf(set.profile)).toBeNull()
    for (const key of ['__proto__', 'prototype', 'constructor']) {
      const map = fromJson(`{"${key}":1}`)
      rejects(clientEventSchema, { ...completeEvents.custom, properties: map })
      rejects(clientEventSchema, { ...completeEvents.profile_set, profile: map })
      rejects(clientEventSchema, { ...completeEvents.user_link, profile: map })
    }
  })

  it('parses every member of the union printed in the specification', () => {
    const printed = fromJson(`[
      {"type":"session_start"},
      {"type":"page_view","page":{"url":"https://example.com/"}},
      {"type":"page_leave","page":{"url":"https://example.com/"},"dwellMs":1500,"maxScrollPercent":40},
      {"type":"screen_view","screen":{"name":"Checkout"}},
      {"type":"screen_leave","screen":{"name":"Checkout"},"dwellMs":1500},
      {"type":"app_foreground"},
      {"type":"app_background"},
      {"type":"user_link","userId":"user-123","proof":"v1.1800000000.LinTWKhg-W81Mw4ka5FYGUzTS0mnd9IXqdVND0BO8Ro","profile":{"plan":"pro"}},
      {"type":"profile_set","profile":{"plan":"pro"}},
      {"type":"custom","name":"purchase","properties":{"items":2}},
      {"type":"campaign_exposure","token":"a.b","renderError":"timeout"},
      {"type":"campaign_impression","token":"a.b"},
      {"type":"campaign_click","token":"a.b","label":"cta"},
      {"type":"campaign_dismiss","token":"a.b","reason":"navigation"},
      {"type":"push_open","token":"a.b"}
    ]`) as Record<string, unknown>[]
    expect(printed.map((event) => event.type)).toEqual([...EVENT_TYPES])
    for (const event of printed) accepts(clientEventSchema, { ...base, ...event })
  })
})

describe('eventRejectionReason', () => {
  function reasonOf(event: unknown): string {
    const result = clientEventSchema.safeParse(event)
    if (result.success) throw new Error('expected the event to be rejected')
    return eventRejectionReason(result.error)
  }

  it('reports invalid_property when only a property map is wrong', () => {
    expect(reasonOf({ ...completeEvents.custom, properties: { 'bad-key': 1 } })).toBe('invalid_property')
    expect(reasonOf({ ...completeEvents.custom, properties: { nested: {} } })).toBe('invalid_property')
    expect(reasonOf({ ...completeEvents.profile_set, profile: fromJson('{"constructor":1}') })).toBe(
      'invalid_property',
    )
    expect(reasonOf({ ...completeEvents.user_link, profile: { text: 'x'.repeat(257) } })).toBe(
      'invalid_property',
    )
    expect(reasonOf({ ...completeEvents.custom, properties: 'text' })).toBe('invalid_property')
  })

  it('reports reserved_name for a well-formed name with the reserved prefix', () => {
    expect(reasonOf({ ...completeEvents.custom, name: 'ayumi_internal' })).toBe('reserved_name')
    expect(reasonOf({ ...completeEvents.custom, name: 'Ayumi.x' })).toBe('reserved_name')
  })

  it('reports invalid_event for everything else, including mixed problems', () => {
    expect(reasonOf({ ...completeEvents.custom, name: 'not a name' })).toBe('invalid_event')
    expect(reasonOf({ ...completeEvents.custom, name: 'ayumi not a name' })).toBe('invalid_event')
    expect(reasonOf({ ...completeEvents.custom, id: 'short', properties: { 'bad-key': 1 } })).toBe(
      'invalid_event',
    )
    expect(reasonOf({ ...completeEvents.custom, name: 'ayumi_x', properties: { 'bad-key': 1 } })).toBe(
      'invalid_event',
    )
    expect(reasonOf({ ...base, type: 'unknown' })).toBe('invalid_event')
    expect(reasonOf(null)).toBe('invalid_event')
    expect(reasonOf(without(completeEvents.profile_set, 'id'))).toBe('invalid_event')
  })

  it('names only reasons of the documented list', () => {
    expect(EVENT_REJECTION_REASONS).toEqual([
      'invalid_event',
      'invalid_property',
      'reserved_name',
      'timestamp_out_of_range',
      'invalid_token',
      'invalid_proof',
    ])
    expect(EVENT_WARNING_REASONS).toEqual(['pii_property', 'server_owned_property'])
  })
})

describe('deviceSchema', () => {
  const complete = {
    locale: 'ja-JP',
    timezone: 'Asia/Tokyo',
    deviceType: 'mobile',
    appVersion: '3.2.1',
    osVersion: '27.2',
  }

  it('accepts a complete and an empty device', () => {
    expect(accepts(deviceSchema, complete)).toEqual(complete)
    expect(accepts(deviceSchema, {})).toEqual({})
    expect(accepts(storedDeviceSchema, complete)).toEqual(complete)
  })

  it.each([
    ['locale', 'x'.repeat(36)],
    ['locale', 'ja_JP'],
    ['locale', ''],
    ['locale', 5],
    ['timezone', `A/${'b'.repeat(63)}`],
    ['timezone', 'Asia Tokyo'],
    ['deviceType', 'watch'],
    ['appVersion', 'v'.repeat(33)],
    ['appVersion', '1.0\n'],
    ['osVersion', 'v'.repeat(33)],
    ['osVersion', null],
  ])('treats an invalid %s as absent', (field, value) => {
    const parsed = accepts(deviceSchema, { ...complete, [field]: value })
    expect(parsed).toEqual(without(complete, field))
    expect(field in parsed).toBe(false)
    rejects(storedDeviceSchema, { ...complete, [field]: value })
  })

  it('accepts values exactly at the limits', () => {
    const atLimit = {
      locale: 'a'.repeat(35),
      timezone: `A/${'b'.repeat(62)}`,
      appVersion: 'v'.repeat(32),
      osVersion: 'v'.repeat(32),
    }
    expect(accepts(deviceSchema, atLimit)).toEqual(atLimit)
  })

  it('strips unknown fields on the public side and rejects them in stored form', () => {
    expect(accepts(deviceSchema, { ...complete, model: 'Phone 18' })).toEqual(complete)
    rejectsUnknownKey(storedDeviceSchema, complete)
  })
})

const envelope = {
  clientKey: `ck_web_${'0'.repeat(32)}`,
  visitorId: VISITOR_ID,
  platform: 'web',
  clientVersion: '1.0.0',
  clientTime: TIME,
  device: { locale: 'en-US', timezone: 'Europe/Paris', deviceType: 'desktop' },
  previewCode: 'ABCDEFGHJK',
  events: [completeEvents.session_start],
}
const minimalEnvelope = without(without(envelope, 'device'), 'previewCode')

describe('envelopeSchema', () => {
  it('accepts a complete and a minimal envelope', () => {
    expect(accepts(envelopeSchema, envelope)).toEqual(envelope)
    expect(accepts(envelopeSchema, minimalEnvelope)).toEqual(minimalEnvelope)
  })

  it('strips unknown fields', () => {
    expect(accepts(envelopeSchema, { ...envelope, futureField: 1 })).toEqual(envelope)
  })

  it('keeps invalid events for the event-by-event pass', () => {
    const parsed = accepts(envelopeSchema, { ...envelope, events: [{ type: 'broken' }, 7, null] })
    expect(parsed.events).toEqual([{ type: 'broken' }, 7, null])
  })

  it('holds 1-50 events', () => {
    rejects(envelopeSchema, { ...envelope, events: [] })
    accepts(envelopeSchema, {
      ...envelope,
      events: Array.from({ length: 50 }, () => completeEvents.session_start),
    })
    rejects(envelopeSchema, {
      ...envelope,
      events: Array.from({ length: 51 }, () => completeEvents.session_start),
    })
    rejects(envelopeSchema, { ...envelope, events: {} })
    rejects(envelopeSchema, without(envelope, 'events'))
  })

  it.each(['clientKey', 'visitorId', 'platform', 'clientVersion', 'clientTime'])('requires %s', (key) => {
    rejects(envelopeSchema, without(envelope, key))
  })

  it('rejects invalid envelope fields', () => {
    rejects(envelopeSchema, { ...envelope, clientKey: '' })
    rejects(envelopeSchema, { ...envelope, clientKey: 'k'.repeat(129) })
    rejects(envelopeSchema, { ...envelope, visitorId: 'short' })
    rejects(envelopeSchema, { ...envelope, platform: 'server' })
    rejects(envelopeSchema, { ...envelope, clientVersion: 'latest' })
    rejects(envelopeSchema, { ...envelope, clientTime: '2026-12-01' })
    rejects(envelopeSchema, { ...envelope, previewCode: 'abcdefghjk' })
    rejects(envelopeSchema, { ...envelope, previewCode: 'ABCDEFGHJ' })
    rejects(envelopeSchema, { ...envelope, previewCode: 'ABCDEFGHJI' })
    rejects(envelopeSchema, { ...envelope, previewCode: 'ABCDE-FGHJK' })
  })

  it('does not decide whether a client key is known', () => {
    accepts(envelopeSchema, { ...envelope, clientKey: 'ck_web_unknown' })
  })

  it('treats an invalid device as absent and never fails the request', () => {
    for (const device of ['phone', 7, null, []]) {
      const parsed = accepts(envelopeSchema, { ...envelope, device })
      expect(parsed.device).toBeUndefined()
    }
    const parsed = accepts(envelopeSchema, {
      ...envelope,
      device: { locale: 'x'.repeat(36), timezone: 'UTC' },
    })
    expect(parsed.device).toEqual({ timezone: 'UTC' })
  })

  it('accepts semantic versions only', () => {
    for (const version of ['0.1.0', '12.34.56', '1.0.0-beta.1', '1.0.0+build.5'])
      accepts(clientVersionSchema, version)
    for (const version of ['1.0', '1', 'v1.0.0', '1.0.0 ', '1.0.0-', '', `1.0.0-${'a'.repeat(41)}`]) {
      rejects(clientVersionSchema, version)
    }
  })

  it('accepts preview codes of ten characters of the pairing alphabet', () => {
    accepts(previewCodeSchema, 'ABCDEFGHJK')
    accepts(previewCodeSchema, 'MNPQRSTVWX')
    accepts(previewCodeSchema, 'YZ23456789')
    for (const code of [
      'ABCDEFGHJ0',
      'ABCDEFGHJ1',
      'ABCDEFGHJO',
      'ABCDEFGHJL',
      'ABCDEFGHJU',
      'ABCDEFGHJKM',
    ]) {
      rejects(previewCodeSchema, code)
    }
  })
})

describe('decideRequestSchema', () => {
  const request = {
    ...envelope,
    sessionId: CLIENT_SESSION_ID,
    location: { kind: 'page', page: { url: 'https://example.com/' } },
  }

  it('accepts a page and a screen location', () => {
    expect(accepts(decideRequestSchema, request)).toEqual(request)
    accepts(decideRequestSchema, { ...request, location: { kind: 'screen', screen: { name: 'Home' } } })
  })

  it('may carry no events, and at most 50', () => {
    accepts(decideRequestSchema, { ...request, events: [] })
    accepts(decideRequestSchema, { ...request, events: Array.from({ length: 50 }, () => 1) })
    rejects(decideRequestSchema, { ...request, events: Array.from({ length: 51 }, () => 1) })
    rejects(decideRequestSchema, without(request, 'events'))
  })

  it('requires the session and a valid location', () => {
    rejects(decideRequestSchema, without(request, 'sessionId'))
    rejects(decideRequestSchema, without(request, 'location'))
    rejects(decideRequestSchema, { ...request, location: { kind: 'page', screen: { name: 'Home' } } })
    rejects(decideRequestSchema, {
      ...request,
      location: { kind: 'tab', page: { url: 'https://example.com/' } },
    })
    rejects(decideRequestSchema, { ...request, location: { kind: 'screen', screen: { name: '' } } })
  })

  it('strips unknown fields at every level', () => {
    const parsed = accepts(decideRequestSchema, {
      ...request,
      extra: 1,
      location: { kind: 'page', extra: 1, page: { url: 'https://example.com/', extra: 1 } },
    })
    expect(parsed).toEqual(request)
  })
})

describe('contexts and locations', () => {
  it('strips on the public side and rejects on the strict side', () => {
    expect(accepts(pageContextSchema, { url: 'https://example.com/', extra: 1 })).toEqual({
      url: 'https://example.com/',
    })
    expect(accepts(screenContextSchema, { name: 'Home', extra: 1 })).toEqual({ name: 'Home' })
    expect(accepts(locationSchema, { kind: 'screen', screen: { name: 'Home' }, extra: 1 })).toEqual({
      kind: 'screen',
      screen: { name: 'Home' },
    })
    rejectsUnknownKey(strictPageContextSchema, { url: 'https://example.com/', title: 'T' })
    rejectsUnknownKey(strictLocationSchema, { kind: 'screen', screen: { name: 'Home' } })
    rejects(strictLocationSchema, { kind: 'screen', screen: { name: 'Home', extra: 1 } })
    rejects(strictLocationSchema, { kind: 'page', page: { url: 'https://example.com/', extra: 1 } })
    rejects(strictPageContextSchema, { url: 'https://example.com/', title: 't'.repeat(257) })
  })
})

describe('ingestResultSchema', () => {
  it('accepts a result and rejects unknown keys', () => {
    const result = {
      accepted: 2,
      rejected: [{ id: EVENT_ID, reason: 'invalid_event' }],
      warnings: [{ id: EVENT_ID, reason: 'pii_property' }],
    }
    rejectsUnknownKey(ingestResultSchema, result)
    accepts(ingestResultSchema, { accepted: 0, rejected: [], warnings: [] })
    rejects(ingestResultSchema, { ...result, accepted: -1 })
    rejects(ingestResultSchema, { ...result, accepted: 1.5 })
    rejectsUnknownKey(eventIssueSchema, { id: EVENT_ID, reason: 'invalid_event' })
    accepts(eventIssueSchema, { id: '', reason: 'invalid_event' })
    rejects(eventIssueSchema, { id: EVENT_ID, reason: '' })
    rejects(eventIssueSchema, { id: 'i'.repeat(65), reason: 'invalid_event' })
  })
})

describe('server events', () => {
  const serverBase = { id: 'order-2026-000001', timestamp: TIME }
  const custom = {
    ...serverBase,
    type: 'custom',
    subject: { userId: 'user-123' },
    name: 'order_shipped',
    properties: { items: 2 },
  }
  const profileSet = {
    ...serverBase,
    type: 'profile_set',
    subject: { visitorId: VISITOR_ID },
    profile: { tier: 'gold' },
  }
  const userLink = {
    ...serverBase,
    type: 'user_link',
    subject: { visitorId: VISITOR_ID },
    userId: 'user-123',
    profile: { tier: 'gold' },
  }

  it('accepts the three event types, complete and minimal', () => {
    expect(accepts(serverEventSchema, custom)).toMatchObject(custom)
    accepts(serverEventSchema, profileSet)
    accepts(serverEventSchema, userLink)
    accepts(serverEventSchema, without(custom, 'properties'))
    accepts(serverEventSchema, without(userLink, 'profile'))
  })

  it.each([
    ['custom', custom],
    ['profile_set', profileSet],
    ['user_link', userLink],
  ])('rejects unknown fields of %s', (_type, event) => {
    rejectsUnknownKey(serverEventSchema, event)
  })

  it('addresses a subject by exactly one of visitorId and userId', () => {
    accepts(subjectSchema, { visitorId: VISITOR_ID })
    expect(accepts(subjectSchema, { userId: ' user-123 ' })).toEqual({ userId: 'user-123' })
    rejects(subjectSchema, { visitorId: VISITOR_ID, userId: 'user-123' })
    rejects(subjectSchema, {})
    rejects(subjectSchema, { visitorId: 'short' })
    rejects(subjectSchema, { userId: '' })
  })

  it('links only a visitor, and rejects other event types', () => {
    rejects(serverEventSchema, { ...userLink, subject: { userId: 'user-123' } })
    rejects(serverEventSchema, { ...serverBase, type: 'session_start', subject: { visitorId: VISITOR_ID } })
    rejects(serverEventSchema, { ...serverBase, type: 'campaign_click', subject: { visitorId: VISITOR_ID } })
    rejects(serverEventSchema, without(custom, 'subject'))
    rejects(serverEventSchema, without(profileSet, 'profile'))
    rejects(serverEventSchema, { ...custom, id: 'Order#1' })
    rejects(serverEventSchema, { ...custom, name: 'ayumi_order' })
    rejects(serverEventSchema, { ...custom, properties: fromJson('{"__proto__":1}') })
  })

  it('holds 1-100 events per request', () => {
    accepts(serverEventsRequestSchema, { events: [custom] })
    accepts(serverEventsRequestSchema, { events: Array.from({ length: 100 }, () => custom) })
    rejects(serverEventsRequestSchema, { events: Array.from({ length: 101 }, () => custom) })
    rejects(serverEventsRequestSchema, { events: [] })
    rejectsUnknownKey(serverEventsRequestSchema, { events: [custom] })
  })

  it('holds 1-10 distinct segments and 1-100 subjects per match request', () => {
    const subject = { userId: 'user-123' }
    const ids = Array.from(
      { length: 11 },
      (_, index) => `seg_${ULID.slice(0, -2)}${String(index).padStart(2, '0')}`,
    )
    accepts(segmentMatchRequestSchema, { segments: [SEGMENT_ID], subjects: [subject] })
    accepts(segmentMatchRequestSchema, {
      segments: ids.slice(0, 10),
      subjects: Array.from({ length: 100 }, () => ({ visitorId: VISITOR_ID })),
    })
    rejects(segmentMatchRequestSchema, { segments: ids, subjects: [subject] })
    rejects(segmentMatchRequestSchema, { segments: [], subjects: [subject] })
    rejects(segmentMatchRequestSchema, { segments: [SEGMENT_ID, SEGMENT_ID], subjects: [subject] })
    rejects(segmentMatchRequestSchema, { segments: ['segment'], subjects: [subject] })
    rejects(segmentMatchRequestSchema, { segments: [SEGMENT_ID], subjects: [] })
    rejects(segmentMatchRequestSchema, {
      segments: [SEGMENT_ID],
      subjects: Array.from({ length: 101 }, () => subject),
    })
    rejects(segmentMatchRequestSchema, { segments: [SEGMENT_ID], subjects: [{ userKey: 'k1.x' }] })
    rejectsUnknownKey(segmentMatchRequestSchema, { segments: [SEGMENT_ID], subjects: [subject] })
  })

  it('answers a match request with one entry per subject and no identifier', () => {
    accepts(segmentMatchResponseSchema, {
      results: [
        { known: true, matched: [SEGMENT_ID] },
        { known: false, matched: [] },
      ],
    })
    rejects(segmentMatchResponseSchema, { results: [{ known: true }] })
    rejects(segmentMatchResponseSchema, {
      results: [{ known: true, matched: [SEGMENT_ID], userId: 'user-123' }],
    })
  })

  it('detects more than 50 events for one subject', () => {
    const forUser = accepts(serverEventSchema, custom)
    const forVisitor = accepts(serverEventSchema, profileSet)
    const fill = (event: ServerEvent, count: number): ServerEvent[] =>
      Array.from({ length: count }, () => event)
    expect(exceedsSubjectLimit(fill(forUser, 50))).toBe(false)
    expect(exceedsSubjectLimit(fill(forUser, 51))).toBe(true)
    expect(exceedsSubjectLimit([...fill(forUser, 50), ...fill(forVisitor, 50)])).toBe(false)
    expect(exceedsSubjectLimit([...fill(forUser, 50), ...fill(forVisitor, 51)])).toBe(true)
    expect(exceedsSubjectLimit([])).toBe(false)
  })
})
