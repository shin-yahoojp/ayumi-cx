import { storedEventSchema, visitorIdSchema } from '@ayumi-cx/core'
import type { DeviceRecord, StoredEvent } from '@ayumi-cx/core'
import { z } from 'zod'
import { ApiError } from '../../kernel/http/errors.js'
import { MAX_EXAMINED_DOCUMENTS } from '../../kernel/http/responses.js'
import { StoredDataError } from '../../storage/documents.js'
import type { ModuleDeps } from '../deps.js'

export const VISITOR_PREFIX = 'v:'
export const USER_PREFIX = 'u:'
export const DEVICE_PARTITIONS_PER_PAGE = 100
const KEY_SUCCESSOR = ' '

export interface HistorySource {
  readonly subject: string
  readonly select: (event: StoredEvent) => boolean
}

export interface HistoryPage {
  readonly items: StoredEvent[]
  readonly next: HistoryState | null
}

interface Position {
  readonly sk: string
  readonly pk: string
}

interface Examined extends Position {
  readonly event: StoredEvent
  readonly selected: boolean
}

const positionSchema = z.strictObject({
  sk: z.string().regex(/^[0-9]{13}#[\x21-\x7e]{1,256}$/),
  pk: z.string().regex(/^EVENT#[\x21-\x7e]{1,300}$/),
})

const groupStateSchema = z.strictObject({
  o: z.boolean(),
  a: visitorIdSchema.nullable(),
  z: visitorIdSchema.nullable(),
  p: positionSchema,
})

export const historyStateSchema = z.union([groupStateSchema, z.strictObject({ after: visitorIdSchema })])

export type HistoryState = z.infer<typeof historyStateSchema>

function compare(a: Position, b: Position): number {
  if (a.sk !== b.sk) return a.sk < b.sk ? -1 : 1
  if (a.pk !== b.pk) return a.pk < b.pk ? -1 : 1
  return 0
}

export function deviceSelector(profileId: string, device: DeviceRecord): (event: StoredEvent) => boolean {
  const anonymousId = VISITOR_PREFIX + device.visitorId
  if (!device.merged) return (event) => event.profileId === profileId
  return (event) => event.profileId === profileId || event.profileId === anonymousId
}

export function ownSelector(profileId: string): (event: StoredEvent) => boolean {
  return (event) => event.profileId === profileId
}

interface GroupBounds {
  readonly o: boolean
  readonly a: string | null
  readonly z: string | null
}

interface HistoryGroup {
  readonly sources: HistorySource[]
  readonly documents: number
  readonly bounds: GroupBounds
  readonly more: boolean | null
}

function sourcesOf(profileId: string, own: boolean, devices: DeviceRecord[]): HistorySource[] {
  const sources = devices.map((device) => ({
    subject: VISITOR_PREFIX + device.visitorId,
    select: deviceSelector(profileId, device),
  }))
  return own ? [{ subject: profileId, select: ownSelector(profileId) }, ...sources] : sources
}

async function continuedGroup(
  deps: ModuleDeps,
  profileId: string,
  state: z.infer<typeof groupStateSchema>,
): Promise<HistoryGroup> {
  const bounds = { o: state.o, a: state.a, z: state.z }
  if (state.a === null || state.z === null) {
    return { sources: sourcesOf(profileId, state.o, []), documents: 0, bounds, more: false }
  }
  const page = await deps.repositories.profiles.devices(profileId.slice(USER_PREFIX.length), {
    limit: DEVICE_PARTITIONS_PER_PAGE,
    from: state.a,
    through: state.z,
  })
  if (page.cursor !== null) throw new ApiError('version_conflict')
  return {
    sources: sourcesOf(profileId, state.o, page.items),
    documents: page.items.length,
    bounds,
    more: null,
  }
}

async function startedGroup(
  deps: ModuleDeps,
  profileId: string,
  after: string | null,
): Promise<HistoryGroup> {
  const own = after === null
  const page = await deps.repositories.profiles.devices(profileId.slice(USER_PREFIX.length), {
    limit: DEVICE_PARTITIONS_PER_PAGE,
    ...(after === null ? {} : { after }),
  })
  return {
    sources: sourcesOf(profileId, own, page.items),
    documents: page.items.length,
    bounds: { o: own, a: page.items.at(0)?.visitorId ?? null, z: page.items.at(-1)?.visitorId ?? null },
    more: page.cursor !== null,
  }
}

// §12.4: a page reads at most this many device partitions, so it stays inside MAX_EXAMINED_DOCUMENTS however many
// devices the profile has. The cursor keeps the first and last device of the group, so device records added or
// removed between pages cannot move a device into or out of a group that is being read.
async function historyGroup(
  deps: ModuleDeps,
  profileId: string,
  state: HistoryState | null,
): Promise<HistoryGroup> {
  if (!profileId.startsWith(USER_PREFIX)) {
    const bounds = { o: true, a: null, z: null }
    return { sources: sourcesOf(profileId, true, []), documents: 0, bounds, more: false }
  }
  if (state === null) return startedGroup(deps, profileId, null)
  if ('after' in state) return startedGroup(deps, profileId, state.after)
  return continuedGroup(deps, profileId, state)
}

async function examine(
  deps: ModuleDeps,
  source: HistorySource,
  before: Position | null,
  limit: number,
): Promise<{ items: Examined[]; exhausted: boolean }> {
  const pk = deps.keys.events(source.subject).pk
  const result = await deps.store.query<unknown>(pk, {
    reverse: true,
    limit: limit + 1,
    ...(before === null ? {} : { skTo: before.sk + KEY_SUCCESSOR }),
  })
  const items: Examined[] = []
  for (const item of result.items) {
    const position = { sk: item.sk, pk: item.pk }
    if (before !== null && compare(position, before) >= 0) continue
    const parsed = storedEventSchema.safeParse(item.data)
    if (!parsed.success) throw new StoredDataError('event')
    items.push({ ...position, event: parsed.data, selected: source.select(parsed.data) })
  }
  return { items, exhausted: result.cursor === null }
}

function perSourceLimit(group: HistoryGroup, limit: number): number {
  const share = Math.floor((MAX_EXAMINED_DOCUMENTS - group.documents) / group.sources.length) - 1
  return Math.max(1, Math.min(limit, share))
}

async function afterGroup(
  deps: ModuleDeps,
  profileId: string,
  group: HistoryGroup,
): Promise<HistoryState | null> {
  const last = group.bounds.z
  if (last === null || group.more === false) return null
  if (group.more === null) {
    const next = await deps.repositories.profiles.devices(profileId.slice(USER_PREFIX.length), {
      limit: 1,
      after: last,
    })
    if (next.items.length === 0) return null
  }
  return { after: last }
}

function within(group: HistoryGroup, item: Position): HistoryState {
  return { ...group.bounds, p: position(item) }
}

export async function readHistory(
  deps: ModuleDeps,
  profileId: string,
  options: { limit: number; state: HistoryState | null },
): Promise<HistoryPage> {
  const before = options.state !== null && 'p' in options.state ? options.state.p : null
  const group = await historyGroup(deps, profileId, options.state)
  if (group.sources.length === 0) return { items: [], next: await afterGroup(deps, profileId, group) }
  const perSource = perSourceLimit(group, options.limit)
  let frontier: Position | null = null
  const examined: Examined[] = []
  for (const source of group.sources) {
    const result = await examine(deps, source, before, perSource)
    examined.push(...result.items)
    const last = result.items.at(-1)
    if (!result.exhausted && last !== undefined && (frontier === null || compare(last, frontier) > 0)) {
      frontier = last
    }
  }
  const complete = examined
    .filter((item) => frontier === null || compare(item, frontier) >= 0)
    .sort((a, b) => compare(b, a))
  const selected = complete.filter((item) => item.selected)
  const items = selected.slice(0, options.limit)
  const events = items.map((item) => item.event)
  const lastItem = items.at(-1)
  if (selected.length > options.limit && lastItem !== undefined)
    return { items: events, next: within(group, lastItem) }
  if (frontier !== null) return { items: events, next: within(group, frontier) }
  return { items: events, next: await afterGroup(deps, profileId, group) }
}

function position(item: Position): Position {
  return { sk: item.sk, pk: item.pk }
}
