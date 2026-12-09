import { formatTimestamp, parseTimestamp } from '../conventions/index.js'
import {
  type DerivedKeys,
  type IdentitySecret,
  verifyDecisionToken,
  verifyIdentityProof,
  verifyPushOpenToken,
} from '../crypto/index.js'
import {
  CLIENT_ID_PATTERN,
  type ClientEvent,
  type Device,
  EVENT_MAX_AGE_MS,
  EVENT_MAX_FUTURE_MS,
  type EventIssue,
  type EventRejectionReason,
  type EventWarningReason,
  HOLDOUT_ARM,
  MAX_PUBLIC_EVENTS,
  MAX_SERVER_EVENTS,
  type Platform,
  type PreparedEvent,
  type ServerEvent,
  campaignIdSchema,
  clientEventSchema,
  eventRejectionReason,
  platformSchema,
  revisionSchema,
  serverEventSchema,
  storedDeviceSchema,
  variantIdSchema,
} from '../model/index.js'
import { userKey } from '../privacy/index.js'
import {
  type PrivacyConfig,
  cleanEventProperties,
  hygienicPage,
  hygienicScreenName,
  pseudonymizeProfile,
} from './hygiene.js'
import { ringKey } from './ring.js'

export type IdentityVerification = 'required' | 'unverified'

export interface PrepareClientOrigin {
  kind: 'client'
  visitorId: string
  platform: Platform
  clientTime: string
  device?: Device | undefined
}

export interface PrepareServerOrigin {
  kind: 'server'
}

export type PrepareOrigin = PrepareClientOrigin | PrepareServerOrigin

export interface PrepareIdentity {
  verification: IdentityVerification
  environment: string
  secrets: readonly IdentitySecret[]
}

export type PreparePrivacy = PrivacyConfig

export interface PrepareEventsInput {
  events: readonly unknown[]
  origin: PrepareOrigin
  now: number
  keys: Pick<DerivedKeys, 'user' | 'property'>
  tokenKeys: readonly CryptoKey[]
  identity: PrepareIdentity
  privacy: PreparePrivacy
  pushCampaignExists?: ((pushCampaignId: string) => Promise<boolean>) | undefined
}

export interface PrepareEventsResult {
  prepared: PreparedEvent[]
  rejected: EventIssue[]
  warnings: EventIssue[]
}

type Outcome =
  { prepared: PreparedEvent; warnings: EventWarningReason[] } | { rejected: EventRejectionReason }

type PreparedBase = Pick<
  PreparedEvent,
  | 'id'
  | 'timestamp'
  | 'occurredAt'
  | 'receivedAt'
  | 'visitorId'
  | 'sessionId'
  | 'platform'
  | 'source'
  | 'device'
  | 'ringKey'
  | 'subject'
>

interface ClientClock {
  now: number
  offset: number
}

const VERIFICATION_MODES: readonly string[] = ['required', 'unverified']
const ORIGIN_KINDS: readonly string[] = ['client', 'server']

function reject(reason: EventRejectionReason): Outcome {
  return { rejected: reason }
}

function accept(prepared: PreparedEvent, warnings: EventWarningReason[] = []): Outcome {
  return { prepared, warnings }
}

function issueId(item: unknown): string {
  if (typeof item !== 'object' || item === null) return ''
  const id: unknown = (item as { id?: unknown }).id
  return typeof id === 'string' && CLIENT_ID_PATTERN.test(id) ? id : ''
}

function inRange(occurredAt: number, now: number): boolean {
  return occurredAt >= now - EVENT_MAX_AGE_MS && occurredAt <= now + EVENT_MAX_FUTURE_MS
}

function storedDevice(device: Device | undefined): PreparedEvent['device'] {
  if (device === undefined) return undefined
  const parsed = storedDeviceSchema.safeParse(device)
  if (!parsed.success || Object.keys(parsed.data).length === 0) return undefined
  return parsed.data
}

function withDevice(base: PreparedBase, device: PreparedEvent['device']): PreparedBase {
  if (device !== undefined) base.device = device
  return base
}

async function clientBase(
  event: ClientEvent,
  origin: PrepareClientOrigin,
  clock: ClientClock,
  device: PreparedEvent['device'],
): Promise<PreparedBase | null> {
  const timestamp = parseTimestamp(event.timestamp)
  if (timestamp === null) return null
  const occurredAt = timestamp + clock.offset
  if (!inRange(occurredAt, clock.now)) return null
  return withDevice(
    {
      id: event.id,
      timestamp: event.timestamp,
      occurredAt: formatTimestamp(occurredAt),
      receivedAt: formatTimestamp(clock.now),
      visitorId: origin.visitorId,
      sessionId: event.sessionId,
      platform: origin.platform,
      source: 'client',
      ringKey: await ringKey(event.id),
      subject: { visitorId: origin.visitorId },
    },
    device,
  )
}

