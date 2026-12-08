import { describe, expect, it } from 'vitest'
import {
  deviceRecordSchema,
  eventCounterSchema,
  eventKeySchema,
  profileLinkSchema,
  profileRecordSchema,
  profileSchema,
  ringKeySchema,
} from '../../src/model/profile.js'
import { minimalCampaignState, minimalProfile, validProfile } from './fixtures.js'
import {
  CAMPAIGN_ID,
  TIME,
  ULID,
  USER_KEY,
  VISITOR_ID,
  accepts,
  fromJson,
  rejects,
  rejectsUnknownKey,
  without,
} from './helpers.js'

const FORBIDDEN = ['__proto__', 'prototype', 'constructor']

function counters(count: number): Record<string, unknown> {
  const counter = { total: 1, days: { '20261201': 1 }, lastDay: '20261201' }
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [`custom:event_${index}`, counter]))
}

function campaigns(count: number): Record<string, unknown> {
  const entries = Array.from({ length: count }, (_, index) => [
    `cmp_${ULID.slice(0, 24)}${String(index).padStart(2, '0')}`,
    minimalCampaignState(),
  ])
  return Object.fromEntries(entries)
}

function days(count: number): Record<string, number> {
  const entries = Array.from({ length: count }, (_, index) => [
    `202610${String(index + 1).padStart(2, '0')}`,
    1,
  ])
  return Object.fromEntries(entries)
}

describe('profileSchema', () => {
  it('accepts a complete profile unchanged and a minimal one', () => {
    const parsed = accepts(profileSchema, validProfile())
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(validProfile())
    accepts(profileSchema, minimalProfile())
    rejectsUnknownKey(profileSchema, minimalProfile())
  })

  it.each([
    'id',
    'kind',
    'properties',
    'serverKeys',
    'firstSeenAt',
    'lastSeenAt',
    'sessionCount',
    'platforms',
    'counters',
    'campaigns',
    'recentEventIds',
    'mergedVisitors',
  ])('requires %s', (key) => {
    rejects(profileSchema, without(minimalProfile(), key))
  })

  it('parses every dynamic map without a prototype', () => {
    const parsed = accepts(profileSchema, validProfile())
    expect(Object.getPrototypeOf(parsed.properties)).toBeNull()
    expect(Object.getPrototypeOf(parsed.counters)).toBeNull()
    expect(Object.getPrototypeOf(parsed.campaigns)).toBeNull()
    expect(Object.getPrototypeOf(parsed.counters.page_view?.days)).toBeNull()
  })

  it.each(FORBIDDEN)('rejects the key %s in every dynamic map', (key) => {
    const counter = { total: 1, days: { '20261201': 1 }, lastDay: '20261201' }
    rejects(profileSchema, { ...minimalProfile(), properties: fromJson(`{"${key}":"x"}`) })
    rejects(profileSchema, {
      ...minimalProfile(),
      counters: fromJson(`{"${key}":${JSON.stringify(counter)}}`),
    })
    rejects(profileSchema, {
      ...minimalProfile(),
      campaigns: fromJson(`{"${key}":${JSON.stringify(minimalCampaignState())}}`),
    })
    rejects(profileSchema, {
      ...minimalProfile(),
      counters: { page_view: { ...counter, days: fromJson(`{"${key}":1}`) } },
    })
  })

  it('derives the kind from the id', () => {
    rejects(profileSchema, { ...minimalProfile(), kind: 'identified' })
    rejects(profileSchema, { ...validProfile(), kind: 'anonymous' })
    rejects(profileSchema, { ...minimalProfile(), kind: 'link' })
    rejects(profileSchema, { ...minimalProfile(), id: VISITOR_ID })
  })

  it('holds at most 50 counters and 50 campaign states', () => {
    accepts(profileSchema, { ...minimalProfile(), counters: counters(50) })
    rejects(profileSchema, { ...minimalProfile(), counters: counters(51) })
    accepts(profileSchema, { ...minimalProfile(), campaigns: campaigns(50) })
    rejects(profileSchema, { ...minimalProfile(), campaigns: campaigns(51) })
  })

  it('keys counters by event key and campaign states by campaign id', () => {
    const counter = { total: 1, days: {}, lastDay: '20261201' }
    accepts(profileSchema, {
      ...minimalProfile(),
      counters: { session_start: counter, 'custom:a.b:c-d_e': counter },
    })
    rejects(profileSchema, { ...minimalProfile(), counters: { custom: counter } })
    rejects(profileSchema, { ...minimalProfile(), counters: { purchase: counter } })
    rejects(profileSchema, { ...minimalProfile(), counters: { 'custom:': counter } })
    rejects(profileSchema, { ...minimalProfile(), campaigns: { 'ayumi:preview': minimalCampaignState() } })
    rejects(profileSchema, { ...minimalProfile(), campaigns: { [CAMPAIGN_ID]: { arm: 'holdout' } } })
  })

  it('bounds the idempotency ring, the merged visitors and the other lists', () => {
    const ring = (count: number): string[] => Array.from({ length: count }, () => 'AbCdEfGhIj_-')
    accepts(profileSchema, { ...minimalProfile(), recentEventIds: ring(64) })
    rejects(profileSchema, { ...minimalProfile(), recentEventIds: ring(65) })
    rejects(profileSchema, { ...minimalProfile(), recentEventIds: ['short'] })
    rejects(profileSchema, { ...minimalProfile(), recentEventIds: ['AbCdEfGhIj_-x'] })
    const visitors = (count: number): string[] => Array.from({ length: count }, () => VISITOR_ID)
    accepts(profileSchema, { ...minimalProfile(), mergedVisitors: visitors(8) })
    rejects(profileSchema, { ...minimalProfile(), mergedVisitors: visitors(9) })
    rejects(profileSchema, { ...minimalProfile(), mergedVisitors: ['short'] })
    rejects(profileSchema, { ...minimalProfile(), platforms: ['server'] })
    rejects(profileSchema, { ...minimalProfile(), platforms: ['web', 'ios', 'android', 'web'] })
    rejects(profileSchema, { ...minimalProfile(), platforms: ['flutter'] })
    rejects(profileSchema, { ...minimalProfile(), serverKeys: ['bad-key'] })
    rejects(profileSchema, { ...minimalProfile(), serverKeys: ['__proto__'] })
    rejects(profileSchema, { ...minimalProfile(), sessionCount: -1 })
    rejects(profileSchema, { ...minimalProfile(), lastSeenAt: '2026-12-01' })
  })

  it('accepts stored property strings with room for redaction markers', () => {
    accepts(profileSchema, { ...minimalProfile(), properties: { note: 'x'.repeat(1024) } })
    rejects(profileSchema, { ...minimalProfile(), properties: { note: 'x'.repeat(1025) } })
  })
})

