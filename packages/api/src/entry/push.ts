import { setTimeout as delay } from 'node:timers/promises'
import type { Composition } from '../compose.js'
import { createFcmGateway } from '../drivers/fcm-http.js'
import type { FcmFetch } from '../drivers/fcm-http.js'
import { createGoogleAccessTokens } from '../drivers/google-access.js'
import type { PushGateway } from '../kernel/ports/push-gateway.js'
import { createPushWorker } from '../modules/push/worker.js'
import type { TickSummary } from '../modules/push/worker.js'

export interface PushTickOptions {
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly fetch?: FcmFetch
  readonly gateway?: PushGateway
}

export type PushTick = () => Promise<TickSummary>

export interface PushTickResult {
  readonly ok: boolean
  readonly tests?: number
  readonly sends?: number
}

export function isTickEvent(event: unknown): boolean {
  if (typeof event !== 'object' || event === null || Array.isArray(event)) return false
  const keys = Object.keys(event)
  return keys.length === 1 && keys[0] === 'ayumi' && (event as { ayumi: unknown }).ayumi === 'push-tick'
}

export function createPushHandler(
  tick: PushTick,
  report: (error: unknown) => void,
): (event: unknown) => Promise<PushTickResult> {
  return async (event) => {
    if (!isTickEvent(event)) return { ok: false }
    try {
      return { ok: true, ...(await tick()) }
    } catch (error) {
      report(error)
      return { ok: false }
    }
  }
}

export function createPushTick(composition: Composition, options: PushTickOptions): PushTick {
  const { config, deps } = composition
  const push = config.push
  if (push === null) return () => Promise.resolve({ tests: 0, sends: 0 })
  const tokenKey = deps.secrets.tokenKeys[0]
  if (tokenKey === undefined) throw new TypeError('the token key is missing')
  const gateway =
    options.gateway ??
    createFcmGateway({
      origin: push.fcmOrigin,
      projectId: push.projectId,
      tokens: createGoogleAccessTokens({
        push,
        local: config.cloud === 'local',
        environment: options.environment,
      }),
      now: () => deps.clock.now(),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    })
  const worker = createPushWorker({
    config,
    clock: deps.clock,
    random: deps.random,
    logger: composition.logger,
    push: deps.repositories.push,
    profiles: deps.repositories.profiles,
    auditLog: deps.auditLog,
    keys: { pushField: deps.secrets.keys.pushField, pushReceipt: deps.secrets.keys.pushReceipt },
    tokenKey,
    gateway,
    sleep: (ms) => delay(ms),
  })
  let running: Promise<TickSummary> | null = null
  return () => {
    running ??= worker.tick().finally(() => {
      running = null
    })
    return running
  }
}
