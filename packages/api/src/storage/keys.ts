import {
  CLIENT_ID_PATTERN,
  CUSTOM_EVENT_NAME_PATTERN,
  DAY_KEY_PATTERN,
  DAY_MS,
  HOLDOUT_ARM,
  MAX_REVISION,
  PLATFORMS,
  PROFILE_ID_PATTERN,
  PSEUDONYM_PATTERN,
  SHA256_HEX_PATTERN,
  ULID_SOURCE,
} from '@ayumi-cx/core'
import type { Platform } from '@ayumi-cx/core'
import type { DocumentKey } from '../kernel/ports/document-store.js'

export class StorageKeyError extends TypeError {
  override readonly name = 'StorageKeyError'

  constructor(readonly part: string) {
    super(`a storage key cannot be built from this ${part}`)
  }
}

export interface KeyRange {
  readonly pk: string
  readonly skFrom?: string
  readonly skTo?: string
}

export const AUDIT_BUCKET_SIZE = 1000
export const MAX_AUDIT_KEY_SEQ = 99_999_999_999
export const MAX_EVENT_TIMESTAMP_MS = 9_999_999_999_999
export const MAX_COUNTER_SHARDS = 256
export const PREVIEW_BINDING_TTL_MS = 60 * 60 * 1000
export const FEED_TTL_MS = 24 * 60 * 60 * 1000
export const CREDENTIAL_TOKEN_TTL_MS = 72 * 60 * 60 * 1000
export const MAX_THROTTLE_TTL_MS = 24 * 60 * 60 * 1000
export const SINGLE_SESSION_PROFILE_TTL_MS = 7 * DAY_MS
export const LINK_REFRESH_MARGIN_MS = 30 * DAY_MS
export const CONTENT_REF_UNITS = 32
export const PUSH_SHARDS = 16
export const PUSH_DEVICE_TTL_MS = 60 * DAY_MS
export const PUSH_SENT_TTL_MS = 8 * DAY_MS
export const PUSH_BUDGET_TTL_MS = 3 * DAY_MS
export const PUSH_TEST_TTL_MS = DAY_MS
export const PUSH_TEST_COUNT_TTL_MS = 2 * 60 * 60 * 1000
export const PUSH_HEARTBEAT_SK = '0000000000000#TICK'
export const EXPORT_BUFFER_TTL_MS = 72 * 60 * 60 * 1000
export const EXPORT_ERASURE_MIN_TTL_MS = 4 * DAY_MS
export const MAX_EXPORT_PARTS = 100

const HOUR_MS = 60 * 60 * 1000
const ULID_PATTERN = new RegExp(`^${ULID_SOURCE}$`)
const CONTENT_REF_PATTERN = /^[0-9a-f]{32}$/
const THROTTLE_KIND_PATTERN = /^[a-z][a-z0-9_]{0,31}$/
const MONTH_PATTERN = /^[0-9]{6}$/
const HOUR_KEY_PATTERN = /^[0-9]{10}$/
const TOKEN_INDEX_PATTERN = /^[0-9a-f]{64}$/
const EXPORT_KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/
const RING_KEY_PATTERN = /^[A-Za-z0-9_-]{12}$/
const ERASURE_NONCE_PATTERN = /^[0-9a-f]{16}$/
const PREFIXED_ULID_PATTERNS = {
  cmp: new RegExp(`^cmp_${ULID_SOURCE}$`),
  var: new RegExp(`^var_${ULID_SOURCE}$`),
  seg: new RegExp(`^seg_${ULID_SOURCE}$`),
  opr: new RegExp(`^opr_${ULID_SOURCE}$`),
  key: new RegExp(`^key_${ULID_SOURCE}$`),
  ses: new RegExp(`^ses_${ULID_SOURCE}$`),
  psh: new RegExp(`^psh_${ULID_SOURCE}$`),
  tst: new RegExp(`^tst_${ULID_SOURCE}$`),
} as const

function requireMatch(value: unknown, pattern: RegExp, part: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new StorageKeyError(part)
  return value
}

function requireInteger(value: unknown, min: number, max: number, part: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new StorageKeyError(part)
  }
  return value
}

function padded(value: number, digits: number): string {
  return String(value).padStart(digits, '0')
}

