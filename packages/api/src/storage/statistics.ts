import { DAY_KEY_PATTERN, FORBIDDEN_KEYS, fnv1a32 } from '@ayumi-cx/core'
import type { ArmCounters, CounterDelta } from '@ayumi-cx/core'
import { TransientStoreError } from '../kernel/ports/document-store.js'
import type { DocumentKey, DocumentStore } from '../kernel/ports/document-store.js'
import { nullMap, queryAll } from './documents.js'
import { MAX_COUNTER_SHARDS, keys, prefixRange } from './keys.js'
import type { KeyRange } from './keys.js'

export interface CounterGroup {
  readonly profileId: string
  readonly deltas: readonly CounterDelta[]
}

export interface IncrementOutcome {
  readonly documents: number
  readonly failed: number
}

export interface DailyCounters {
  readonly day: string
  readonly fields: Record<string, number>
}

export interface ArmTotals {
  readonly arm: string
  readonly counters: Partial<ArmCounters>
}

export interface ArmDay extends ArmTotals {
  readonly day: string
}

export interface StatisticsRepository {
  increment(groups: readonly CounterGroup[]): Promise<IncrementOutcome>
  daily(fromDay: string, toDay: string): Promise<DailyCounters[]>
  campaignTotals(campaignId: string, revision: number): Promise<ArmTotals[]>
  campaignDaily(campaignId: string, revision: number, fromDay: string, toDay: string): Promise<ArmDay[]>
}

export interface StatisticsDependencies {
  readonly store: DocumentStore
  readonly shards: number
}

export const MAX_COUNTER_RANGE_MONTHS = 36

interface PendingIncrement {
  readonly key: DocumentKey
  readonly fields: Record<string, number>
}

export function shardOf(profileId: string, shards: number): number {
  return fnv1a32(profileId) % shards
}

function addFields(
  target: Record<string, number>,
  fields: Readonly<Record<string, number | undefined>>,
): void {
  for (const name of Object.keys(fields)) {
    const value = fields[name]
    if (typeof value !== 'number' || !Number.isFinite(value) || FORBIDDEN_KEYS.includes(name)) continue
    target[name] = (target[name] ?? 0) + value
  }
}

function requireDayRange(fromDay: string, toDay: string): void {
  if (!DAY_KEY_PATTERN.test(fromDay) || !DAY_KEY_PATTERN.test(toDay) || fromDay > toDay) {
    throw new RangeError('the day range is not valid')
  }
}

function monthsBetween(fromDay: string, toDay: string): string[] {
  const months: string[] = []
  let year = Number(fromDay.slice(0, 4))
  let month = Number(fromDay.slice(4, 6))
  const last = toDay.slice(0, 6)
  for (;;) {
    const current = String(year).padStart(4, '0') + String(month).padStart(2, '0')
    if (current > last) return months
    if (months.length >= MAX_COUNTER_RANGE_MONTHS) throw new RangeError('the day range is too long')
    months.push(current)
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }
}

export function createStatisticsRepository(deps: StatisticsDependencies): StatisticsRepository {
  const { store, shards } = deps
  if (!Number.isInteger(shards) || shards < 1 || shards > MAX_COUNTER_SHARDS) {
    throw new RangeError('the number of counter shards must be an integer from 1 to 256')
  }

  function coalesce(groups: readonly CounterGroup[]): PendingIncrement[] {
    const pending = new Map<string, PendingIncrement>()
    function add(key: DocumentKey, fields: Readonly<Record<string, number | undefined>>): void {
      const id = `${key.pk}\n${key.sk}`
      let entry = pending.get(id)
      if (entry === undefined) {
        entry = { key, fields: nullMap<number>() }
        pending.set(id, entry)
      }
      addFields(entry.fields, fields)
    }
    for (const group of groups) {
      const shard = shardOf(group.profileId, shards)
      for (const delta of group.deltas) {
        if (delta.kind === 'daily') {
          add(keys.dailyCounters(delta.day, shard), delta.fields)
          continue
        }
        if (delta.kind === 'push_open') {
          add(keys.pushOpens(delta.pushCampaignId, delta.day, shard), { [delta.platform]: 1 })
          continue
        }
        const { campaignId, revision, arm, day } = delta
        add(keys.campaignDayCounters(campaignId, revision, day, arm, shard), delta.fields)
        add(keys.campaignRevisionCounters(campaignId, revision, arm, shard), delta.fields)
      }
    }
    return [...pending.values()].filter((entry) => Object.keys(entry.fields).length > 0)
  }

  async function sumRange(
    range: KeyRange,
    groupOf: (sk: string) => string | null,
  ): Promise<Map<string, Record<string, number>>> {
    const sums = new Map<string, Record<string, number>>()
    for (const item of await queryAll(store, range)) {
      const group = groupOf(item.sk)
      if (group === null || typeof item.data !== 'object' || item.data === null) continue
      let fields = sums.get(group)
      if (fields === undefined) {
        fields = nullMap<number>()
        sums.set(group, fields)
      }
      addFields(fields, item.data as Record<string, number | undefined>)
    }
    return sums
  }

  return {
    async increment(groups): Promise<IncrementOutcome> {
      const pending = coalesce(groups)
      const results = await Promise.allSettled(
        pending.map((entry) => store.increment(entry.key.pk, entry.key.sk, entry.fields)),
      )
      let failed = 0
      for (const result of results) {
        if (result.status === 'fulfilled') continue
        if (!(result.reason instanceof TransientStoreError)) throw result.reason
        failed += 1
      }
      return { documents: pending.length, failed }
    },

    async daily(fromDay, toDay): Promise<DailyCounters[]> {
      requireDayRange(fromDay, toDay)
      const days: DailyCounters[] = []
      for (const month of monthsBetween(fromDay, toDay)) {
        const sums = await sumRange(keys.dailyCountersOfMonth(month), (sk) => {
          const day = month + sk.slice(0, 2)
          return sk.charAt(2) === '#' && day >= fromDay && day <= toDay ? day : null
        })
        for (const [day, fields] of sums) days.push({ day, fields })
      }
      return days.sort((left, right) => (left.day < right.day ? -1 : 1))
    },

    async campaignTotals(campaignId, revision): Promise<ArmTotals[]> {
      const range = keys.campaignRevisionCountersOfRevision(campaignId, revision)
      const sums = await sumRange(range, (sk) => sk.split('#')[2] ?? null)
      return [...sums].map(([arm, counters]) => ({ arm, counters }))
    },

    async campaignDaily(campaignId, revision, fromDay, toDay): Promise<ArmDay[]> {
      requireDayRange(fromDay, toDay)
      const whole = keys.campaignDayCountersOfRevision(campaignId, revision)
      const prefix = whole.skFrom ?? ''
      const range: KeyRange = {
        pk: whole.pk,
        skFrom: `${prefix}${fromDay}#`,
        skTo: prefixRange(whole.pk, `${prefix}${toDay}#`).skTo ?? '',
      }
      const sums = await sumRange(range, (sk) => {
        const parts = sk.split('#')
        return parts.length === 5 ? `${parts[2] ?? ''}#${parts[3] ?? ''}` : null
      })
      return [...sums]
        .map(([group, counters]) => {
          const [day = '', arm = ''] = group.split('#')
          return { day, arm, counters }
        })
        .sort((left, right) => (left.day === right.day ? 0 : left.day < right.day ? -1 : 1))
    },
  }
}
