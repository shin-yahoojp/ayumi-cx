import {
  PUSH_SEND_COUNTERS,
  base64UrlDecode,
  base64UrlEncode,
  buildPushOpenTokenPayload,
  dayKey,
  formatTimestamp,
  frequencyCapped,
  localTimeToInstant,
  needsProfile,
  openPushToken,
  parseTimestamp,
  pushAudienceMatches,
  pushReceiptHash,
  signPushOpenToken,
} from '@ayumi-cx/core'
import type { Profile, PushCampaign, PushFailureReason, PushPlatform, Scalar } from '@ayumi-cx/core'
import type { Config, PushConfig } from '../../kernel/config/config.js'
import type { Clock } from '../../kernel/ports/clock.js'
import { ConditionFailedError } from '../../kernel/ports/document-store.js'
import type { Logger } from '../../kernel/ports/logger.js'
import type { PushGateway, PushMessage, PushOutcome } from '../../kernel/ports/push-gateway.js'
import type { Random } from '../../kernel/ports/random.js'
import type { AuditLog } from '../../storage/audit-log.js'
import type { ProfilesRepository } from '../../storage/profiles.js'
import { MAX_CARRY, pushShardOf } from '../../storage/push.js'
import type {
  PushDeviceRecord,
  PushDueEntry,
  PushRepository,
  PushRun,
  QueuedTest,
} from '../../storage/push.js'
import type { Versioned } from '../../storage/documents.js'
import { PUSH_SHARDS } from '../../storage/keys.js'
import { SYSTEM_ACTOR, SYSTEM_REQUEST_ID } from '../auth/audit.js'

export const PUSH_TTL_SECONDS = 259_200
export const MAX_ATTEMPTS = 3
export const DUE_LIMIT = 11
export const LEASE_MARGIN_MS = 60_000
export const TOO_LATE_MS = 86_400_000
export const TEST_TIMEOUT_MS = 3_600_000
const HEARTBEAT_MS = 3_600_000
const MAX_BUDGET_SECONDS = 280
const HOUR_MS = 3_600_000
const HASH_BYTES = 8

export interface PushWorkerDependencies {
  readonly config: Config
  readonly clock: Clock
  readonly random: Random
  readonly logger: Logger
  readonly push: PushRepository
  readonly profiles: Pick<ProfilesRepository, 'read'>
  readonly auditLog: AuditLog
  readonly keys: { readonly pushField: CryptoKey; readonly pushReceipt: CryptoKey }
  readonly tokenKey: CryptoKey
  readonly gateway: PushGateway
  readonly sleep: (ms: number) => Promise<unknown>
}

export interface TickSummary {
  readonly tests: number
  readonly sends: number
}

type Counters = Record<PushPlatform, Record<(typeof PUSH_SEND_COUNTERS)[number], number>>

interface Candidate {
  readonly device: Versioned<PushDeviceRecord>
  readonly hash: Uint8Array
}

interface SliceResult {
  counters: Counters
  sentHashes: Uint8Array[]
  carry: string[]
  deleted: { ios: number; android: number }
  proven: boolean
  fatal: PushFailureReason | null
}

function emptyCounters(): Counters {
  const zero = (): Counters['ios'] => ({
    examined: 0,
    matched: 0,
    capped: 0,
    sent: 0,
    failed: 0,
    removed: 0,
    unknown: 0,
  })
  return { ios: zero(), android: zero() }
}

function counterFields(counters: Counters): Record<string, number> {
  const fields: Record<string, number> = {}
  for (const platform of ['ios', 'android'] as const) {
    for (const name of PUSH_SEND_COUNTERS) {
      const value = counters[platform][name]
      if (value !== 0) fields[`${platform}:${name}`] = value
    }
  }
  return fields
}

function hashKey(hash: Uint8Array): string {
  return base64UrlEncode(hash)
}