describe('eventCounterSchema', () => {
  it('accepts a counter and bounds its day buckets', () => {
    const counter = { total: 3, days: { '20261201': 3 }, lastDay: '20261201' }
    rejectsUnknownKey(eventCounterSchema, counter)
    accepts(eventCounterSchema, { total: 0, days: {}, lastDay: '20261201' })
    accepts(eventCounterSchema, { ...counter, days: days(31) })
    rejects(eventCounterSchema, { ...counter, days: { ...days(31), '20261101': 1 } })
    rejects(eventCounterSchema, { ...counter, days: { '2026-12-01': 1 } })
    rejects(eventCounterSchema, { ...counter, days: { '20261201': -1 } })
    rejects(eventCounterSchema, { ...counter, days: { '20261201': 1.5 } })
    rejects(eventCounterSchema, { ...counter, total: -1 })
    rejects(eventCounterSchema, { ...counter, lastDay: '20261301' })
    rejects(eventCounterSchema, without(counter, 'lastDay'))
  })

  it('validates event keys and ring keys', () => {
    accepts(eventKeySchema, 'campaign_click')
    accepts(eventKeySchema, 'custom:purchase')
    rejects(eventKeySchema, 'custom')
    rejects(eventKeySchema, 'custom:1st')
    rejects(eventKeySchema, 'e:page_view')
    accepts(ringKeySchema, 'A1b2C3d4E5-_')
    rejects(ringKeySchema, 'A1b2C3d4E5+/')
  })
})

describe('profileLinkSchema', () => {
  const link = { kind: 'link', linkedTo: `u:${USER_KEY}` }

  it('accepts a link with and without the pending profile', () => {
    rejectsUnknownKey(profileLinkSchema, link)
    accepts(profileLinkSchema, { ...link, pending: minimalProfile() })
    rejects(profileLinkSchema, { ...link, pending: { ...minimalProfile(), extra: 1 } })
  })

  it('points to an identified profile only', () => {
    rejects(profileLinkSchema, { kind: 'link', linkedTo: `v:${VISITOR_ID}` })
    rejects(profileLinkSchema, { kind: 'link' })
    rejects(profileLinkSchema, { kind: 'anonymous', linkedTo: `u:${USER_KEY}` })
  })

  it('reads a stored document as a profile or a link', () => {
    expect(accepts(profileRecordSchema, link).kind).toBe('link')
    expect(accepts(profileRecordSchema, minimalProfile()).kind).toBe('anonymous')
    expect(accepts(profileRecordSchema, validProfile()).kind).toBe('identified')
    rejects(profileRecordSchema, { kind: 'link', ...without(minimalProfile(), 'kind') })
    rejects(profileRecordSchema, {})
  })
})

describe('deviceRecordSchema', () => {
  it('accepts a device record', () => {
    const record = { visitorId: VISITOR_ID, linkedAt: TIME, merged: true }
    rejectsUnknownKey(deviceRecordSchema, record)
    rejects(deviceRecordSchema, without(record, 'merged'))
    rejects(deviceRecordSchema, { ...record, visitorId: 'short' })
    rejects(deviceRecordSchema, { ...record, linkedAt: 'yesterday' })
  })
})
