import { MAX_PROFILE_PUSH_OPENS, type Profile, createSafeMap, isForbiddenKey } from '../model/index.js'

export type PushOpens = NonNullable<Profile['pushOpens']>

export function clonePushOpens(opens: Readonly<PushOpens>): PushOpens {
  const copy = createSafeMap<string>()
  for (const key of Object.keys(opens)) {
    const at = opens[key]
    if (at !== undefined && !isForbiddenKey(key)) copy[key] = at
  }
  return copy
}

function evictionOrder(opens: Readonly<PushOpens>, a: string, b: string): number {
  const first = opens[a] ?? ''
  const second = opens[b] ?? ''
  if (first !== second) return first < second ? -1 : 1
  return a < b ? -1 : 1
}

export function boundPushOpens(opens: PushOpens): void {
  const keys = Object.keys(opens)
  if (keys.length <= MAX_PROFILE_PUSH_OPENS) return
  keys.sort((a, b) => evictionOrder(opens, a, b))
  for (const key of keys.slice(0, keys.length - MAX_PROFILE_PUSH_OPENS)) Reflect.deleteProperty(opens, key)
}

export function recordPushOpen(profile: Profile, pushCampaignId: string, occurredAt: string): boolean {
  if (isForbiddenKey(pushCampaignId)) throw new TypeError('a push campaign id is not valid')
  const opens = profile.pushOpens ?? createSafeMap<string>()
  if (Object.hasOwn(opens, pushCampaignId)) return false
  opens[pushCampaignId] = occurredAt
  boundPushOpens(opens)
  profile.pushOpens = opens
  return true
}

export function mergePushOpens(target: Profile, other: Readonly<Profile>): void {
  if (other.pushOpens === undefined) return
  const opens = target.pushOpens ?? createSafeMap<string>()
  for (const key of Object.keys(other.pushOpens)) {
    const at = other.pushOpens[key]
    if (at === undefined || isForbiddenKey(key)) continue
    const existing = Object.hasOwn(opens, key) ? opens[key] : undefined
    if (existing === undefined || at < existing) opens[key] = at
  }
  boundPushOpens(opens)
  target.pushOpens = opens
}
