import {
  type ApplyContext,
  type ApplyResult,
  type CounterDelta,
  type PreparedEvent,
  type Profile,
  applyEvents,
  profileSchema,
  storedEventSchema,
} from '../../src/index.js'
import { NOW, TIMEZONE, VISITOR_PROFILE_ID } from './builders.js'

export function context(overrides: Partial<ApplyContext> = {}): ApplyContext {
  return {
    profileId: VISITOR_PROFILE_ID,
    now: NOW,
    timezone: TIMEZONE,
    live: [],
    registeredEventNames: new Set(),
    ...overrides,
  }
}

export function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key])
  return value
}

export function expectStorable(result: ApplyResult): void {
  const profile = profileSchema.safeParse(result.profile)
  if (!profile.success) throw new Error(`the profile is not storable: ${profile.error.message}`)
  for (const event of result.stored) {
    const stored = storedEventSchema.safeParse(event)
    if (!stored.success) throw new Error(`a stored event is not storable: ${stored.error.message}`)
  }
}

export function apply(
  profile: Profile | null,
  events: readonly PreparedEvent[],
  overrides: Partial<ApplyContext> = {},
): ApplyResult {
  const ctx = context({ ...(profile === null ? {} : { profileId: profile.id }), ...overrides })
  if (profile !== null) deepFreeze(profile)
  for (const event of events) deepFreeze(event)
  const result = applyEvents(profile, [...events], ctx)
  expectStorable(result)
  return result
}

export function dailyFields(deltas: readonly CounterDelta[], day: string): Record<string, number> {
  const fields: Record<string, number> = {}
  for (const delta of deltas) {
    if (delta.kind !== 'daily' || delta.day !== day) continue
    for (const [field, amount] of Object.entries(delta.fields)) fields[field] = (fields[field] ?? 0) + amount
  }
  return fields
}

export function campaignFields(
  deltas: readonly CounterDelta[],
  campaignId: string,
  arm?: string,
): Record<string, number> {
  const fields: Record<string, number> = {}
  for (const delta of deltas) {
    if (delta.kind !== 'campaign' || delta.campaignId !== campaignId) continue
    if (arm !== undefined && delta.arm !== arm) continue
    for (const [field, amount] of Object.entries(delta.fields)) fields[field] = (fields[field] ?? 0) + amount
  }
  return fields
}

export function totals(deltas: readonly CounterDelta[]): Record<string, number> {
  const sums: Record<string, number> = {}
  for (const delta of deltas) {
    if (delta.kind === 'push_open') {
      const key = `push|${delta.pushCampaignId}|${delta.day}|${delta.platform}|opened`
      sums[key] = (sums[key] ?? 0) + 1
      continue
    }
    const prefix =
      delta.kind === 'daily'
        ? `daily|${delta.day}`
        : `campaign|${delta.campaignId}|${delta.revision}|${delta.arm}|${delta.day}`
    for (const [field, amount] of Object.entries(delta.fields)) {
      const key = `${prefix}|${field}`
      sums[key] = (sums[key] ?? 0) + amount
    }
  }
  return sums
}