type CampaignEvent = Extract<
  ClientEvent,
  { type: 'campaign_exposure' | 'campaign_impression' | 'campaign_click' | 'campaign_dismiss' }
>

async function verifiedDecision(
  event: CampaignEvent,
  visitorId: string,
  input: PrepareEventsInput,
): Promise<PreparedEvent['decision'] | null> {
  const verified = await verifyDecisionToken(input.tokenKeys, event.token, { visitorId, now: input.now })
  if (!verified.ok) return null
  const { c, v, r, i } = verified.payload
  // A signed token is still only trusted for values a stored event can hold.
  if (!campaignIdSchema.safeParse(c).success || !revisionSchema.safeParse(r).success) return null
  if (v !== null && !variantIdSchema.safeParse(v).success) return null
  const decision: NonNullable<PreparedEvent['decision']> = {
    campaignId: c,
    arm: v ?? HOLDOUT_ARM,
    revision: r,
    issuedAt: i,
    preview: verified.preview,
  }
  if (event.type === 'campaign_click' && event.label !== undefined) decision.label = event.label
  if (event.type === 'campaign_dismiss') decision.reason = event.reason
  if (event.type === 'campaign_exposure' && event.renderError !== undefined) {
    decision.renderError = event.renderError
  }
  return decision
}

async function verifiedPushOpen(
  token: string,
  origin: PrepareClientOrigin,
  input: PrepareEventsInput,
): Promise<string | null> {
  if (origin.platform !== 'ios' && origin.platform !== 'android') return null
  const exists = input.pushCampaignExists
  if (exists === undefined) return null
  const verified = await verifyPushOpenToken(input.tokenKeys, token, {
    visitorId: origin.visitorId,
    now: input.now,
  })
  if (!verified.ok) return null
  return (await exists(verified.payload.c)) ? verified.payload.c : null
}

async function proofAccepted(
  event: Extract<ClientEvent, { type: 'user_link' }>,
  origin: PrepareClientOrigin,
  input: PrepareEventsInput,
): Promise<boolean> {
  if (input.identity.verification === 'unverified') return true
  if (event.proof === undefined) return false
  const verified = await verifyIdentityProof(input.identity.secrets, event.proof, {
    environment: input.identity.environment,
    userId: event.userId,
    visitorId: origin.visitorId,
    now: input.now,
  })
  return verified.ok
}

async function prepareClientEvent(
  item: unknown,
  origin: PrepareClientOrigin,
  clock: ClientClock,
  device: PreparedEvent['device'],
  input: PrepareEventsInput,
): Promise<Outcome> {
  const parsed = clientEventSchema.safeParse(item)
  if (!parsed.success) return reject(eventRejectionReason(parsed.error))
  const event = parsed.data
  const base = await clientBase(event, origin, clock, device)
  if (base === null) return reject('timestamp_out_of_range')
  switch (event.type) {
    case 'session_start':
    case 'app_foreground':
    case 'app_background':
      return accept({ ...base, type: event.type })
    case 'page_view':
    case 'page_leave': {
      const page = hygienicPage(event.page, input.privacy)
      if (page === null) return reject('invalid_event')
      if (event.type === 'page_view') return accept({ ...base, type: event.type, page })
      const leave: PreparedEvent = { ...base, type: event.type, page, dwellMs: event.dwellMs }
      if (event.maxScrollPercent !== undefined) leave.maxScrollPercent = event.maxScrollPercent
      return accept(leave)
    }
    case 'screen_view':
      return accept({ ...base, type: event.type, screen: { name: hygienicScreenName(event.screen.name) } })
    case 'screen_leave':
      return accept({
        ...base,
        type: event.type,
        screen: { name: hygienicScreenName(event.screen.name) },
        dwellMs: event.dwellMs,
      })
    case 'custom': {
      const custom: PreparedEvent = { ...base, type: event.type, name: event.name }
      const cleaned = cleanEventProperties(event.properties ?? {}, input.privacy.pii)
      if (Object.keys(cleaned.properties).length > 0) custom.properties = cleaned.properties
      return accept(custom, cleaned.droppedPii ? ['pii_property'] : [])
    }
    case 'profile_set':
      return accept({
        ...base,
        type: event.type,
        profile: await pseudonymizeProfile(event.profile, input.keys, input.privacy.pii),
      })
    case 'user_link': {
      if (!(await proofAccepted(event, origin, input))) return reject('invalid_proof')
      const linked: PreparedEvent = {
        ...base,
        type: event.type,
        link: { userKey: await userKey(input.keys, event.userId) },
      }
      if (event.profile !== undefined) {
        linked.profile = await pseudonymizeProfile(event.profile, input.keys, input.privacy.pii)
      }
      return accept(linked)
    }
    case 'campaign_exposure':
    case 'campaign_impression':
    case 'campaign_click':
    case 'campaign_dismiss': {
      const decision = await verifiedDecision(event, origin.visitorId, input)
      if (decision === null || decision === undefined) return reject('invalid_token')
      return accept({ ...base, type: event.type, decision })
    }
    case 'push_open': {
      const campaignId = await verifiedPushOpen(event.token, origin, input)
      if (campaignId === null) return reject('invalid_token')
      return accept({ ...base, type: event.type, pushOpen: { campaignId } })
    }
  }
}

