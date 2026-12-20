import { applyEvents } from '@ayumi-cx/core'
import type { CounterDelta, EventIssue, Platform, PreparedEvent, Profile, StoredEvent } from '@ayumi-cx/core'
import { ApiError } from '../../kernel/http/errors.js'
import { ConditionFailedError, TransientStoreError } from '../../kernel/ports/document-store.js'
import type { PutCondition } from '../../kernel/ports/document-store.js'
import { describeError } from '../../kernel/ports/logger.js'
import { StorageLimitError } from '../../storage/documents.js'
import type { LiveSet } from '../../storage/live-set.js'
import type { ResolvedProfile } from '../../storage/profiles.js'
import type { ModuleDeps } from '../deps.js'

export const MAX_COMMIT_ATTEMPTS = 5

export type IngestSubject = { readonly visitorId: string } | { readonly userKey: string }

export interface IngestInput {
  readonly subject: IngestSubject
  readonly events: readonly PreparedEvent[]
  readonly source: 'client' | 'server'
  readonly now: number
  readonly liveSet: LiveSet
  readonly beforeNewProfile?: () => void
  readonly installation?: { readonly platform: Platform; readonly clientVersion: string }
}

export interface IngestOutcome {
  readonly profileId: string
  readonly profile: Profile | null
  readonly stored: readonly StoredEvent[]
  readonly warnings: readonly EventIssue[]
}

export interface Ingestion {
  ingest(input: IngestInput): Promise<IngestOutcome>
}

interface Current {
  profileId: string
  profile: Profile | null
  version: number | null
}

interface Progress {
  current: Current | null
  readonly groups: { profileId: string; deltas: readonly CounterDelta[] }[]
  readonly stored: StoredEvent[]
  readonly warnings: EventIssue[]
  readonly charged: Set<string>
}

type IngestionDeps = Pick<ModuleDeps, 'config' | 'logger' | 'repositories'>

const USER_PREFIX = 'u:'
const VISITOR_PREFIX = 'v:'

function partitionOf(subject: IngestSubject): string {
  return 'visitorId' in subject ? VISITOR_PREFIX + subject.visitorId : USER_PREFIX + subject.userKey
}

function linkTarget(event: PreparedEvent | undefined): string | null {
  return event?.link === undefined ? null : USER_PREFIX + event.link.userKey
}

function pieceEnd(events: readonly PreparedEvent[], profileId: string): number {
  for (let index = 1; index < events.length; index += 1) {
    const target = linkTarget(events[index])
    if (target !== null && target !== profileId) return index
  }
  return events.length
}

function customNames(events: readonly StoredEvent[], registered: ReadonlySet<string>): string[] {
  const names = new Set<string>()
  for (const event of events) {
    if (event.type === 'custom' && event.name !== undefined && !registered.has(event.name))
      names.add(event.name)
  }
  return [...names]
}

