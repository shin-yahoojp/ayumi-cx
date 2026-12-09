import {
  parseTimestamp,
  formatTimestamp,
  pushDeviceRequestSchema,
  pushTokenIndex,
  sealPushToken,
} from '@ayumi-cx/core'
import type { PushDeviceRequest, PushPlatform } from '@ayumi-cx/core'
import type { PushConfig } from '../../kernel/config/config.js'
import { getClientAddress } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError, apiError, rateLimited } from '../../kernel/http/errors.js'
import { noContent, parseBody } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { publicAccess } from '../../kernel/security/access.js'
import { authorizeClient } from '../../kernel/security/guards.js'
import type { RateLimiter } from '../../kernel/security/rate-limiter.js'
import { pushShardOf } from '../../storage/push.js'
import { keys } from '../../storage/keys.js'
import type { ModuleDeps } from '../deps.js'
import { ADDRESS_REQUESTS } from '../ingestion/limits.js'

export const PUSH_REGISTRATIONS = Object.freeze({ burst: 3, refillPerSecond: 1 / 600 })
export const ADDRESS_NEW_DEVICES = Object.freeze({ burst: 30, refillPerSecond: 0.5 })
export const INSTANCE_NEW_DEVICES = Object.freeze({ burst: 300, refillPerSecond: 10 })
export const GUARD_CACHE_MS = 60_000
export const REPEAT_WINDOW_MS = 86_400_000

const INSTANCE_KEY = 'instance'

function take(limiter: RateLimiter, key: string): void {
  const decision = limiter.take(key, 1)
  if (!decision.allowed) throw rateLimited(decision.retryAfterSeconds)
}

function appPlatform(platform: string): PushPlatform {
  if (platform === 'ios' || platform === 'android') return platform
  throw new ApiError('platform_mismatch')
}

export function createPushDeviceRoutes(deps: ModuleDeps): RouteDefinition[] {
  const { config, clock, store } = deps
  const devices = deps.repositories.push
  const secretKeys = deps.secrets.keys
  const addressRequests = deps.rateLimiter.get('ingestion:address', ADDRESS_REQUESTS)
  const registrations = deps.rateLimiter.get('push:registration', PUSH_REGISTRATIONS)
  const addressDevices = deps.rateLimiter.get('push:new-device:address', ADDRESS_NEW_DEVICES)
  const instanceDevices = deps.rateLimiter.get('push:new-device:instance', INSTANCE_NEW_DEVICES)
  let guard: { total: number; readAt: number } | null = null

  async function guardTotal(now: number): Promise<number> {
    if (guard === null || now - guard.readAt >= GUARD_CACHE_MS || now < guard.readAt) {
      const counts = await devices.guardCounts()
      guard = { total: counts.ios + counts.android, readAt: now }
    }
    return guard.total
  }

  async function visitorExists(visitorId: string): Promise<boolean> {
    const key = keys.profile(`v:${visitorId}`)
    return (await store.get<unknown>(key.pk, key.sk)) !== null
  }

  async function admitCreation(c: ApiContext, push: PushConfig, now: number): Promise<void> {
    take(addressDevices, getClientAddress(c).limiterKey)
    take(instanceDevices, INSTANCE_KEY)
    if ((await guardTotal(now)) >= push.maxDevices) throw apiError('limit_exceeded')
  }

  async function register(
    c: ApiContext,
    push: PushConfig,
    request: PushDeviceRequest,
    platform: PushPlatform,
  ): Promise<void> {
    const { visitorId, token } = request
    if (token === null) {
      await devices.removeDevice(visitorId)
      return
    }
    if (!(await visitorExists(visitorId))) throw apiError('invalid_state')
    const now = clock.now()
    const index = await pushTokenIndex(secretKeys.pushIndex, token)
    const existing = await devices.device(visitorId)
    const owner = await devices.tokenOwner(index)
    const registeredAt = existing === null ? null : parseTimestamp(existing.value.r)
    if (
      existing !== null &&
      existing.value.h === index &&
      existing.value.p === platform &&
      registeredAt !== null &&
      now - registeredAt >= 0 &&
      now - registeredAt < REPEAT_WINDOW_MS
    ) {
      return
    }
    if (existing === null) await admitCreation(c, push, now)
    if (owner !== null && owner !== visitorId) await devices.removeDevice(owner)
    const sealed = await sealPushToken(secretKeys.pushField, token, visitorId)
    await devices.putDevice({ v: visitorId, p: platform, t: sealed, h: index, r: formatTimestamp(now) }, now)
    if (existing !== null && existing.value.h !== index) await devices.deleteTokenIndex(existing.value.h)
    await devices.putTokenIndex(index, visitorId, now)
    if (existing === null) {
      await devices.guardChange(pushShardOf(visitorId), platform, 'added')
      if (guard !== null) guard.total += 1
    }
  }

  async function handler(c: ApiContext): Promise<Response> {
    const push = config.push
    if (push === null) throw apiError('not_found')
    const client = authorizeClient(config, {
      method: c.req.method,
      headers: c.req.raw.headers,
      body: c.get('body'),
    })
    const platform = appPlatform(client.platform)
    const request = parseBody(c, pushDeviceRequestSchema)
    take(registrations, `${request.clientKey}:${request.visitorId}`)
    await register(c, push, request, platform)
    return noContent(c)
  }

  return [
    {
      method: 'POST',
      path: '/v1/push/devices',
      access: publicAccess(),
      body: 'json',
      before: (c) => {
        take(addressRequests, getClientAddress(c).limiterKey)
      },
      handler,
    },
  ]
}