function campaignId(value: unknown): string {
  return requireMatch(value, PREFIXED_ULID_PATTERNS.cmp, 'campaign id')
}

function operatorId(value: unknown): string {
  return requireMatch(value, PREFIXED_ULID_PATTERNS.opr, 'operator id')
}

function visitorId(value: unknown): string {
  return requireMatch(value, CLIENT_ID_PATTERN, 'visitor id')
}

function userKey(value: unknown): string {
  return requireMatch(value, PSEUDONYM_PATTERN, 'user key')
}

function sha256Hex(value: unknown, part: string): string {
  return requireMatch(value, SHA256_HEX_PATTERN, part)
}

function dayKey(value: unknown): string {
  return requireMatch(value, DAY_KEY_PATTERN, 'day')
}

function armId(value: unknown): string {
  if (value === HOLDOUT_ARM) return HOLDOUT_ARM
  return requireMatch(value, PREFIXED_ULID_PATTERNS.var, 'arm')
}

function revisionPart(value: unknown): string {
  return padded(requireInteger(value, 0, MAX_REVISION, 'revision'), 6)
}

export function shardPart(shard: unknown): string {
  return requireInteger(shard, 0, MAX_COUNTER_SHARDS - 1, 'shard')
    .toString(16)
    .padStart(2, '0')
}

function epochPart(value: unknown, part: string): string {
  return padded(requireInteger(value, 0, MAX_EVENT_TIMESTAMP_MS, part), 13)
}

function subjectPartition(subject: unknown): string {
  return requireMatch(subject, PROFILE_ID_PATTERN, 'subject')
}

function feedHour(epochMs: unknown): string {
  const ms = requireInteger(epochMs, 0, MAX_EVENT_TIMESTAMP_MS, 'feed time')
  const date = new Date(ms)
  return (
    padded(date.getUTCFullYear(), 4) +
    padded(date.getUTCMonth() + 1, 2) +
    padded(date.getUTCDate(), 2) +
    padded(date.getUTCHours(), 2)
  )
}

function exportHourStart(epochMs: unknown): number {
  const ms = requireInteger(epochMs, 0, MAX_EVENT_TIMESTAMP_MS, 'export hour')
  return ms - (ms % HOUR_MS)
}

function pushCampaignId(value: unknown): string {
  return requireMatch(value, PREFIXED_ULID_PATTERNS.psh, 'push campaign id')
}

function pushTestId(value: unknown): string {
  return requireMatch(value, PREFIXED_ULID_PATTERNS.tst, 'push test id')
}

function pushShard(value: unknown): string {
  return requireInteger(value, 0, PUSH_SHARDS - 1, 'push shard')
    .toString(16)
    .padStart(2, '0')
}

function auditSeq(value: unknown): number {
  return requireInteger(value, 0, MAX_AUDIT_KEY_SEQ, 'audit sequence')
}

export function prefixRange(pk: string, prefix: string): KeyRange {
  if (prefix.length === 0) return { pk }
  const last = prefix.charCodeAt(prefix.length - 1)
  if (last >= 0x7e) throw new StorageKeyError('range prefix')
  return { pk, skFrom: prefix, skTo: prefix.slice(0, -1) + String.fromCharCode(last + 1) }
}

export function auditBucket(seq: number): number {
  return Math.floor(auditSeq(seq) / AUDIT_BUCKET_SIZE)
}