export function createIngestion(deps: IngestionDeps): Ingestion {
  const { config, logger } = deps
  const { profiles, events, statistics, eventNames, feed, installation, exports } = deps.repositories

  function charge(input: IngestInput, progress: Progress, profileId: string): void {
    if (input.beforeNewProfile === undefined || progress.charged.has(profileId)) return
    input.beforeNewProfile()
    progress.charged.add(profileId)
  }

  function resolve(input: IngestInput): Promise<ResolvedProfile> {
    const live = input.liveSet.campaigns
    return 'visitorId' in input.subject
      ? profiles.resolveVisitor(input.subject.visitorId, { live })
      : profiles.resolveUser(input.subject.userKey)
  }

  async function link(input: IngestInput, progress: Progress, userKey: string): Promise<ResolvedProfile> {
    if (!('visitorId' in input.subject)) throw new TypeError('only a visitor can be linked to a user')
    if (input.beforeNewProfile !== undefined) {
      const target = await profiles.resolveUser(userKey)
      if (target.profile === null) charge(input, progress, target.profileId)
    }
    return profiles.link(input.subject.visitorId, userKey, { live: input.liveSet.campaigns })
  }

  async function resolveForPiece(
    input: IngestInput,
    progress: Progress,
    first: PreparedEvent | undefined,
  ): Promise<ResolvedProfile> {
    const resolved = await resolve(input)
    const target = linkTarget(first)
    if (first?.link === undefined || target === null || target === resolved.profileId) return resolved
    return link(input, progress, first.link.userKey)
  }

  async function processPiece(
    input: IngestInput,
    progress: Progress,
    resolved: ResolvedProfile,
    piece: readonly PreparedEvent[],
  ): Promise<void> {
    const result = applyEvents(resolved.profile, piece, {
      profileId: resolved.profileId,
      now: input.now,
      timezone: config.timezone,
      live: input.liveSet.campaigns,
      registeredEventNames: input.liveSet.registeredEventNames,
    })
    const created = resolved.profile === null && result.profile.recentEventIds.length > 0
    const changed = resolved.profile !== null && result.profile !== resolved.profile
    if (resolved.profile === null && (created || result.stored.length > 0)) {
      charge(input, progress, resolved.profileId)
    }
    const partition = partitionOf(input.subject)
    await events.store(partition, result.stored, await exports.bufferDocuments(partition, result.stored))
    let current: Current = { ...resolved }
    if (created || changed) {
      const condition: PutCondition =
        resolved.profile === null || resolved.version === null
          ? { ifAbsent: true }
          : { ifVersion: resolved.version }
      const version = await profiles.commit(result.profile, condition)
      current = { profileId: resolved.profileId, profile: result.profile, version }
      if (result.deltas.length > 0)
        progress.groups.push({ profileId: resolved.profileId, deltas: result.deltas })
    }
    progress.current = current
    progress.stored.push(...result.stored)
    progress.warnings.push(...result.warnings)
  }

  async function runPieces(input: IngestInput, progress: Progress): Promise<Current> {
    let remaining = input.events
    let conflicts = 0
    while (remaining.length > 0) {
      try {
        const resolved = await resolveForPiece(input, progress, remaining[0])
        const end = pieceEnd(remaining, resolved.profileId)
        await processPiece(input, progress, resolved, remaining.slice(0, end))
        remaining = remaining.slice(end)
        conflicts = 0
      } catch (error) {
        if (!(error instanceof ConditionFailedError)) throw error
        conflicts += 1
        if (conflicts >= MAX_COMMIT_ATTEMPTS) throw new ApiError('unavailable')
      }
    }
    return progress.current ?? { ...(await resolve(input)) }
  }

  async function incrementCounters(progress: Progress): Promise<void> {
    if (progress.groups.length === 0) return
    const outcome = await statistics.increment(progress.groups)
    if (outcome.failed > 0) {
      logger.warn('counters_incomplete', { documents: outcome.documents, failed: outcome.failed })
    }
  }

  async function bestEffort(step: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work()
    } catch (error) {
      if (!(error instanceof TransientStoreError) && !(error instanceof StorageLimitError)) throw error
      logger.warn('ingestion_step_skipped', { step, ...describeError(error) })
    }
  }

  async function afterCommit(input: IngestInput, progress: Progress): Promise<void> {
    await incrementCounters(progress)
    const names = customNames(progress.stored, input.liveSet.registeredEventNames)
    if (names.length > 0) {
      const source = input.source === 'server' ? 'server' : 'observed'
      await bestEffort('event_names', () => eventNames.register(names, source))
    }
    if (progress.stored.length > 0) await bestEffort('feed', () => feed.copy(progress.stored))
    const accepted = input.installation
    if (accepted !== undefined) {
      await bestEffort('installation', () =>
        installation.recordAccepted(accepted.platform, accepted.clientVersion),
      )
    }
  }

  return {
    async ingest(input): Promise<IngestOutcome> {
      const progress: Progress = { current: null, groups: [], stored: [], warnings: [], charged: new Set() }
      let current: Current
      try {
        current = await runPieces(input, progress)
      } catch (error) {
        // Pieces that were committed keep their counters: the idempotency ring skips them on the retry.
        await incrementCounters(progress).catch(() => undefined)
        throw error
      }
      await afterCommit(input, progress)
      return {
        profileId: current.profileId,
        profile: current.profile,
        stored: progress.stored,
        warnings: progress.warnings,
      }
    },
  }
}
