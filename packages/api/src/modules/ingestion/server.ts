import {
  MAX_SERVER_EVENTS_PER_SUBJECT,
  exceedsSubjectLimit,
  serverEventSchema,
  serverEventsRequestSchema,
} from '@ayumi-cx/core'
import type { EventIssue, IngestResult, PreparedEvent, ServerEvent } from '@ayumi-cx/core'
import { getApiKey, getClientAddress } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { validationFailed } from '../../kernel/http/errors.js'
import { json, parseBody } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { requireApiKey } from '../../kernel/security/access.js'
import type { ModuleDeps } from '../deps.js'
import type { IngestSubject, Ingestion } from './ingest.js'
import type { IngestionLimits } from './limits.js'
import type { Preparer } from './prepare.js'

export interface ServerParts {
  readonly ingestion: Ingestion
  readonly limits: IngestionLimits
  readonly preparer: Preparer
}

interface SubjectGroup {
  readonly subject: IngestSubject
  readonly events: PreparedEvent[]
}

const SUBJECT_LIMIT_MESSAGE = 'holds more than 50 events for one subject'
const PROFILE_LIMIT_MESSAGE = 'holds more than 50 events for subjects of one profile'

function subjectOf(event: PreparedEvent): { key: string; subject: IngestSubject } {
  return 'visitorId' in event.subject
    ? { key: `v:${event.subject.visitorId}`, subject: { visitorId: event.subject.visitorId } }
    : { key: `u:${event.subject.userKey}`, subject: { userKey: event.subject.userKey } }
}

function groupBySubject(prepared: readonly PreparedEvent[]): SubjectGroup[] {
  const groups = new Map<string, SubjectGroup>()
  for (const event of prepared) {
    const { key, subject } = subjectOf(event)
    const group = groups.get(key)
    if (group === undefined) groups.set(key, { subject, events: [event] })
    else group.events.push(event)
  }
  return [...groups.values()]
}

function addTo(counts: Map<string, number>, profileId: string, events: number): void {
  counts.set(profileId, (counts.get(profileId) ?? 0) + events)
}

function exceedsProfileLimit(counts: ReadonlyMap<string, number>): boolean {
  for (const count of counts.values()) if (count > MAX_SERVER_EVENTS_PER_SUBJECT) return true
  return false
}

function assertSubjectLimit(events: readonly unknown[]): void {
  const valid: ServerEvent[] = []
  for (const event of events) {
    const parsed = serverEventSchema.safeParse(event)
    if (parsed.success) valid.push(parsed.data)
  }
  if (exceedsSubjectLimit(valid)) throw validationFailed('events', SUBJECT_LIMIT_MESSAGE)
}

export function createServerRoutes(deps: ModuleDeps, parts: ServerParts): RouteDefinition[] {
  const { clock } = deps
  const { ingestion, limits, preparer } = parts

  function limitAddress(c: ApiContext): void {
    limits.takeAddressRequest(getClientAddress(c).limiterKey)
  }

  async function storedLinkOf(visitorId: string): Promise<string | null> {
    const stored = await deps.repositories.profiles.read(`v:${visitorId}`)
    return stored?.value.kind === 'link' ? stored.value.linkedTo : null
  }

  async function profilesTouched(group: SubjectGroup): Promise<Set<string>> {
    if (!('visitorId' in group.subject)) return new Set([`u:${group.subject.userKey}`])
    const touched = new Set([`v:${group.subject.visitorId}`])
    for (const event of group.events) if (event.link !== undefined) touched.add(`u:${event.link.userKey}`)
    const linkedTo = await storedLinkOf(group.subject.visitorId)
    if (linkedTo !== null) touched.add(linkedTo)
    return touched
  }

  // §12.3: subjects that can resolve to one profile share the limit, so a retry stays inside its idempotency ring.
  async function assertProfileLimit(groups: readonly SubjectGroup[]): Promise<void> {
    const counts = new Map<string, number>()
    for (const group of groups) {
      for (const profileId of await profilesTouched(group)) addTo(counts, profileId, group.events.length)
    }
    if (exceedsProfileLimit(counts)) throw validationFailed('events', PROFILE_LIMIT_MESSAGE)
  }

  async function events(c: ApiContext): Promise<Response> {
    limits.takeServerRequest(getApiKey(c).keyId)
    const request = parseBody(c, serverEventsRequestSchema)
    assertSubjectLimit(request.events)
    const now = clock.now()
    const prepared = await preparer.server(request.events, now)
    const groups = groupBySubject(prepared.prepared)
    if (groups.some((group) => group.events.length > MAX_SERVER_EVENTS_PER_SUBJECT)) {
      throw validationFailed('events', SUBJECT_LIMIT_MESSAGE)
    }
    await assertProfileLimit(groups)
    const liveSet = await deps.liveSet.get()
    const warnings: EventIssue[] = [...prepared.warnings]
    for (const group of groups) {
      const outcome = await ingestion.ingest({
        subject: group.subject,
        events: group.events,
        source: 'server',
        now,
        liveSet,
      })
      warnings.push(...outcome.warnings)
    }
    const result: IngestResult = {
      accepted: prepared.prepared.length,
      rejected: prepared.rejected,
      warnings,
    }
    return json(c, result)
  }

  return [
    {
      method: 'POST',
      path: '/v1/server/events',
      access: requireApiKey('events:write'),
      body: 'json',
      before: limitAddress,
      handler: events,
    },
  ]
}
