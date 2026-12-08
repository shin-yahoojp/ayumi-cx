import { gunzipSync } from 'node:zlib'
import { createIdentityProof, dayKey, formatTimestamp } from '@ayumi-cx/core'
import type {
  ArmCounters,
  Campaign,
  DecideResponse,
  Definition,
  IngestResult,
  Platform,
  Profile,
  StoredEvent,
  TransitionEffect,
} from '@ayumi-cx/core'
import type { SegmentRulesSnapshot } from '../../src/storage/campaigns.js'
import { PAUSE_EFFECTS, PUBLISH_EFFECTS, campaignOf, definitionOf, published } from '../storage/fixtures.js'
import { TEST_SECRET_VALUES } from './config.js'
import type { TestApplication, TestRequestOptions } from './test-application.js'

export const TEST_PAGE_URL = 'https://shop.example.com/products/tea'
export const TEST_ADDRESS = '203.0.113.10'

export type EventFields = Record<string, unknown>

export interface Reply<T> {
  readonly status: number
  readonly body: T
  readonly response: Response
}

export interface ErrorReply {
  error: { code: string; message: string; details?: { path: string; message: string }[]; requestId: string }
}

export interface VisitorOptions {
  platform?: Platform
  visitorId?: string
  sessionId?: string
  address?: string | null
  origin?: string | null
  clientVersion?: string
}

export interface ProofOptions {
  bound?: boolean
  secret?: string
  expiresInSeconds?: number
  environment?: string
}

export interface TestVisitor {
  readonly visitorId: string
  readonly platform: Platform
  sessionId: string
  previewCode: string | undefined
  event(type: string, fields?: EventFields): EventFields
  custom(name: string, properties?: Record<string, unknown>): EventFields
  sessionStart(): EventFields
  pageView(url?: string): EventFields
  screenView(name?: string): EventFields
  profileSet(profile: Record<string, unknown>): EventFields
  proof(userId: string, options?: ProofOptions): Promise<string>
  userLink(userId: string, fields?: EventFields): Promise<EventFields>
  unprovenLink(userId: string, fields?: EventFields): EventFields
  envelope(events: readonly unknown[], fields?: EventFields): EventFields
  post(path: string, fields: EventFields, options?: TestRequestOptions): Promise<Response>
  send(events: readonly unknown[], fields?: EventFields): Promise<Reply<IngestResult>>
  decide(events?: readonly unknown[], fields?: EventFields): Promise<Reply<DecideResponse>>
  profileId(): Promise<string>
  profile(): Promise<Profile | null>
  history(): Promise<StoredEvent[]>
}

let sequence = 0

function nextNumber(): number {
  sequence += 1
  return sequence
}

export function uniqueId(prefix = 'aaaaaaaa'): string {
  return `${prefix}-0000-4000-8000-${String(nextNumber()).padStart(12, '0')}`
}

export async function readJson<T>(response: Response): Promise<T> {
  const bytes = Buffer.from(await response.arrayBuffer())
  const plain = response.headers.get('content-encoding') === 'gzip' ? gunzipSync(bytes) : bytes
  return JSON.parse(plain.toString('utf8')) as T
}

