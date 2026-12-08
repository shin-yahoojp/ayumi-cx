import { parseTimestamp, storedEventSchema } from '@ayumi-cx/core'
import type { StoredEvent } from '@ayumi-cx/core'
import { z } from 'zod'
import type { Clock } from '../kernel/ports/clock.js'
import { InvalidCursorError } from '../kernel/ports/document-store.js'
import type { DocumentInput, DocumentStore } from '../kernel/ports/document-store.js'
import { createRateLimiter } from '../kernel/security/rate-limiter.js'
import type { EventPage } from './events.js'
import { FEED_TTL_MS, expiry, feedHourStarts, feedSortFloor, keys } from './keys.js'

export const FEED_WATCH_MS = 10 * 60 * 1000
export const FEED_EVENTS_PER_SECOND = 5
export const FEED_BURST = 20
export const FEED_MAX_EXAMINED = 2000

export interface FeedListOptions {
  readonly limit: number
  readonly cursor?: string
  readonly type?: string
  readonly name?: string
}

export interface LiveFeedRepository {
  watch(): Promise<{ untilMs: number }>
  refresh(): Promise<void>
  isWatched(): boolean
  copy(events: readonly StoredEvent[]): Promise<number>
  list(options: FeedListOptions): Promise<EventPage>
}

export interface LiveFeedDependencies {
  readonly store: DocumentStore
  readonly clock: Clock
  readonly enabled: boolean
}

const watchSchema = z.strictObject({ until: z.int().min(0) })
const CURSOR_PATTERN = /^f1\.([0-9]{1,13})\.(c1\.[A-Za-z0-9_-]{1,1024})?$/
const BUDGET_KEY = 'feed'

function parseCursor(cursor: string, hours: readonly number[]): { hour: number; inner: string | undefined } {
  const match = CURSOR_PATTERN.exec(cursor)
  const hour = match === null ? Number.NaN : Number(match[1])
  if (match === null || !hours.includes(hour)) throw new InvalidCursorError()
  return { hour, inner: match[2] }
}

function matches(event: StoredEvent, options: FeedListOptions): boolean {
  if (options.type !== undefined && event.type !== options.type) return false
  return options.name === undefined || event.name === options.name
}

export function createLiveFeedRepository(deps: LiveFeedDependencies): LiveFeedRepository {
  const { store, clock } = deps
  const budget = createRateLimiter({
    clock,
    burst: FEED_BURST,
    refillPerSecond: FEED_EVENTS_PER_SECOND,
    maxKeys: 1,
  })
  let watchedUntil = 0

  function document(event: StoredEvent): DocumentInput<unknown> | null {
    const receivedAt = parseTimestamp(event.receivedAt)
    if (receivedAt === null) return null
    return { ...keys.feedEntry(receivedAt, event.id), data: event, expiresAt: expiry.feedEntry(receivedAt) }
  }

  return {
    async watch(): Promise<{ untilMs: number }> {
      const untilMs = clock.now() + FEED_WATCH_MS
      await store.put({ ...keys.feedWatch(), data: { until: untilMs } })
      watchedUntil = Math.max(watchedUntil, untilMs)
      return { untilMs }
    },

    async refresh(): Promise<void> {
      if (!deps.enabled) return
      const key = keys.feedWatch()
      const doc = await store.get<unknown>(key.pk, key.sk)
      const parsed = doc === null ? null : watchSchema.safeParse(doc.data)
      watchedUntil = parsed?.success === true ? parsed.data.until : 0
    },

    isWatched: () => deps.enabled && clock.now() < watchedUntil,

    async copy(events): Promise<number> {
      if (!deps.enabled || clock.now() >= watchedUntil) return 0
      const docs: DocumentInput<unknown>[] = []
      for (const event of events) {
        const doc = document(event)
        if (doc === null) continue
        if (!budget.take(BUDGET_KEY).allowed) break
        docs.push(doc)
      }
      if (docs.length > 0) await store.batchPut(docs)
      return docs.length
    },

    async list(options): Promise<EventPage> {
      const now = clock.now()
      const from = now - FEED_TTL_MS
      const hours = feedHourStarts(from, now)
      const start = options.cursor === undefined ? undefined : parseCursor(options.cursor, hours)
      const first = start === undefined ? 0 : hours.indexOf(start.hour)
      const lowest = feedSortFloor(Math.max(from, 0))
      const items: StoredEvent[] = []
      let examined = 0
      for (let index = first; index < hours.length; index += 1) {
        const hour = hours[index] ?? 0
        let inner = index === first ? start?.inner : undefined
        for (;;) {
          const result = await store.query<unknown>(keys.feedHour(hour).pk, {
            reverse: true,
            skFrom: lowest,
            limit: options.limit - items.length,
            ...(inner === undefined ? {} : { cursor: inner }),
          })
          examined += result.items.length
          for (const item of result.items) {
            const event = storedEventSchema.safeParse(item.data)
            if (event.success && matches(event.data, options)) items.push(event.data)
          }
          const next = hours[index + 1]
          const resume =
            result.cursor !== null
              ? `f1.${String(hour)}.${result.cursor}`
              : next === undefined
                ? null
                : `f1.${String(next)}.`
          if (resume === null) return { items, cursor: null }
          if (items.length >= options.limit || examined >= FEED_MAX_EXAMINED) return { items, cursor: resume }
          if (result.cursor === null) break
          inner = result.cursor
        }
      }
      return { items, cursor: null }
    },
  }
}