export const keys = Object.freeze({
  environmentMarker: (): DocumentKey => ({ pk: 'META', sk: 'ENV' }),
  feedWatch: (): DocumentKey => ({ pk: 'META', sk: 'FEED' }),

  campaign: (id: string): DocumentKey => ({ pk: 'CAMPAIGN', sk: campaignId(id) }),
  campaigns: (): KeyRange => ({ pk: 'CAMPAIGN' }),
  archivedCampaign: (id: string): DocumentKey => ({ pk: 'CAMPAIGN_ARCHIVE', sk: campaignId(id) }),
  archivedCampaigns: (): KeyRange => ({ pk: 'CAMPAIGN_ARCHIVE' }),
  campaignContent: (id: string, contentRef: string): DocumentKey => ({
    pk: `CAMPAIGN_CONTENT#${campaignId(id)}`,
    sk: requireMatch(contentRef, CONTENT_REF_PATTERN, 'content reference'),
  }),
  campaignContents: (id: string): KeyRange => ({ pk: `CAMPAIGN_CONTENT#${campaignId(id)}` }),
  liveEntry: (id: string): DocumentKey => ({ pk: 'LIVE', sk: campaignId(id) }),
  liveEntries: (): KeyRange => ({ pk: 'LIVE' }),
  previewBinding: (codeHash: string): DocumentKey => ({
    pk: `PREVIEW#${sha256Hex(codeHash, 'preview code hash')}`,
    sk: 'P',
  }),

  segment: (id: string): DocumentKey => ({
    pk: 'SEGMENT',
    sk: requireMatch(id, PREFIXED_ULID_PATTERNS.seg, 'segment id'),
  }),
  segments: (): KeyRange => ({ pk: 'SEGMENT' }),
  segmentName: (nameHash: string): DocumentKey => ({
    pk: 'SEGMENT_NAME',
    sk: sha256Hex(nameHash, 'segment name hash'),
  }),
  eventName: (name: string): DocumentKey => ({
    pk: 'EVENT_NAME',
    sk: requireMatch(name, CUSTOM_EVENT_NAME_PATTERN, 'event name'),
  }),
  eventNames: (): KeyRange => ({ pk: 'EVENT_NAME' }),

  profile: (profileId: string): DocumentKey => ({ pk: `PROFILE#${subjectPartition(profileId)}`, sk: 'P' }),
  device: (key: string, visitor: string): DocumentKey => ({
    pk: `PROFILE#u:${userKey(key)}`,
    sk: `V#${visitorId(visitor)}`,
  }),
  devices: (key: string): KeyRange => prefixRange(`PROFILE#u:${userKey(key)}`, 'V#'),

  event: (subject: string, timestampMs: number, eventId: string): DocumentKey => ({
    pk: `EVENT#${subjectPartition(subject)}`,
    sk: `${epochPart(timestampMs, 'event timestamp')}#${requireMatch(eventId, CLIENT_ID_PATTERN, 'event id')}`,
  }),
  events: (subject: string): KeyRange => ({ pk: `EVENT#${subjectPartition(subject)}` }),

  feedEntry: (receivedAtMs: number, eventId: string): DocumentKey => ({
    pk: `FEED#${feedHour(receivedAtMs)}`,
    sk: `${epochPart(receivedAtMs, 'feed time')}#${requireMatch(eventId, CLIENT_ID_PATTERN, 'event id')}`,
  }),
  feedHour: (epochMs: number): KeyRange => ({ pk: `FEED#${feedHour(epochMs)}` }),

  dailyCounters: (day: string, shard: number): DocumentKey => {
    const checked = dayKey(day)
    return { pk: `STAT#${checked.slice(0, 6)}`, sk: `${checked.slice(6)}#${shardPart(shard)}` }
  },
  dailyCountersOfMonth: (month: string): KeyRange => ({
    pk: `STAT#${requireMatch(month, MONTH_PATTERN, 'month')}`,
  }),
  campaignDayCounters: (
    id: string,
    revision: number,
    day: string,
    arm: string,
    shard: number,
  ): DocumentKey => ({
    pk: `CSTAT#${campaignId(id)}`,
    sk: `${revisionPart(revision)}#D#${dayKey(day)}#${armId(arm)}#${shardPart(shard)}`,
  }),
  campaignDayCountersOfRevision: (id: string, revision: number): KeyRange =>
    prefixRange(`CSTAT#${campaignId(id)}`, `${revisionPart(revision)}#D#`),
  campaignRevisionCounters: (id: string, revision: number, arm: string, shard: number): DocumentKey => ({
    pk: `CSTAT#${campaignId(id)}`,
    sk: `${revisionPart(revision)}#T#${armId(arm)}#${shardPart(shard)}`,
  }),
  campaignRevisionCountersOfRevision: (id: string, revision: number): KeyRange =>
    prefixRange(`CSTAT#${campaignId(id)}`, `${revisionPart(revision)}#T#`),

  installationStatus: (platform: Platform): DocumentKey => {
    if (!PLATFORMS.includes(platform)) throw new StorageKeyError('platform')
    return { pk: 'STATUS', sk: platform }
  },
  installationStatuses: (): KeyRange => ({ pk: 'STATUS' }),

  operator: (id: string): DocumentKey => ({ pk: 'OPERATOR', sk: operatorId(id) }),
  operators: (): KeyRange => ({ pk: 'OPERATOR' }),
  operatorEmail: (emailHash: string): DocumentKey => ({
    pk: 'OPERATOR_EMAIL',
    sk: sha256Hex(emailHash, 'e-mail hash'),
  }),
  ownerGuard: (): DocumentKey => ({ pk: 'OPERATOR_GUARD', sk: 'OWNERS' }),

  image: (id: string): DocumentKey => ({ pk: 'IMAGE', sk: sha256Hex(id, 'image id') }),
  images: (): KeyRange => ({ pk: 'IMAGE' }),
  imageGuard: (): DocumentKey => ({ pk: 'IMAGE_GUARD', sk: 'USAGE' }),

  session: (tokenHash: string): DocumentKey => ({
    pk: `SESSION#${sha256Hex(tokenHash, 'session token hash')}`,
    sk: 'S',
  }),
  operatorSession: (id: string, sessionId: string): DocumentKey => ({
    pk: `OPERATOR_SESSIONS#${operatorId(id)}`,
    sk: requireMatch(sessionId, PREFIXED_ULID_PATTERNS.ses, 'session id'),
  }),
  operatorSessions: (id: string): KeyRange => ({ pk: `OPERATOR_SESSIONS#${operatorId(id)}` }),

  apiKey: (keyUlid: string): DocumentKey => ({
    pk: 'APIKEY',
    sk: requireMatch(keyUlid, ULID_PATTERN, 'API key ulid'),
  }),
  apiKeys: (): KeyRange => ({ pk: 'APIKEY' }),
  credentialToken: (tokenHash: string): DocumentKey => ({
    pk: `CREDENTIAL#${sha256Hex(tokenHash, 'credential token hash')}`,
    sk: 'T',
  }),
  throttle: (kind: string, keyedHash: string): DocumentKey => ({
    pk: `THROTTLE#${requireMatch(kind, THROTTLE_KIND_PATTERN, 'throttle kind')}#${sha256Hex(keyedHash, 'throttle hash')}`,
    sk: 'T',
  }),

  auditEntry: (seq: number): DocumentKey => ({
    pk: `AUDIT#${padded(auditBucket(seq), 8)}`,
    sk: padded(auditSeq(seq), 12),
  }),
  auditBucketFrom: (seq: number): KeyRange => ({
    pk: `AUDIT#${padded(auditBucket(seq), 8)}`,
    skFrom: padded(auditSeq(seq), 12),
  }),
  auditHead: (): DocumentKey => ({ pk: 'AUDIT_HEAD', sk: 'H' }),

  pushDevice: (shard: number, visitor: string): DocumentKey => ({
    pk: `PUSH_DEVICE#${pushShard(shard)}`,
    sk: visitorId(visitor),
  }),
  pushDevicesAfter: (shard: number, after: string | null): KeyRange =>
    after === null
      ? { pk: `PUSH_DEVICE#${pushShard(shard)}` }
      : { pk: `PUSH_DEVICE#${pushShard(shard)}`, skFrom: `${visitorId(after)}!` },
  pushToken: (index: string): DocumentKey => ({
    pk: 'PUSH_TOKEN',
    sk: requireMatch(index, TOKEN_INDEX_PATTERN, 'push token index'),
  }),
  pushGuard: (): DocumentKey => ({ pk: 'PUSH_GUARD', sk: 'G' }),
  pushCampaign: (id: string): DocumentKey => ({ pk: 'PUSH_CAMPAIGN', sk: pushCampaignId(id) }),
  pushCampaigns: (): KeyRange => ({ pk: 'PUSH_CAMPAIGN' }),
  archivedPushCampaign: (id: string): DocumentKey => ({
    pk: 'PUSH_CAMPAIGN_ARCHIVE',
    sk: pushCampaignId(id),
  }),
  archivedPushCampaigns: (): KeyRange => ({ pk: 'PUSH_CAMPAIGN_ARCHIVE' }),
  pushDue: (dueAtMs: number, id: string): DocumentKey => ({
    pk: 'PUSH_DUE',
    sk: `${epochPart(dueAtMs, 'due time')}#${pushCampaignId(id)}`,
  }),
  pushTestDue: (requestedAtMs: number, id: string): DocumentKey => ({
    pk: 'PUSH_DUE',
    sk: `${epochPart(requestedAtMs, 'test time')}#${pushTestId(id)}`,
  }),
  pushHeartbeat: (): DocumentKey => ({ pk: 'PUSH_DUE', sk: PUSH_HEARTBEAT_SK }),
  pushDueUntil: (nowMs: number): KeyRange => ({ pk: 'PUSH_DUE', skTo: epochPart(nowMs + 1, 'due time') }),
  pushRun: (id: string): DocumentKey => ({ pk: 'PUSH_RUN', sk: pushCampaignId(id) }),
  pushWorker: (): DocumentKey => ({ pk: 'PUSH_WORKER', sk: 'W' }),
  pushSent: (startedAtMs: number, id: string): DocumentKey => ({
    pk: 'PUSH_SENT',
    sk: `${epochPart(startedAtMs, 'start time')}#${pushCampaignId(id)}`,
  }),
  pushSentSince: (fromMs: number): KeyRange => ({
    pk: 'PUSH_SENT',
    skFrom: epochPart(Math.max(fromMs, 0), 'start time'),
  }),
  pushReceipt: (id: string, shard: number, firstKey: string): DocumentKey => ({
    pk: `PUSH_RECEIPT#${pushCampaignId(id)}`,
    sk: `${pushShard(shard)}#${visitorId(firstKey)}`,
  }),
  pushReceiptsOfShard: (id: string, shard: number): KeyRange =>
    prefixRange(`PUSH_RECEIPT#${pushCampaignId(id)}`, `${pushShard(shard)}#`),
  pushBudget: (day: string): DocumentKey => ({ pk: 'PUSH_BUDGET', sk: dayKey(day) }),
  pushTest: (id: string, testId: string): DocumentKey => ({
    pk: `PUSH_TEST#${pushCampaignId(id)}`,
    sk: pushTestId(testId),
  }),
  pushTests: (id: string): KeyRange => ({ pk: `PUSH_TEST#${pushCampaignId(id)}` }),
  pushTestCount: (id: string, hour: string): DocumentKey => ({
    pk: 'PUSH_TEST_COUNT',
    sk: `${operatorId(id)}#${requireMatch(hour, HOUR_KEY_PATTERN, 'hour')}`,
  }),
  pushTotals: (id: string): DocumentKey => ({ pk: `PSTAT#${pushCampaignId(id)}`, sk: 'T' }),
  pushOpens: (id: string, day: string, shard: number): DocumentKey => ({
    pk: `PSTAT#${pushCampaignId(id)}`,
    sk: `O#${dayKey(day)}#${shardPart(shard)}`,
  }),
  pushOpensRange: (id: string): KeyRange => prefixRange(`PSTAT#${pushCampaignId(id)}`, 'O#'),

  exportBuffer: (receivedAtMs: number, subjectKey: string, ringKey: string, part: number): DocumentKey => ({
    pk: `EXPORT#${feedHour(receivedAtMs)}`,
    sk: [
      epochPart(receivedAtMs, 'export time'),
      requireMatch(subjectKey, EXPORT_KEY_PATTERN, 'subject key'),
      requireMatch(ringKey, RING_KEY_PATTERN, 'ring key'),
      padded(requireInteger(part, 0, MAX_EXPORT_PARTS - 1, 'export part'), 2),
    ].join('#'),
  }),
  exportHour: (epochMs: number): KeyRange => ({ pk: `EXPORT#${feedHour(exportHourStart(epochMs))}` }),
  exportErasure: (erasedAtMs: number, nonce: string): DocumentKey => ({
    pk: 'EXPORT_ERASED',
    sk: `${epochPart(erasedAtMs, 'erasure time')}#${requireMatch(nonce, ERASURE_NONCE_PATTERN, 'erasure nonce')}`,
  }),
  exportErasures: (fromMs: number, toMs?: number): KeyRange => ({
    pk: 'EXPORT_ERASED',
    skFrom: epochPart(fromMs, 'erasure time'),
    ...(toMs === undefined ? {} : { skTo: epochPart(toMs, 'erasure time') }),
  }),
  exportState: (): DocumentKey => ({ pk: 'EXPORT_STATE', sk: 'STATE' }),
})