function encodeHashes(hashes: readonly Uint8Array[]): string {
  const sorted = hashes.map(hashKey).sort()
  const bytes = new Uint8Array(sorted.length * HASH_BYTES)
  sorted.forEach((key, index) => {
    const decoded = base64UrlDecode(key)
    if (decoded !== null) bytes.set(decoded, index * HASH_BYTES)
  })
  return base64UrlEncode(bytes)
}

function decodeHashes(text: string): string[] {
  const bytes = base64UrlDecode(text)
  if (bytes === null || bytes.length % HASH_BYTES !== 0) return []
  const keys: string[] = []
  for (let offset = 0; offset < bytes.length; offset += HASH_BYTES) {
    keys.push(hashKey(bytes.subarray(offset, offset + HASH_BYTES)))
  }
  return keys
}

export function budgetMs(push: PushConfig): number {
  return Math.min(push.tickMinutes * 60 - 10, MAX_BUDGET_SECONDS) * 1000
}

export function retryDelayMs(attempt: number, retryAfterSeconds: number | null, unit: number): number {
  if (retryAfterSeconds !== null) return retryAfterSeconds * 1000 * (1 + 0.2 * unit)
  return Math.min(60, 2 ** (attempt - 1)) * 1000 * (0.8 + 0.4 * unit)
}

function nextMidnight(nowMs: number, timezone: string): number {
  const tomorrow = dayKey(nowMs + 86_400_000, timezone)
  const date = `${tomorrow.slice(0, 4)}-${tomorrow.slice(4, 6)}-${tomorrow.slice(6, 8)}`
  const instant = localTimeToInstant(date, '00:00', timezone) ?? localTimeToInstant(date, '01:00', timezone)
  return instant !== null && instant > nowMs ? instant : nowMs + HOUR_MS
}

