import { type ArmCounters, type CounterDelta, createSafeMap } from '../model/index.js'

export interface DeltaCollector {
  daily(day: string, field: string): void
  campaign(target: CampaignDeltaTarget, field: keyof ArmCounters): void
  pushOpen(target: Omit<Extract<CounterDelta, { kind: 'push_open' }>, 'kind'>): void
  list(): CounterDelta[]
}

export interface CampaignDeltaTarget {
  campaignId: string
  revision: number
  arm: string
  day: string
}

function increment(fields: Record<string, number>, field: string): void {
  fields[field] = (Object.hasOwn(fields, field) ? (fields[field] ?? 0) : 0) + 1
}

export function createDeltaCollector(): DeltaCollector {
  const daily = new Map<string, Extract<CounterDelta, { kind: 'daily' }>>()
  const campaign = new Map<string, Extract<CounterDelta, { kind: 'campaign' }>>()
  const pushOpens: CounterDelta[] = []
  return {
    daily(day, field) {
      let delta = daily.get(day)
      if (delta === undefined) {
        delta = { kind: 'daily', day, fields: createSafeMap<number>() }
        daily.set(day, delta)
      }
      increment(delta.fields, field)
    },
    campaign(target, field) {
      const key = `${target.campaignId}\n${target.revision}\n${target.arm}\n${target.day}`
      let delta = campaign.get(key)
      if (delta === undefined) {
        delta = { kind: 'campaign', ...target, fields: createSafeMap<number>() }
        campaign.set(key, delta)
      }
      increment(delta.fields, field)
    },
    pushOpen(target) {
      pushOpens.push({ kind: 'push_open', ...target })
    },
    list() {
      return [...daily.values(), ...campaign.values(), ...pushOpens]
    },
  }
}
