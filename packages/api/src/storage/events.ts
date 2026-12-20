import { parseTimestamp, storedEventSchema } from '@ayumi-cx/core'
import type { StoredEvent } from '@ayumi-cx/core'
import type { DocumentInput, DocumentKey, DocumentStore } from '../kernel/ports/document-store.js'
import { StoredDataError } from './documents.js'
import { StorageKeyError, expiry, keys } from './keys.js'
import type { RetentionConfig } from './keys.js'

export interface EventPage {
  readonly items: StoredEvent[]
  readonly cursor: string | null
}

export interface EventPageOptions {
  readonly limit: number
  readonly cursor?: string
}

export interface EraseOptions extends EventPageOptions {
  readonly select?: (event: StoredEvent) => boolean
}

export interface EraseOutcome {
  readonly erased: number
  readonly cursor: string | null
}

export interface EventsRepository {
  store(
    subject: string,
    events: readonly StoredEvent[],
    extra?: readonly DocumentInput<unknown>[],
  ): Promise<void>
  history(subject: string, page: EventPageOptions): Promise<EventPage>
  erase(subject: string, options: EraseOptions): Promise<EraseOutcome>
}

export interface EventsDependencies {
  readonly store: DocumentStore
  readonly retention: RetentionConfig
}

function timeOf(text: string, part: string): number {
  const ms = parseTimestamp(text)
  if (ms === null) throw new StorageKeyError(part)
  return ms
}

export function createEventsRepository(deps: EventsDependencies): EventsRepository {
  const { store, retention } = deps

  function document(subject: string, event: StoredEvent): DocumentInput<unknown> {
    const key = keys.event(subject, timeOf(event.timestamp, 'event timestamp'), event.id)
    return { ...key, data: event, expiresAt: expiry.event(timeOf(event.occurredAt, 'event time'), retention) }
  }

  return {
    async store(subject, events, extra = []): Promise<void> {
      if (events.length === 0) return
      await store.batchPut([...events.map((event) => document(subject, event)), ...extra])
    },

    async history(subject, page): Promise<EventPage> {
      const result = await store.query<unknown>(keys.events(subject).pk, {
        reverse: true,
        limit: page.limit,
        ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
      })
      const items = result.items.map((item) => {
        const parsed = storedEventSchema.safeParse(item.data)
        if (!parsed.success) throw new StoredDataError('event')
        return parsed.data
      })
      return { items, cursor: result.cursor }
    },

    async erase(subject, options): Promise<EraseOutcome> {
      const result = await store.query<unknown>(keys.events(subject).pk, {
        limit: options.limit,
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      })
      const select = options.select
      const doomed: DocumentKey[] = []
      for (const item of result.items) {
        const parsed = storedEventSchema.safeParse(item.data)
        // A document that cannot be read can never be shown as history, so erasure removes it as well.
        if (select === undefined || !parsed.success || select(parsed.data)) {
          doomed.push({ pk: item.pk, sk: item.sk })
        }
      }
      if (doomed.length > 0) await store.batchDelete(doomed)
      return { erased: doomed.length, cursor: result.cursor }
    },
  }
}
