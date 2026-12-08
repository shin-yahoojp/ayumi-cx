import { compileContent, referencedEventKeys, sanitizeContent } from '@ayumi-cx/core'
import type { CompiledContent, ContentPolicy, Definition, LiveCampaign, SanitizerInfo } from '@ayumi-cx/core'
import type { Clock } from '../kernel/ports/clock.js'
import { TransientStoreError } from '../kernel/ports/document-store.js'
import type { Logger } from '../kernel/ports/logger.js'
import { describeError } from '../kernel/ports/logger.js'
import type { CampaignsRepository, LiveRecord, LiveStatus } from './campaigns.js'
import { sameSanitizer } from './content-policy.js'
import type { EventNamesRepository } from './event-names.js'

export const LIVE_SET_REFRESH_MS = 30_000

export type CompiledVariants = ReadonlyMap<string, CompiledContent>

export interface LiveSet {
  readonly campaigns: readonly LiveCampaign[]
  readonly compiled: ReadonlyMap<string, CompiledVariants>
  readonly registeredEventNames: ReadonlySet<string>
  readonly referencedEventKeys: ReadonlySet<string>
  readonly resanitized: ReadonlySet<string>
  readonly loadedAt: number
}

export interface LiveSetCache {
  get(): Promise<LiveSet>
  invalidate(): void
}

export interface LiveSetDependencies {
  readonly campaigns: Pick<CampaignsRepository, 'liveEntries' | 'loadLive'>
  readonly eventNames: Pick<EventNamesRepository, 'list'>
  readonly clock: Clock
  readonly logger: Logger
  readonly policy: ContentPolicy
  readonly sanitizer: () => Promise<SanitizerInfo>
  readonly onRefresh?: () => Promise<void>
}

interface CachedCampaign {
  readonly seq: number
  readonly campaign: LiveCampaign
  readonly compiled: CompiledVariants
  readonly eventKeys: readonly string[]
  readonly resanitized: boolean
}

const LIVE_STATUSES: readonly string[] = ['published', 'paused', 'in_review']

function isLiveStatus(status: string): status is LiveStatus {
  return LIVE_STATUSES.includes(status)
}

function byPriority(left: LiveCampaign, right: LiveCampaign): number {
  const difference = right.definition.priority - left.definition.priority
  if (difference !== 0) return difference
  return left.campaignId < right.campaignId ? -1 : left.campaignId > right.campaignId ? 1 : 0
}

export function createLiveSetCache(deps: LiveSetDependencies): LiveSetCache {
  const { clock, logger, policy } = deps
  let cached = new Map<string, CachedCampaign>()
  let current: LiveSet | null = null
  let stale = true
  let generation = 0
  let appliedGeneration = 0
  let flight: { generation: number; result: Promise<LiveSet> } | null = null

  function resanitize(definition: Definition): Definition {
    const variants = definition.variants.map((variant) => {
      const clean = sanitizeContent({ html: variant.content.html, css: variant.content.css }, policy)
      return { ...variant, content: { ...variant.content, html: clean.html, css: clean.css } }
    })
    return { ...definition, variants }
  }

  function build(
    record: LiveRecord,
    status: LiveStatus,
    seq: number,
    sanitizer: SanitizerInfo,
  ): CachedCampaign {
    const outdated = !sameSanitizer(record.snapshot.sanitizer, sanitizer)
    const definition = outdated ? resanitize(record.snapshot.definition) : record.snapshot.definition
    const compiled = new Map<string, CompiledContent>()
    const required = new Set<string>()
    for (const variant of definition.variants) {
      const handle = compileContent(variant.content, policy)
      compiled.set(variant.id, handle)
      if (variant.enabled) for (const key of handle.requiredVariables) required.add(key)
    }
    const campaign: LiveCampaign = {
      campaignId: record.campaignId,
      name: record.name,
      status,
      live: record.live,
      definition,
      segments: record.snapshot.segments,
      requiredVariables: [...required].sort(),
    }
    const eventKeys = referencedEventKeys(definition, record.snapshot.segments)
    return { seq, campaign, compiled, eventKeys, resanitized: outdated }
  }

  async function loadOne(
    campaignId: string,
    seq: number,
    sanitizer: SanitizerInfo,
  ): Promise<CachedCampaign | null> {
    const known = cached.get(campaignId)
    if (known?.seq === seq) return known
    try {
      const record = await deps.campaigns.loadLive(campaignId)
      if (record === null || !isLiveStatus(record.status)) return null
      return build(record, record.status, seq, sanitizer)
    } catch (error) {
      if (error instanceof TransientStoreError) throw error
      logger.warn('live_campaign_skipped', describeError(error))
      return null
    }
  }

  async function refresh(startedAt: number, startGeneration: number): Promise<LiveSet> {
    const sanitizer = await deps.sanitizer()
    const [entries, names] = await Promise.all([
      deps.campaigns.liveEntries(),
      deps.eventNames.list(),
      deps.onRefresh?.(),
    ])
    const next = new Map<string, CachedCampaign>()
    for (const entry of entries) {
      const loaded = await loadOne(entry.campaignId, entry.seq, sanitizer)
      if (loaded !== null) next.set(entry.campaignId, loaded)
    }
    const eventKeys = new Set<string>()
    const resanitized = new Set<string>()
    const compiled = new Map<string, CompiledVariants>()
    for (const [campaignId, entry] of next) {
      compiled.set(campaignId, entry.compiled)
      for (const key of entry.eventKeys) eventKeys.add(key)
      if (entry.resanitized) resanitized.add(campaignId)
    }
    const liveSet: LiveSet = Object.freeze({
      campaigns: Object.freeze([...next.values()].map((entry) => entry.campaign).sort(byPriority)),
      compiled,
      registeredEventNames: new Set(names.map((name) => name.name)),
      referencedEventKeys: eventKeys,
      resanitized,
      loadedAt: startedAt,
    })
    if (startGeneration < appliedGeneration) return liveSet
    appliedGeneration = startGeneration
    cached = next
    current = liveSet
    if (generation === startGeneration) stale = false
    return liveSet
  }

  return {
    get(): Promise<LiveSet> {
      const now = clock.now()
      if (current !== null && !stale && now - current.loadedAt < LIVE_SET_REFRESH_MS) {
        return Promise.resolve(current)
      }
      if (flight?.generation === generation) return flight.result
      const started = { generation, result: refresh(now, generation) }
      flight = started
      const release = (): void => {
        if (flight === started) flight = null
      }
      started.result.then(release, release)
      return started.result
    },

    invalidate(): void {
      generation += 1
      stale = true
    },
  }
}
