import {
  type EventCounter,
  type LiveCampaign,
  MAX_COUNTER_DAYS,
  MAX_EVENT_WINDOW_DAYS,
  MAX_PROFILE_COUNTERS,
  createSafeMap,
} from '../model/index.js'
import { dayNumber } from '../rules/days.js'
import { referencedEventKeys } from '../rules/index.js'
import { removeKey } from './profile.js'

export const COUNTER_WINDOW_DAYS = MAX_EVENT_WINDOW_DAYS

export type Counters = Record<string, EventCounter>

export function countEvent(counters: Counters, key: string, day: string): void {
  const counter = Object.hasOwn(counters, key) ? counters[key] : undefined
  if (counter === undefined) {
    const days = createSafeMap<number>()
    days[day] = 1
    counters[key] = { total: 1, days, lastDay: day }
    return
  }
  counter.total += 1
  counter.days[day] = (Object.hasOwn(counter.days, day) ? (counter.days[day] ?? 0) : 0) + 1
  if (day > counter.lastDay) counter.lastDay = day
}

function pruneDays(counter: EventCounter, oldestKept: number): void {
  const kept: string[] = []
  for (const day of Object.keys(counter.days)) {
    const number = dayNumber(day)
    if (number === null || number < oldestKept) removeKey(counter.days, day)
    else kept.push(day)
  }
  if (kept.length <= MAX_COUNTER_DAYS) return
  kept.sort()
  for (const day of kept.slice(0, kept.length - MAX_COUNTER_DAYS)) removeKey(counter.days, day)
}

export function windowStart(today: string): number {
  const number = dayNumber(today)
  if (number === null) throw new TypeError('today must be a calendar day')
  return number - COUNTER_WINDOW_DAYS + 1
}

export function pruneCounters(counters: Counters, oldestKept: number): void {
  for (const key of Object.keys(counters)) {
    const counter = counters[key]
    if (counter !== undefined) pruneDays(counter, oldestKept)
  }
}

export function newestDay(counters: Counters): string | null {
  let newest: string | null = null
  for (const key of Object.keys(counters)) {
    const lastDay = counters[key]?.lastDay
    if (lastDay !== undefined && (newest === null || lastDay > newest)) newest = lastDay
  }
  return newest
}

export function liveEventKeys(live: readonly LiveCampaign[]): Set<string> {
  const keys = new Set<string>()
  for (const campaign of live) {
    for (const key of referencedEventKeys(campaign.definition, campaign.segments)) keys.add(key)
  }
  return keys
}

function evictionOrder(counters: Counters, a: string, b: string): number {
  const first = counters[a]
  const second = counters[b]
  if (first === undefined || second === undefined) return 0
  if (first.lastDay !== second.lastDay) return first.lastDay < second.lastDay ? -1 : 1
  if (first.total !== second.total) return first.total - second.total
  return a < b ? -1 : a > b ? 1 : 0
}

function oldest(counters: Counters, keys: readonly string[]): string | undefined {
  return [...keys].sort((a, b) => evictionOrder(counters, a, b))[0]
}

// A counter the live set reads is never evicted while anything else is left; then a key added by this write gives way.
function evictionVictim(
  counters: Counters,
  keys: readonly string[],
  protectedKeys: ReadonlySet<string>,
  added: string[],
): string | undefined {
  const candidates = keys.filter((key) => !protectedKeys.has(key))
  if (candidates.length > 0) return oldest(counters, candidates)
  while (added.length > 0) {
    const key = added.pop()
    if (key !== undefined && Object.hasOwn(counters, key)) return key
  }
  return oldest(counters, keys)
}

export function boundCounters(
  counters: Counters,
  referenced: () => ReadonlySet<string>,
  addedKeys: readonly string[],
): void {
  let keys = Object.keys(counters)
  if (keys.length <= MAX_PROFILE_COUNTERS) return
  const protectedKeys = referenced()
  const added = [...addedKeys]
  while (keys.length > MAX_PROFILE_COUNTERS) {
    const victim = evictionVictim(counters, keys, protectedKeys, added)
    if (victim === undefined) return
    removeKey(counters, victim)
    keys = keys.filter((key) => key !== victim)
  }
}
