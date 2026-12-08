import type { Clock } from '../ports/clock.js'

export const DEFAULT_LIMITER_KEYS = 50_000
export const MAX_LIMITER_KEY_UNITS = 256

export interface RateLimiterOptions {
  clock: Clock
  burst: number
  refillPerSecond: number
  maxKeys?: number
}

export type RateLimitDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly retryAfterSeconds: number }

export interface RateLimiter {
  take(key: string, cost?: number): RateLimitDecision
  readonly size: number
}

interface Bucket {
  tokens: number
  updatedAt: number
}

const ALLOWED: RateLimitDecision = Object.freeze({ allowed: true })

function requirePositive(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${label} must be a positive number`)
  return value
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const burst = requirePositive(options.burst, 'burst')
  const refillPerMs = requirePositive(options.refillPerSecond, 'refillPerSecond') / 1000
  const maxKeys = options.maxKeys ?? DEFAULT_LIMITER_KEYS
  if (!Number.isInteger(maxKeys) || maxKeys < 1) throw new RangeError('maxKeys must be a positive integer')
  const buckets = new Map<string, Bucket>()

  function refilled(key: string, now: number): Bucket {
    const bucket = buckets.get(key)
    if (bucket === undefined) return { tokens: burst, updatedAt: now }
    buckets.delete(key)
    const elapsed = Math.max(0, now - bucket.updatedAt)
    return { tokens: Math.min(burst, bucket.tokens + elapsed * refillPerMs), updatedAt: now }
  }

  function remember(key: string, bucket: Bucket): void {
    buckets.set(key, bucket)
    if (buckets.size <= maxKeys) return
    const oldest = buckets.keys().next()
    if (oldest.done !== true) buckets.delete(oldest.value)
  }

  return {
    get size(): number {
      return buckets.size
    },
    take(key: string, cost = 1): RateLimitDecision {
      if (key.length < 1 || key.length > MAX_LIMITER_KEY_UNITS)
        throw new RangeError('the limiter key has 1 to 256 characters')
      if (!Number.isFinite(cost) || cost <= 0 || cost > burst)
        throw new RangeError('the cost is positive and at most the burst')
      const bucket = refilled(key, options.clock.now())
      if (bucket.tokens >= cost) {
        bucket.tokens -= cost
        remember(key, bucket)
        return ALLOWED
      }
      remember(key, bucket)
      const waitMs = (cost - bucket.tokens) / refillPerMs
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) }
    },
  }
}