export function createPushWorker(deps: PushWorkerDependencies): { tick(): Promise<TickSummary> } {
  const { clock, push, config } = deps

  function unit(): number {
    const [byte = 0] = deps.random.bytes(1)
    return byte / 255
  }

  async function audit(
    action: string,
    pushCampaign: PushCampaign,
    details: Record<string, Scalar> = {},
  ): Promise<void> {
    await deps.auditLog.append({
      actor: SYSTEM_ACTOR,
      action,
      requestId: SYSTEM_REQUEST_ID,
      target: { type: 'push_campaign', id: pushCampaign.id, label: pushCampaign.name },
      details,
      outcome: 'success',
    })
  }

  async function removeDue(pushCampaign: PushCampaign, entry: PushDueEntry): Promise<void> {
    await push.deleteDue(entry.dueAtMs, pushCampaign.id)
  }

  async function finishCampaign(
    pushCampaign: PushCampaign,
    entry: PushDueEntry,
    status: 'sent' | 'failed',
    reason?: PushFailureReason,
  ): Promise<void> {
    const now = clock.now()
    const send = pushCampaign.send ?? { dueAt: formatTimestamp(entry.dueAtMs) }
    const totals = await push.totals(pushCampaign.id)
    const details: Record<string, Scalar> = { toStatus: status }
    for (const platform of ['ios', 'android'] as const) {
      const counters = totals[platform]
      if (counters !== undefined) details[`${platform}Sent`] = counters.sent
    }
    if (reason !== undefined) details.reason = reason
    await audit(status === 'sent' ? 'push.send.finish' : 'push.send.fail', pushCampaign, details)
    await push.commitCampaign({
      ...pushCampaign,
      status,
      send: {
        ...send,
        finishedAt: formatTimestamp(now),
        ...(reason === undefined ? {} : { failureReason: reason }),
      },
      updatedAt: formatTimestamp(now),
    })
    await removeDue(pushCampaign, entry)
  }

  async function resolveProfile(visitorId: string): Promise<Profile | null> {
    const record = await deps.profiles.read(`v:${visitorId}`)
    if (record === null) return null
    const value = record.value
    if (value.kind !== 'link') return value
    const linked = await deps.profiles.read(value.linkedTo)
    if (linked !== null && linked.value.kind !== 'link') return linked.value
    return value.pending ?? null
  }

  async function capCounts(
    pushCampaign: PushCampaign,
    shard: number,
    nowMs: number,
  ): Promise<Map<string, number>> {
    const windowMs = (pushCampaign.approved?.definition.frequency.windowHours ?? 24) * HOUR_MS
    const counts = new Map<string, number>()
    for (const sent of await push.sentSince(nowMs - windowMs)) {
      if (sent.id === pushCampaign.id) continue
      for (const receipt of await push.receipts(sent.id, shard)) {
        const at = parseTimestamp(receipt.at)
        if (at === null || at < nowMs - windowMs) continue
        for (const key of decodeHashes(receipt.hashes)) counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }
    return counts
  }

  async function messageFor(
    pushCampaign: PushCampaign,
    device: PushDeviceRecord,
    now: number,
  ): Promise<PushMessage | null> {
    const token = await openPushToken(deps.keys.pushField, device.t, device.v)
    const content = pushCampaign.approved?.definition.content
    if (token === null || content === undefined) return null
    const openToken = await signPushOpenToken(
      deps.tokenKey,
      await buildPushOpenTokenPayload({
        pushCampaignId: pushCampaign.id,
        visitorId: device.v,
        issuedAt: now,
      }),
    )
    return {
      token,
      title: content.title,
      body: content.body,
      data:
        content.link === undefined ? { ayumi: openToken } : { ayumi: openToken, ayumi_link: content.link },
      collapseId: pushCampaign.id,
      ttlSeconds: PUSH_TTL_SECONDS,
    }
  }

  function createSender(deadline: number) {
    let pausedUntil = 0
    const controller = new AbortController()

    async function waitForQuota(): Promise<boolean> {
      const wait = pausedUntil - clock.now()
      if (wait <= 0) return true
      if (clock.now() + wait >= deadline) return false
      await deps.sleep(wait)
      return true
    }

    async function deliver(message: PushMessage): Promise<PushOutcome | 'carry'> {
      for (let attempt = 1; ; attempt += 1) {
        if (!(await waitForQuota())) return 'carry'
        const outcome = await deps.gateway.send(message, controller.signal)
        if (outcome.kind !== 'retry') return outcome
        if (attempt >= MAX_ATTEMPTS) return outcome
        const delay = retryDelayMs(attempt, outcome.retryAfterSeconds, unit())
        if (clock.now() + delay >= deadline) return 'carry'
        if (outcome.quota) pausedUntil = Math.max(pausedUntil, clock.now() + delay)
        await deps.sleep(delay)
      }
    }

    return { deliver }
  }

  async function sendSlice(
    pushCampaign: PushCampaign,
    candidates: readonly Candidate[],
    proven: boolean,
    deadline: number,
    settings: PushConfig,
  ): Promise<SliceResult> {
    const result: SliceResult = {
      counters: emptyCounters(),
      sentHashes: [],
      carry: [],
      deleted: { ios: 0, android: 0 },
      proven,
      fatal: null,
    }
    const sender = createSender(deadline)
    let next = 0

    async function handle(candidate: Candidate): Promise<void> {
      const { device } = candidate
      const counters = result.counters[device.value.p]
      const message = await messageFor(pushCampaign, device.value, clock.now())
      if (message === null) {
        counters.failed += 1
        return
      }
      const outcome = await sender.deliver(message)
      if (outcome === 'carry') {
        result.carry.push(device.value.v)
        return
      }
      await record(candidate, outcome, counters)
    }

    async function record(
      candidate: Candidate,
      outcome: PushOutcome,
      counters: Counters['ios'],
    ): Promise<void> {
      const { device } = candidate
      switch (outcome.kind) {
        case 'sent':
          counters.sent += 1
          result.sentHashes.push(candidate.hash)
          result.proven = true
          return
        case 'unregistered':
        case 'sender_mismatch':
          if (await removeDevice(device)) result.deleted[device.value.p] += 1
          counters.removed += 1
          return
        case 'invalid_argument':
          if (result.proven) {
            if (await removeDevice(device)) result.deleted[device.value.p] += 1
            counters.removed += 1
            return
          }
          counters.failed += 1
          result.fatal ??= 'invalid_message'
          return
        case 'not_authorized':
          counters.failed += 1
          if (result.fatal === null) {
            deps.logger.warn('push_send_not_authorized', {
              pushCampaignId: pushCampaign.id,
              detail: outcome.detail,
            })
          }
          result.fatal ??= 'not_authorized'
          return
        case 'unknown':
          counters.unknown += 1
          return
        default:
          counters.failed += 1
      }
    }

    async function lane(): Promise<void> {
      while (next < candidates.length) {
        const candidate = candidates[next]
        next += 1
        if (candidate === undefined) return
        if (result.fatal !== null || clock.now() >= deadline) {
          result.carry.push(candidate.device.value.v)
          continue
        }
        await handle(candidate)
      }
    }

    const lanes = Math.min(settings.concurrency, Math.max(candidates.length, 1))
    await Promise.all(Array.from({ length: lanes }, () => lane()))
    if (result.fatal !== null) result.carry = []
    return result
  }

  async function removeDevice(device: Versioned<PushDeviceRecord>): Promise<boolean> {
    if (!(await push.deleteDevice(device.value.v, device.version))) return false
    await push.deleteTokenIndex(device.value.h)
    await push.guardChange(pushShardOf(device.value.v), device.value.p, 'removed')
    return true
  }

  interface RunState {
    pushCampaign: PushCampaign
    readonly entry: PushDueEntry
    run: PushRun
    version: number
    caps: Map<number, Map<string, number>>
  }

  async function saveRun(state: RunState): Promise<void> {
    state.version = await push.putRun(state.pushCampaign.id, state.run, { ifVersion: state.version })
  }

  async function loadSlice(state: RunState): Promise<Versioned<PushDeviceRecord>[] | null> {
    const { run } = state
    if (run.carry !== undefined && run.carry.length > 0) {
      const devices: Versioned<PushDeviceRecord>[] = []
      for (const visitorId of run.carry) {
        const device = await push.device(visitorId)
        if (device !== null) devices.push(device)
      }
      return devices
    }
    if (run.afterKey === null && (run.walk === undefined || run.walk.shard !== run.shard)) {
      const added = await push.guardFields(run.shard)
      run.walk = { shard: run.shard, ios: 0, android: 0, ...added, valid: true }
    }
    const page = await push.devicePage(run.shard, run.afterKey)
    if (page.length > 0) return page
    if (run.walk?.shard === run.shard && run.walk.valid) await push.guardReconcile(run.shard, run.walk)
    const { walk: _walk, ...rest } = run
    state.run = { ...rest, shard: run.shard + 1, afterKey: null }
    await saveRun(state)
    return null
  }

  async function select(
    state: RunState,
    devices: readonly Versioned<PushDeviceRecord>[],
    counters: Counters,
    now: number,
  ): Promise<Candidate[]> {
    const approved = state.pushCampaign.approved
    if (approved === undefined) return []
    const definition = approved.definition
    const shard = state.run.shard < PUSH_SHARDS ? state.run.shard : pushShardOf(devices[0]?.value.v ?? '')
    let caps = state.caps.get(shard)
    if (caps === undefined) {
      caps = await capCounts(state.pushCampaign, shard, now)
      state.caps.set(shard, caps)
    }
    const candidates: Candidate[] = []
    const lookup = needsProfile(definition)
    for (const device of devices) {
      const platform = device.value.p
      if (!definition.platforms.includes(platform)) continue
      counters[platform].examined += 1
      const profile = lookup ? await resolveProfile(device.value.v) : null
      const ctx = { now, timezone: config.timezone }
      if (!pushAudienceMatches(definition, approved.segments, profile, platform, ctx)) continue
      counters[platform].matched += 1
      const hash = await pushReceiptHash(deps.keys.pushReceipt, device.value.v)
      if (frequencyCapped(caps.get(hashKey(hash)) ?? 0, definition.frequency)) {
        counters[platform].capped += 1
        continue
      }
      candidates.push({ device, hash })
    }
    return candidates
  }

  function walkCount(
    state: RunState,
    devices: readonly Versioned<PushDeviceRecord>[],
    fromCarry: boolean,
  ): void {
    const walk = state.run.walk
    if (fromCarry || walk === undefined || walk.shard !== state.run.shard) return
    for (const device of devices) walk[device.value.p] += 1
  }

  function forgetDeleted(run: PushRun, shard: number, deleted: SliceResult['deleted']): void {
    const walk = run.walk
    if (walk?.shard !== shard) return
    walk.ios = Math.max(walk.ios - deleted.ios, 0)
    walk.android = Math.max(walk.android - deleted.android, 0)
  }

  async function spend(
    state: RunState,
    settings: PushConfig,
    examined: number,
    now: number,
  ): Promise<boolean> {
    const day = dayKey(now, config.timezone)
    if ((await push.budget(day)) + examined > settings.dailyLimit) {
      state.run = { ...state.run, pausedUntil: nextMidnight(now, config.timezone) }
      await saveRun(state)
      return false
    }
    if (examined > 0) await push.spendBudget(day, examined, now)
    return true
  }

  async function slice(
    state: RunState,
    settings: PushConfig,
    deadline: number,
  ): Promise<'continue' | 'stop'> {
    const fromCarry = state.run.carry !== undefined && state.run.carry.length > 0
    const devices = await loadSlice(state)
    if (devices === null) return 'continue'
    const now = clock.now()
    const approvedPlatforms = state.pushCampaign.approved?.definition.platforms ?? []
    const examined = devices.filter((device) => approvedPlatforms.includes(device.value.p)).length
    if (!(await spend(state, settings, examined, now))) return 'stop'
    walkCount(state, devices, fromCarry)
    const counters = emptyCounters()
    const candidates = await select(state, devices, counters, now)
    const keys = devices.map((device) => device.value.v).sort()
    const firstKey = keys[0]
    const lastKey = keys[keys.length - 1]
    const shard = fromCarry ? pushShardOf(firstKey ?? '') : state.run.shard
    const afterKey = fromCarry ? state.run.afterKey : (lastKey ?? state.run.afterKey)
    if (firstKey === undefined || lastKey === undefined) {
      const { carry: _carry, ...rest } = state.run
      state.run = rest
      await saveRun(state)
      return 'continue'
    }
    const pending = {
      shard,
      firstKey,
      lastKey,
      ios: candidates.filter((candidate) => candidate.device.value.p === 'ios').length,
      android: candidates.filter((candidate) => candidate.device.value.p === 'android').length,
    }
    const { carry: _carry, ...withoutCarry } = state.run
    state.run = { ...withoutCarry, pending }
    await saveRun(state)
    const result = await sendSlice(
      state.pushCampaign,
      candidates,
      state.run.payloadProven,
      deadline,
      settings,
    )
    for (const platform of ['ios', 'android'] as const) {
      for (const name of PUSH_SEND_COUNTERS) result.counters[platform][name] += counters[platform][name]
    }
    if (result.sentHashes.length > 0) {
      await push.putReceipt(state.pushCampaign.id, shard, firstKey, {
        at: formatTimestamp(now),
        hashes: encodeHashes(result.sentHashes),
      })
    }
    await push.addTotals(state.pushCampaign.id, counterFields(result.counters))
    forgetDeleted(state.run, shard, result.deleted)
    const { pending: _pending, ...rest } = state.run
    state.run = {
      ...rest,
      afterKey,
      payloadProven: result.proven,
      ...(result.carry.length > 0 ? { carry: result.carry.slice(0, MAX_CARRY) } : {}),
    }
    await saveRun(state)
    if (result.fatal !== null) {
      await finishCampaign(state.pushCampaign, state.entry, 'failed', result.fatal)
      return 'stop'
    }
    return 'continue'
  }

  async function recover(state: RunState): Promise<void> {
    const pending = state.run.pending
    if (pending === undefined) return
    const fields: Record<string, number> = {}
    if (pending.ios > 0) fields['ios:unknown'] = pending.ios
    if (pending.android > 0) fields['android:unknown'] = pending.android
    await push.addTotals(state.pushCampaign.id, fields)
    const { pending: _pending, carry: _carry, ...rest } = state.run
    const sameShard = pending.shard === rest.shard
    const afterKey =
      sameShard && (rest.afterKey === null || rest.afterKey < pending.lastKey)
        ? pending.lastKey
        : rest.afterKey
    state.run = { ...rest, afterKey }
    await saveRun(state)
  }

  async function lease(
    pushCampaign: PushCampaign,
    settings: PushConfig,
    now: number,
  ): Promise<{ run: PushRun; version: number } | null> {
    const found = await push.run(pushCampaign.id)
    if (found !== null && found.value.leaseUntil > now) return null
    const leaseUntil = now + budgetMs(settings) + LEASE_MARGIN_MS
    const runId = base64UrlEncode(deps.random.bytes(12))
    const run: PushRun =
      found === null
        ? { leaseUntil, runId, shard: 0, afterKey: null, payloadProven: false }
        : { ...found.value, leaseUntil, runId }
    try {
      const version = await push.putRun(
        pushCampaign.id,
        run,
        found === null ? { ifAbsent: true } : { ifVersion: found.version },
      )
      return { run, version }
    } catch (error) {
      if (error instanceof ConditionFailedError) return null
      throw error
    }
  }

  async function start(pushCampaign: PushCampaign, now: number): Promise<PushCampaign> {
    await audit('push.send.start', pushCampaign, { toStatus: 'sending' })
    const started = await push.commitCampaign({
      ...pushCampaign,
      status: 'sending',
      send: { dueAt: pushCampaign.send?.dueAt ?? formatTimestamp(now), startedAt: formatTimestamp(now) },
      updatedAt: formatTimestamp(now),
    })
    await push.putSent(now, pushCampaign.id)
    return started
  }

  async function runSend(entry: PushDueEntry, settings: PushConfig, deadline: number): Promise<void> {
    const found = await push.getCampaign(entry.id)
    const now = clock.now()
    if (
      found === null ||
      found.archived ||
      (found.campaign.status !== 'scheduled' && found.campaign.status !== 'sending')
    ) {
      await push.deleteDue(entry.dueAtMs, entry.id)
      return
    }
    let pushCampaign = found.campaign
    if (pushCampaign.status === 'scheduled' && now - entry.dueAtMs > TOO_LATE_MS) {
      await finishCampaign(pushCampaign, entry, 'failed', 'too_late')
      return
    }
    const held = await lease(pushCampaign, settings, now)
    if (held === null) return
    if (held.run.pausedUntil !== undefined && held.run.pausedUntil > now) return
    if (pushCampaign.status === 'scheduled') pushCampaign = await start(pushCampaign, now)
    const { pausedUntil: _paused, ...run } = held.run
    const state: RunState = { pushCampaign, entry, run, version: held.version, caps: new Map() }
    await recover(state)
    while (clock.now() < deadline) {
      const current = await push.getCampaign(entry.id)
      if (current === null || current.campaign.status !== 'sending') {
        await push.deleteDue(entry.dueAtMs, entry.id)
        return
      }
      const done =
        state.run.shard >= PUSH_SHARDS && (state.run.carry === undefined || state.run.carry.length === 0)
      if (done) {
        await finishCampaign(current.campaign, entry, 'sent')
        return
      }
      state.pushCampaign = current.campaign
      if ((await slice(state, settings, deadline)) === 'stop') return
    }
  }

  async function runTest(entry: PushDueEntry, test: QueuedTest): Promise<void> {
    const now = clock.now()
    if (now - entry.dueAtMs > TEST_TIMEOUT_MS) {
      if (await push.deleteDue(entry.dueAtMs, entry.id, entry.version)) {
        await push.finishTest(test.pushCampaignId, test.id, 'not_sent', now)
        testNotSent('too_late')
      }
      return
    }
    if (!(await push.deleteDue(entry.dueAtMs, entry.id, entry.version))) return
    const device = await push.device(test.visitorId)
    const token =
      device === null ? null : await openPushToken(deps.keys.pushField, device.value.t, test.visitorId)
    if (device === null || device.value.p !== test.platform || token === null) {
      await push.finishTest(test.pushCampaignId, test.id, 'not_sent', clock.now())
      testNotSent(
        device === null
          ? 'no_device'
          : device.value.p !== test.platform
            ? 'platform_mismatch'
            : 'token_unreadable',
      )
      return
    }
    const outcome = await deps.gateway.send(
      {
        token,
        title: test.title,
        body: test.body,
        data: test.link === undefined ? {} : { ayumi_link: test.link },
        collapseId: test.id,
        ttlSeconds: PUSH_TTL_SECONDS,
      },
      new AbortController().signal,
    )
    const status = outcome.kind === 'sent' ? 'sent' : outcome.kind === 'unknown' ? 'unknown' : 'not_sent'
    await push.finishTest(test.pushCampaignId, test.id, status, clock.now())
    if (outcome.kind !== 'sent') {
      testNotSent(outcome.kind, outcome.kind === 'not_authorized' ? outcome.detail : undefined)
    }
  }

  function testNotSent(reason: string, detail?: string): void {
    deps.logger.warn('push_test_not_sent', { reason, detail })
  }

  async function claimWorker(settings: PushConfig, now: number): Promise<number | null> {
    const found = await push.workerLease()
    if (found !== null && found.value.leaseUntil > now) return null
    const lease = { leaseUntil: now + budgetMs(settings) + LEASE_MARGIN_MS }
    try {
      return await push.putWorkerLease(
        lease,
        found === null ? { ifAbsent: true } : { ifVersion: found.version },
      )
    } catch (error) {
      if (error instanceof ConditionFailedError) return null
      throw error
    }
  }

  async function releaseWorker(version: number): Promise<void> {
    try {
      await push.putWorkerLease({ leaseUntil: 0 }, { ifVersion: version })
    } catch (error) {
      if (!(error instanceof ConditionFailedError)) throw error
    }
  }

  async function tick(): Promise<TickSummary> {
    const settings = config.push
    if (settings === null) return { tests: 0, sends: 0 }
    const started = clock.now()
    const due = await push.dueList(started, DUE_LIMIT)
    const beat = due.heartbeat === null ? null : parseTimestamp(due.heartbeat.value.at)
    if (beat === null || started - beat >= HEARTBEAT_MS) await push.putHeartbeat(started)
    if (due.entries.length === 0) return { tests: 0, sends: 0 }
    const version = await claimWorker(settings, started)
    if (version === null) return { tests: 0, sends: 0 }
    try {
      return await work(due.entries, settings, started)
    } finally {
      await releaseWorker(version)
    }
  }

  async function work(entries: PushDueEntry[], settings: PushConfig, started: number): Promise<TickSummary> {
    const deadline = started + budgetMs(settings)
    let tests = 0
    let sends = 0
    for (const entry of entries) {
      if (entry.test === undefined) continue
      await runTest(entry, entry.test)
      tests += 1
    }
    for (const entry of entries) {
      if (entry.test !== undefined || clock.now() >= deadline) continue
      try {
        await runSend(entry, settings, deadline)
        sends += 1
      } catch (error) {
        if (!(error instanceof ConditionFailedError)) throw error
        deps.logger.warn('push_send_conflict', { pushCampaignId: entry.id })
      }
    }
    return { tests, sends }
  }

  return { tick }
}
