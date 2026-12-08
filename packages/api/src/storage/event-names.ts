import { MAX_EVENT_NAMES, dayKey, eventNameSchema, formatTimestamp, parseTimestamp } from '@ayumi-cx/core'
import type { EventName, EventNameSource } from '@ayumi-cx/core'
import type { Clock } from '../kernel/ports/clock.js'
import type { DocumentStore, StoredDocument } from '../kernel/ports/document-store.js'
import { StorageLimitError, ignoreConflict, queryAll } from './documents.js'
import { keys } from './keys.js'

export const MAX_OBSERVED_NAMES_PER_DAY = 20
export const MAX_OBSERVED_NAMES = 300
export const OBSERVED_RECHECK_MS = 30_000

export interface RegistrationOutcome {
  readonly registered: string[]
  readonly promoted: string[]
  readonly evicted: string[]
  readonly refused: string[]
}

export interface EventNamesRepository {
  list(): Promise<EventName[]>
  register(names: readonly string[], source: EventNameSource): Promise<RegistrationOutcome>
  remove(name: string): Promise<void>
}

export interface EventNamesDependencies {
  readonly store: DocumentStore
  readonly clock: Clock
  readonly timezone: string
  readonly onChange?: () => void
}

interface Entry {
  readonly name: EventName
  readonly version: number
}

function toEntry(doc: StoredDocument<unknown>): Entry | null {
  const parsed = eventNameSchema.safeParse(doc.data)
  return parsed.success && parsed.data.name === doc.sk ? { name: parsed.data, version: doc.version } : null
}

export function createEventNamesRepository(deps: EventNamesDependencies): EventNamesRepository {
  const { store, clock } = deps
  let observedClosedUntil = 0

  async function entries(): Promise<Map<string, Entry>> {
    const found = new Map<string, Entry>()
    for (const doc of await queryAll(store, keys.eventNames())) {
      const entry = toEntry(doc)
      if (entry !== null) found.set(entry.name.name, entry)
    }
    return found
  }

  function observedToday(registry: Map<string, Entry>, today: string): number {
    let count = 0
    for (const entry of registry.values()) {
      const seenAt = parseTimestamp(entry.name.firstSeenAt)
      if (entry.name.source === 'observed' && seenAt !== null && dayKey(seenAt, deps.timezone) === today) {
        count += 1
      }
    }
    return count
  }

  function oldestObserved(registry: Map<string, Entry>): Entry | null {
    let oldest: Entry | null = null
    for (const entry of registry.values()) {
      if (entry.name.source !== 'observed') continue
      if (oldest === null || entry.name.firstSeenAt < oldest.name.firstSeenAt) oldest = entry
    }
    return oldest
  }

  async function add(registry: Map<string, Entry>, name: string, source: EventNameSource): Promise<boolean> {
    const record: EventName = { name, source, firstSeenAt: formatTimestamp(clock.now()) }
    const added = await ignoreConflict(() =>
      store.put({ ...keys.eventName(name), data: record }, { ifAbsent: true }),
    )
    if (added) registry.set(name, { name: record, version: 1 })
    return added
  }

  async function registerObserved(
    registry: Map<string, Entry>,
    names: readonly string[],
    outcome: RegistrationOutcome,
  ): Promise<void> {
    const today = dayKey(clock.now(), deps.timezone)
    let total = [...registry.values()].filter((entry) => entry.name.source === 'observed').length
    let daily = observedToday(registry, today)
    for (const name of names) {
      if (registry.has(name)) continue
      const full =
        registry.size >= MAX_EVENT_NAMES || total >= MAX_OBSERVED_NAMES || daily >= MAX_OBSERVED_NAMES_PER_DAY
      if (full) {
        observedClosedUntil = clock.now() + OBSERVED_RECHECK_MS
        outcome.refused.push(name)
        continue
      }
      if (!(await add(registry, name, 'observed'))) continue
      outcome.registered.push(name)
      total += 1
      daily += 1
    }
  }

  async function promote(
    registry: Map<string, Entry>,
    entry: Entry,
    outcome: RegistrationOutcome,
  ): Promise<void> {
    const record: EventName = { ...entry.name, source: 'referenced' }
    const key = keys.eventName(record.name)
    const done = await ignoreConflict(() => store.put({ ...key, data: record }, { ifVersion: entry.version }))
    if (!done) return
    registry.set(record.name, { name: record, version: entry.version + 1 })
    outcome.promoted.push(record.name)
  }

  async function makeRoom(registry: Map<string, Entry>, outcome: RegistrationOutcome): Promise<boolean> {
    while (registry.size >= MAX_EVENT_NAMES) {
      const victim = oldestObserved(registry)
      if (victim === null) return false
      const key = keys.eventName(victim.name.name)
      await ignoreConflict(() => store.delete(key.pk, key.sk, { ifVersion: victim.version }))
      registry.delete(victim.name.name)
      outcome.evicted.push(victim.name.name)
    }
    return true
  }

  async function registerTrusted(
    registry: Map<string, Entry>,
    names: readonly string[],
    source: 'referenced' | 'server',
    outcome: RegistrationOutcome,
  ): Promise<void> {
    for (const name of names) {
      const existing = registry.get(name)
      if (existing !== undefined) {
        if (source === 'referenced' && existing.name.source !== 'referenced') {
          await promote(registry, existing, outcome)
        }
        continue
      }
      if (!(await makeRoom(registry, outcome))) {
        if (source === 'referenced') throw new StorageLimitError('event_names')
        outcome.refused.push(name)
        continue
      }
      if (await add(registry, name, source)) outcome.registered.push(name)
    }
  }

  return {
    async list(): Promise<EventName[]> {
      return [...(await entries()).values()].map((entry) => entry.name)
    },

    async register(names, source): Promise<RegistrationOutcome> {
      const outcome: RegistrationOutcome = { registered: [], promoted: [], evicted: [], refused: [] }
      const distinct = [...new Set(names)]
      if (distinct.length === 0) return outcome
      if (source === 'observed' && clock.now() < observedClosedUntil) {
        outcome.refused.push(...distinct)
        return outcome
      }
      const registry = await entries()
      if (source === 'observed') await registerObserved(registry, distinct, outcome)
      else await registerTrusted(registry, distinct, source, outcome)
      const changed = outcome.registered.length + outcome.promoted.length + outcome.evicted.length > 0
      if (changed) deps.onChange?.()
      return outcome
    },

    async remove(name): Promise<void> {
      const key = keys.eventName(name)
      await store.delete(key.pk, key.sk)
      deps.onChange?.()
    },
  }
}
