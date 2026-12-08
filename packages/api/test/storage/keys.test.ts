import { describe, expect, it } from 'vitest'
import {
  StorageKeyError,
  auditBucket,
  expiry,
  feedHourStarts,
  keys,
  prefixRange,
} from '../../src/storage/keys.js'
import {
  campaignId,
  eventId,
  hex,
  operatorId,
  sessionId,
  ulidOf,
  userKey,
  variantId,
  visitorId,
} from './fixtures.js'

const DAY_MS = 86_400_000
const retention = { eventRetentionDays: 180, profileRetentionDays: 395 }

describe('key catalogue', () => {
  it('builds every key of the catalogue', () => {
    const cmp = campaignId(1)
    expect(keys.environmentMarker()).toEqual({ pk: 'META', sk: 'ENV' })
    expect(keys.feedWatch()).toEqual({ pk: 'META', sk: 'FEED' })
    expect(keys.campaign(cmp)).toEqual({ pk: 'CAMPAIGN', sk: cmp })
    expect(keys.archivedCampaign(cmp)).toEqual({ pk: 'CAMPAIGN_ARCHIVE', sk: cmp })
    expect(keys.campaignContent(cmp, 'ab'.repeat(16))).toEqual({
      pk: `CAMPAIGN_CONTENT#${cmp}`,
      sk: 'ab'.repeat(16),
    })
    expect(keys.liveEntry(cmp)).toEqual({ pk: 'LIVE', sk: cmp })
    expect(keys.previewBinding(hex('a'))).toEqual({ pk: `PREVIEW#${hex('a')}`, sk: 'P' })
    expect(keys.segment(`seg_${ulidOf(2)}`)).toEqual({ pk: 'SEGMENT', sk: `seg_${ulidOf(2)}` })
    expect(keys.segmentName(hex('b'))).toEqual({ pk: 'SEGMENT_NAME', sk: hex('b') })
    expect(keys.eventName('signup.done')).toEqual({ pk: 'EVENT_NAME', sk: 'signup.done' })
    expect(keys.profile(`v:${visitorId(1)}`)).toEqual({ pk: `PROFILE#v:${visitorId(1)}`, sk: 'P' })
    expect(keys.profile(`u:${userKey('A')}`)).toEqual({ pk: `PROFILE#u:${userKey('A')}`, sk: 'P' })
    expect(keys.device(userKey('A'), visitorId(1))).toEqual({
      pk: `PROFILE#u:${userKey('A')}`,
      sk: `V#${visitorId(1)}`,
    })
    expect(keys.event(`v:${visitorId(1)}`, 1_800_000_000_123, eventId(1))).toEqual({
      pk: `EVENT#v:${visitorId(1)}`,
      sk: `1800000000123#${eventId(1)}`,
    })
    expect(keys.feedEntry(Date.UTC(2026, 11, 1, 9, 30), eventId(1))).toEqual({
      pk: 'FEED#2026120109',
      sk: `${String(Date.UTC(2026, 11, 1, 9, 30)).padStart(13, '0')}#${eventId(1)}`,
    })
    expect(keys.dailyCounters('20261201', 10)).toEqual({ pk: 'STAT#202612', sk: '01#0a' })
    expect(keys.campaignDayCounters(cmp, 3, '20261201', variantId(1), 0)).toEqual({
      pk: `CSTAT#${cmp}`,
      sk: `000003#D#20261201#${variantId(1)}#00`,
    })
    expect(keys.campaignRevisionCounters(cmp, 3, 'holdout', 255)).toEqual({
      pk: `CSTAT#${cmp}`,
      sk: '000003#T#holdout#ff',
    })
    expect(keys.installationStatus('ios')).toEqual({ pk: 'STATUS', sk: 'ios' })
    expect(keys.operator(operatorId(1))).toEqual({ pk: 'OPERATOR', sk: operatorId(1) })
    expect(keys.operatorEmail(hex('c'))).toEqual({ pk: 'OPERATOR_EMAIL', sk: hex('c') })
    expect(keys.ownerGuard()).toEqual({ pk: 'OPERATOR_GUARD', sk: 'OWNERS' })
    expect(keys.session(hex('d'))).toEqual({ pk: `SESSION#${hex('d')}`, sk: 'S' })
    expect(keys.operatorSession(operatorId(1), sessionId(2))).toEqual({
      pk: `OPERATOR_SESSIONS#${operatorId(1)}`,
      sk: sessionId(2),
    })
    expect(keys.apiKey(ulidOf(3))).toEqual({ pk: 'APIKEY', sk: ulidOf(3) })
    expect(keys.credentialToken(hex('e'))).toEqual({ pk: `CREDENTIAL#${hex('e')}`, sk: 'T' })
    expect(keys.throttle('account', hex('f'))).toEqual({ pk: `THROTTLE#account#${hex('f')}`, sk: 'T' })
    expect(keys.auditEntry(0)).toEqual({ pk: 'AUDIT#00000000', sk: '000000000000' })
    expect(keys.auditEntry(12_345)).toEqual({ pk: 'AUDIT#00000012', sk: '000000012345' })
    expect(keys.auditHead()).toEqual({ pk: 'AUDIT_HEAD', sk: 'H' })
  })

  it('refuses every part that could change the shape of a key', () => {
    const attempts: (() => unknown)[] = [
      () => keys.campaign('cmp_x'),
      () => keys.campaign(`${campaignId(1)}#LIVE`),
      () => keys.campaignContent(campaignId(1), 'AB'.repeat(16)),
      () => keys.previewBinding('zz'),
      () => keys.segment(campaignId(1)),
      () => keys.eventName('has space'),
      () => keys.eventName('__proto__'),
      () => keys.profile('x:abc'),
      () => keys.profile(`v:${visitorId(1)}#P`),
      () => keys.device('k1.short', visitorId(1)),
      () => keys.device(userKey('A'), 'UPPER-CASE-VISITOR-ID'),
      () => keys.event(`v:${visitorId(1)}`, 10_000_000_000_000, eventId(1)),
      () => keys.event(`v:${visitorId(1)}`, -1, eventId(1)),
      () => keys.event(`v:${visitorId(1)}`, 1.5, eventId(1)),
      () => keys.event(`v:${visitorId(1)}`, 1, 'bad id'),
      () => keys.dailyCounters('2026-12-01', 0),
      () => keys.dailyCounters('20261201', 256),
      () => keys.dailyCounters('20261201', -1),
      () => keys.campaignDayCounters(campaignId(1), 1_000_000, '20261201', 'holdout', 0),
      () => keys.campaignDayCounters(campaignId(1), 1, '20261201', 'arm#x', 0),
      () => keys.installationStatus('windows' as 'web'),
      () => keys.operator('opr_1'),
      () => keys.operatorSession(operatorId(1), operatorId(1)),
      () => keys.apiKey(`key_${ulidOf(1)}`),
      () => keys.throttle('Account', hex('a')),
      () => keys.throttle('account#x', hex('a')),
      () => keys.auditEntry(-1),
      () => keys.auditEntry(100_000_000_000),
      () => keys.auditEntry(1.5),
    ]
    for (const attempt of attempts) expect(attempt).toThrow(StorageKeyError)
  })

  it('gives ranges that cover exactly one prefix', () => {
    expect(prefixRange('P', 'V#')).toEqual({ pk: 'P', skFrom: 'V#', skTo: 'V$' })
    expect(prefixRange('P', '')).toEqual({ pk: 'P' })
    expect(keys.devices(userKey('A'))).toEqual({ pk: `PROFILE#u:${userKey('A')}`, skFrom: 'V#', skTo: 'V$' })
    expect(keys.campaignDayCountersOfRevision(campaignId(1), 2)).toEqual({
      pk: `CSTAT#${campaignId(1)}`,
      skFrom: '000002#D#',
      skTo: '000002#D$',
    })
    expect(keys.auditBucketFrom(1_005)).toEqual({ pk: 'AUDIT#00000001', skFrom: '000000001005' })
    expect(auditBucket(999)).toBe(0)
    expect(auditBucket(1_000)).toBe(1)
  })

  it('lists the feed hours of a window, newest first', () => {
    const now = Date.UTC(2026, 11, 1, 9, 30)
    const hours = feedHourStarts(now - DAY_MS, now)
    expect(hours).toHaveLength(25)
    expect(hours[0]).toBe(Date.UTC(2026, 11, 1, 9))
    expect(hours[24]).toBe(Date.UTC(2026, 10, 30, 9))
  })
})