async function serverBase(event: ServerEvent, input: PrepareEventsInput): Promise<PreparedBase | null> {
  const occurredAt = parseTimestamp(event.timestamp)
  if (occurredAt === null || !inRange(occurredAt, input.now)) return null
  const base: PreparedBase = {
    id: event.id,
    timestamp: event.timestamp,
    occurredAt: formatTimestamp(occurredAt),
    receivedAt: formatTimestamp(input.now),
    platform: 'server',
    source: 'server',
    ringKey: await ringKey(event.id),
    subject:
      'visitorId' in event.subject
        ? { visitorId: event.subject.visitorId }
        : { userKey: await userKey(input.keys, event.subject.userId) },
  }
  if ('visitorId' in event.subject) base.visitorId = event.subject.visitorId
  return base
}

async function prepareServerEvent(item: unknown, input: PrepareEventsInput): Promise<Outcome> {
  const parsed = serverEventSchema.safeParse(item)
  if (!parsed.success) return reject(eventRejectionReason(parsed.error))
  const event = parsed.data
  const base = await serverBase(event, input)
  if (base === null) return reject('timestamp_out_of_range')
  switch (event.type) {
    case 'custom': {
      const custom: PreparedEvent = { ...base, type: event.type, name: event.name }
      const cleaned = cleanEventProperties(event.properties ?? {}, input.privacy.pii)
      if (Object.keys(cleaned.properties).length > 0) custom.properties = cleaned.properties
      return accept(custom, cleaned.droppedPii ? ['pii_property'] : [])
    }
    case 'profile_set':
      return accept({
        ...base,
        type: event.type,
        profile: await pseudonymizeProfile(event.profile, input.keys, input.privacy.pii),
      })
    case 'user_link': {
      const linked: PreparedEvent = {
        ...base,
        type: event.type,
        link: { userKey: await userKey(input.keys, event.userId) },
      }
      if (event.profile !== undefined) {
        linked.profile = await pseudonymizeProfile(event.profile, input.keys, input.privacy.pii)
      }
      return accept(linked)
    }
  }
}

function requireTrustedInput(input: PrepareEventsInput): void {
  if (!Number.isSafeInteger(input.now) || input.now < 0) throw new TypeError('now must be epoch milliseconds')
  if (!Array.isArray(input.events)) throw new TypeError('events must be an array')
  if (!ORIGIN_KINDS.includes(input.origin.kind))
    throw new TypeError('origin.kind must be "client" or "server"')
  if (!VERIFICATION_MODES.includes(input.identity.verification)) {
    throw new TypeError('identity.verification must be "required" or "unverified"')
  }
  const limit = input.origin.kind === 'server' ? MAX_SERVER_EVENTS : MAX_PUBLIC_EVENTS
  if (input.events.length > limit) throw new RangeError(`at most ${limit} events can be prepared at once`)
}

function clientClock(origin: PrepareClientOrigin, now: number): ClientClock {
  if (typeof origin.visitorId !== 'string' || !CLIENT_ID_PATTERN.test(origin.visitorId)) {
    throw new TypeError('origin.visitorId is not a visitor id')
  }
  if (!platformSchema.safeParse(origin.platform).success) {
    throw new TypeError('origin.platform is not a platform')
  }
  const clientTime = parseTimestamp(origin.clientTime)
  if (clientTime === null) throw new TypeError('origin.clientTime is not a timestamp')
  return { now, offset: now - clientTime }
}

function eventPreparer(input: PrepareEventsInput): (item: unknown) => Promise<Outcome> {
  const origin = input.origin
  if (origin.kind === 'server') return (item) => prepareServerEvent(item, input)
  const clock = clientClock(origin, input.now)
  const device = storedDevice(origin.device)
  return (item) => prepareClientEvent(item, origin, clock, device, input)
}

export async function prepareEvents(input: PrepareEventsInput): Promise<PrepareEventsResult> {
  requireTrustedInput(input)
  const prepare = eventPreparer(input)
  const result: PrepareEventsResult = { prepared: [], rejected: [], warnings: [] }
  for (const item of input.events) {
    const outcome = await prepare(item)
    if ('rejected' in outcome) {
      result.rejected.push({ id: issueId(item), reason: outcome.rejected })
      continue
    }
    result.prepared.push(outcome.prepared)
    for (const reason of outcome.warnings) result.warnings.push({ id: outcome.prepared.id, reason })
  }
  return result
}