export type StorageKeys = typeof keys

function seconds(epochMs: number): number {
  if (!Number.isFinite(epochMs) || epochMs < 0) throw new StorageKeyError('expiry time')
  return Math.ceil(epochMs / 1000)
}

export interface RetentionConfig {
  readonly eventRetentionDays: number
  readonly profileRetentionDays: number
}

export interface ProfileExpiryInput {
  readonly kind: 'anonymous' | 'identified'
  readonly sessionCount: number
  readonly lastSeenAtMs: number
}

export const expiry = Object.freeze({
  previewBinding: (nowMs: number): number => seconds(nowMs + PREVIEW_BINDING_TTL_MS),
  profile: (profile: ProfileExpiryInput, retention: RetentionConfig): number => {
    const single = profile.kind === 'anonymous' && profile.sessionCount <= 1
    const life = single ? SINGLE_SESSION_PROFILE_TTL_MS : retention.profileRetentionDays * DAY_MS
    return seconds(profile.lastSeenAtMs + life)
  },
  link: (nowMs: number, retention: RetentionConfig): number =>
    seconds(nowMs + retention.profileRetentionDays * DAY_MS),
  linkNeedsRefresh: (expiresAt: number | undefined, nowMs: number, retention: RetentionConfig): boolean => {
    if (expiresAt === undefined) return true
    const margin = Math.max(retention.profileRetentionDays * DAY_MS - LINK_REFRESH_MARGIN_MS, 0)
    return expiresAt * 1000 - nowMs < margin
  },
  event: (occurredAtMs: number, retention: RetentionConfig): number =>
    seconds(occurredAtMs + retention.eventRetentionDays * DAY_MS),
  feedEntry: (receivedAtMs: number): number => seconds(receivedAtMs + FEED_TTL_MS),
  exportBuffer: (receivedAtMs: number): number =>
    seconds(exportHourStart(receivedAtMs) + HOUR_MS + EXPORT_BUFFER_TTL_MS),
  exportErasure: (erasedAtMs: number, retention: RetentionConfig): number =>
    seconds(erasedAtMs + Math.max(retention.eventRetentionDays * DAY_MS, EXPORT_ERASURE_MIN_TTL_MS)),
  session: (expiresAtMs: number): number => seconds(expiresAtMs),
  credentialToken: (issuedAtMs: number): number => seconds(issuedAtMs + CREDENTIAL_TOKEN_TTL_MS),
  pushDevice: (nowMs: number): number => seconds(nowMs + PUSH_DEVICE_TTL_MS),
  pushSent: (nowMs: number): number => seconds(nowMs + PUSH_SENT_TTL_MS),
  pushBudget: (nowMs: number): number => seconds(nowMs + PUSH_BUDGET_TTL_MS),
  pushTest: (nowMs: number): number => seconds(nowMs + PUSH_TEST_TTL_MS),
  pushTestCount: (nowMs: number): number => seconds(nowMs + PUSH_TEST_COUNT_TTL_MS),
  throttle: (nowMs: number, windowMs: number): number => {
    if (!Number.isFinite(windowMs) || windowMs <= 0 || windowMs > MAX_THROTTLE_TTL_MS) {
      throw new StorageKeyError('throttle window')
    }
    return seconds(nowMs + windowMs)
  },
})

export type StorageExpiry = typeof expiry

export function feedSortFloor(epochMs: number): string {
  return epochPart(epochMs, 'feed time')
}

export function feedHourStarts(fromMs: number, toMs: number): number[] {
  const hours: number[] = []
  for (let hour = Math.floor(toMs / HOUR_MS) * HOUR_MS; hour > fromMs - HOUR_MS; hour -= HOUR_MS) {
    if (hour >= 0) hours.push(hour)
  }
  return hours
}