describe('expiry rules', () => {
  const now = Date.UTC(2026, 11, 1)

  it('expires a preview binding after 60 minutes and a feed entry after 24 hours', () => {
    expect(expiry.previewBinding(now)).toBe(now / 1000 + 3600)
    expect(expiry.feedEntry(now)).toBe(now / 1000 + 86_400)
  })

  it('expires a profile with the retention period, and a one-session anonymous profile after 7 days', () => {
    expect(expiry.profile({ kind: 'anonymous', sessionCount: 1, lastSeenAtMs: now }, retention)).toBe(
      (now + 7 * DAY_MS) / 1000,
    )
    expect(expiry.profile({ kind: 'anonymous', sessionCount: 0, lastSeenAtMs: now }, retention)).toBe(
      (now + 7 * DAY_MS) / 1000,
    )
    expect(expiry.profile({ kind: 'anonymous', sessionCount: 2, lastSeenAtMs: now }, retention)).toBe(
      (now + 395 * DAY_MS) / 1000,
    )
    expect(expiry.profile({ kind: 'identified', sessionCount: 1, lastSeenAtMs: now }, retention)).toBe(
      (now + 395 * DAY_MS) / 1000,
    )
  })

  it('expires an event with the event retention after occurredAt, rounded up to a second', () => {
    expect(expiry.event(now + 1, retention)).toBe((now + 180 * DAY_MS) / 1000 + 1)
  })

  it('refreshes a link when less than the retention minus 30 days is left', () => {
    const written = expiry.link(now, retention)
    expect(written).toBe((now + 395 * DAY_MS) / 1000)
    expect(expiry.linkNeedsRefresh(written, now + 30 * DAY_MS, retention)).toBe(false)
    expect(expiry.linkNeedsRefresh(written, now + 30 * DAY_MS + 1000, retention)).toBe(true)
    expect(expiry.linkNeedsRefresh(undefined, now, retention)).toBe(true)
  })

  it('expires credential tokens after 72 hours and throttles within 24 hours', () => {
    expect(expiry.credentialToken(now)).toBe(now / 1000 + 72 * 3600)
    expect(expiry.session(now + 1500)).toBe(now / 1000 + 2)
    expect(expiry.throttle(now, 15 * 60 * 1000)).toBe(now / 1000 + 900)
    expect(() => expiry.throttle(now, 86_400_001)).toThrow(StorageKeyError)
    expect(() => expiry.throttle(now, 0)).toThrow(StorageKeyError)
  })
})
