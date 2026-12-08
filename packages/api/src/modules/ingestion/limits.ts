import type { Platform } from '@ayumi-cx/core'
import { rateLimited } from '../../kernel/http/errors.js'
import type { RateLimiter } from '../../kernel/security/rate-limiter.js'
import type { ModuleDeps } from '../deps.js'

export const ADDRESS_REQUESTS = Object.freeze({ burst: 240, refillPerSecond: 20 })
export const VISITOR_REQUESTS = Object.freeze({ burst: 60, refillPerSecond: 2 })
export const ADDRESS_NEW_PROFILES = Object.freeze({ burst: 30, refillPerSecond: 0.5 })
export const INSTANCE_NEW_PROFILES = Object.freeze({ burst: 300, refillPerSecond: 10 })
export const SERVER_KEY_REQUESTS = Object.freeze({ burst: 600, refillPerSecond: 20 })
export const MATCH_KEY_SUBJECTS = Object.freeze({ burst: 2000, refillPerSecond: 200 })

const INSTANCE_KEY = 'instance'

export interface IngestionLimits {
  takeAddressRequest(addressKey: string): void
  takeVisitorRequest(platform: Platform, visitorId: string): void
  takeNewProfile(addressKey: string): void
  takeServerRequest(keyId: string): void
  takeMatchSubjects(keyId: string, subjects: number): void
}

function take(limiter: RateLimiter, key: string, cost = 1): void {
  const decision = limiter.take(key, cost)
  if (!decision.allowed) throw rateLimited(decision.retryAfterSeconds)
}

export function createIngestionLimits(deps: Pick<ModuleDeps, 'rateLimiter'>): IngestionLimits {
  const addressRequests = deps.rateLimiter.get('ingestion:address', ADDRESS_REQUESTS)
  const visitorRequests = deps.rateLimiter.get('ingestion:visitor', VISITOR_REQUESTS)
  const addressProfiles = deps.rateLimiter.get('ingestion:new-profile:address', ADDRESS_NEW_PROFILES)
  const instanceProfiles = deps.rateLimiter.get('ingestion:new-profile:instance', INSTANCE_NEW_PROFILES)
  const serverRequests = deps.rateLimiter.get('ingestion:server-key', SERVER_KEY_REQUESTS)
  const matchSubjects = deps.rateLimiter.get('match:server-key', MATCH_KEY_SUBJECTS)

  return {
    takeAddressRequest: (addressKey) => take(addressRequests, addressKey),
    takeVisitorRequest: (platform, visitorId) => take(visitorRequests, `${platform}:${visitorId}`),
    takeNewProfile(addressKey): void {
      take(addressProfiles, addressKey)
      take(instanceProfiles, INSTANCE_KEY)
    },
    takeServerRequest: (keyId) => take(serverRequests, keyId),
    takeMatchSubjects: (keyId, subjects) => take(matchSubjects, keyId, subjects),
  }
}