export function createVisitor(test: TestApplication, options: VisitorOptions = {}): TestVisitor {
  const platform = options.platform ?? 'web'
  const visitorId = options.visitorId ?? uniqueId('bbbbbbbb')
  const address = options.address === undefined ? TEST_ADDRESS : options.address
  const client = test.client(platform, options.origin)
  const profiles = test.deps.repositories.profiles

  function nowText(): string {
    return formatTimestamp(test.clock.now())
  }

  async function reply<T>(response: Response): Promise<Reply<T>> {
    return { status: response.status, body: await readJson<T>(response), response }
  }

  const visitor: TestVisitor = {
    visitorId,
    platform,
    sessionId: options.sessionId ?? uniqueId('cccccccc'),
    previewCode: undefined,

    event(type, fields = {}): EventFields {
      return { id: uniqueId(), timestamp: nowText(), sessionId: visitor.sessionId, type, ...fields }
    },
    custom: (name, properties) =>
      visitor.event('custom', properties === undefined ? { name } : { name, properties }),
    sessionStart: () => visitor.event('session_start'),
    pageView: (url = TEST_PAGE_URL) => visitor.event('page_view', { page: { url } }),
    screenView: (name = 'Home') => visitor.event('screen_view', { screen: { name } }),
    profileSet: (profile) => visitor.event('profile_set', { profile }),

    proof(userId, proofOptions = {}): Promise<string> {
      return createIdentityProof(proofOptions.secret ?? TEST_SECRET_VALUES.identity, {
        environment: proofOptions.environment ?? test.config.env,
        userId,
        expiry: Math.floor(test.clock.now() / 1000) + (proofOptions.expiresInSeconds ?? 3600),
        ...(proofOptions.bound === true ? { binding: visitorId } : {}),
      })
    },
    async userLink(userId, fields = {}): Promise<EventFields> {
      return visitor.event('user_link', { userId, proof: await visitor.proof(userId), ...fields })
    },
    unprovenLink: (userId, fields = {}) => visitor.event('user_link', { userId, ...fields }),

    envelope(events, fields = {}): EventFields {
      return {
        visitorId,
        clientVersion: options.clientVersion ?? '1.0.0',
        clientTime: nowText(),
        events,
        ...(visitor.previewCode === undefined ? {} : { previewCode: visitor.previewCode }),
        ...fields,
      }
    },
    post(path, fields, requestOptions = {}): Promise<Response> {
      const bindings = address === null ? {} : { socketAddress: address }
      return client.post(path, fields, { bindings, ...requestOptions })
    },
    async send(events, fields = {}): Promise<Reply<IngestResult>> {
      return reply(await visitor.post('/v1/events', visitor.envelope(events, fields)))
    },
    async decide(events = [], fields = {}): Promise<Reply<DecideResponse>> {
      const location =
        platform === 'web'
          ? { kind: 'page', page: { url: TEST_PAGE_URL } }
          : { kind: 'screen', screen: { name: 'Home' } }
      const body = visitor.envelope(events, { sessionId: visitor.sessionId, location, ...fields })
      return reply(await visitor.post('/v1/decide', body))
    },

    async profileId(): Promise<string> {
      const record = await profiles.read(`v:${visitorId}`)
      return record?.value.kind === 'link' ? record.value.linkedTo : `v:${visitorId}`
    },
    async profile(): Promise<Profile | null> {
      const record = await profiles.read(await visitor.profileId())
      return record === null || record.value.kind === 'link' ? null : record.value
    },
    async history(): Promise<StoredEvent[]> {
      const page = await test.deps.repositories.events.history(`v:${visitorId}`, { limit: 200 })
      return page.items
    },
  }
  return visitor
}

export async function draftCampaign(
  test: TestApplication,
  index: number,
  definition: Partial<Definition> = {},
  changes: Partial<Campaign> = {},
): Promise<Campaign> {
  const campaign: Campaign = {
    ...campaignOf(index),
    sanitizer: await test.deps.sanitizerStamp(),
    definition: definitionOf(definition),
    ...changes,
  }
  await test.deps.repositories.campaigns.create(campaign)
  return campaign
}

export async function publishCampaign(
  test: TestApplication,
  index: number,
  definition: Partial<Definition> = {},
  changes: Partial<Campaign> = {},
  segments: SegmentRulesSnapshot = {},
): Promise<Campaign> {
  const campaigns = test.deps.repositories.campaigns
  const campaign = await draftCampaign(test, index, definition, changes)
  const loaded = await campaigns.get(campaign.id)
  if (loaded === null) throw new Error('the campaign was not stored')
  const next = { ...published(campaign), ...changes }
  const saved = await campaigns.commit(loaded, next, PUBLISH_EFFECTS, { segments })
  return saved.campaign
}

async function changeLiveStatus(
  test: TestApplication,
  campaignId: string,
  status: 'paused' | 'in_review',
): Promise<Campaign> {
  const campaigns = test.deps.repositories.campaigns
  const loaded = await campaigns.get(campaignId)
  if (loaded === null) throw new Error('the campaign does not exist')
  const effects: TransitionEffect[] =
    status === 'paused'
      ? PAUSE_EFFECTS
      : [{ type: 'set_live_status', status: 'in_review' }, { type: 'invalidate_decision_cache' }]
  const saved = await campaigns.commit(loaded, { ...loaded.campaign, status }, effects)
  return saved.campaign
}

export function pauseCampaign(test: TestApplication, campaignId: string): Promise<Campaign> {
  return changeLiveStatus(test, campaignId, 'paused')
}

export async function submitPausedCampaign(test: TestApplication, campaignId: string): Promise<Campaign> {
  await changeLiveStatus(test, campaignId, 'paused')
  return changeLiveStatus(test, campaignId, 'in_review')
}

export function today(test: TestApplication): string {
  return dayKey(test.clock.now(), test.config.timezone)
}

export async function dailyCounters(
  test: TestApplication,
  day = today(test),
): Promise<Record<string, number>> {
  const [entry] = await test.deps.repositories.statistics.daily(day, day)
  return entry?.fields ?? {}
}

export async function armTotals(
  test: TestApplication,
  campaignId: string,
  arm: string,
  revision = 1,
): Promise<Partial<ArmCounters>> {
  const totals = await test.deps.repositories.statistics.campaignTotals(campaignId, revision)
  return totals.find((entry) => entry.arm === arm)?.counters ?? {}
}

export async function warmUp(test: TestApplication, platform: Platform = 'web'): Promise<void> {
  const visitor = createVisitor(test, { platform })
  await visitor.send([visitor.sessionStart()])
  test.store.resetCalls()
}
