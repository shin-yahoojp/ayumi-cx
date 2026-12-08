import { PLATFORMS, formatTimestamp, platformStatusSchema } from '@ayumi-cx/core'
import type { InstallationStatus, Platform, PlatformStatus } from '@ayumi-cx/core'
import type { Clock } from '../kernel/ports/clock.js'
import { TransientStoreError } from '../kernel/ports/document-store.js'
import type { DocumentStore } from '../kernel/ports/document-store.js'
import { nullMap, queryAll } from './documents.js'
import { keys } from './keys.js'

export const INSTALLATION_WRITE_INTERVAL_MS = 5 * 60 * 1000

export interface InstallationRepository {
  recordAccepted(platform: Platform, clientVersion: string | undefined): Promise<boolean>
  recordRejected(platform: Platform, reason: string): Promise<boolean>
  status(): Promise<InstallationStatus['platforms']>
}

type Kind = 'accepted' | 'rejected'

interface PlatformState {
  known: PlatformStatus | null
  lastWrite: Record<Kind, number | null>
}

export function createInstallationRepository(deps: {
  store: DocumentStore
  clock: Clock
}): InstallationRepository {
  const { store, clock } = deps
  const states = new Map<Platform, PlatformState>()

  function stateOf(platform: Platform): PlatformState {
    let state = states.get(platform)
    if (state === undefined) {
      state = { known: null, lastWrite: { accepted: null, rejected: null } }
      states.set(platform, state)
    }
    return state
  }

  async function current(platform: Platform, state: PlatformState): Promise<PlatformStatus> {
    if (state.known !== null) return state.known
    const key = keys.installationStatus(platform)
    const doc = await store.get<unknown>(key.pk, key.sk)
    const parsed = doc === null ? null : platformStatusSchema.safeParse(doc.data)
    return parsed?.success === true ? parsed.data : {}
  }

  async function record(platform: Platform, kind: Kind, change: PlatformStatus): Promise<boolean> {
    const state = stateOf(platform)
    const now = clock.now()
    const last = state.lastWrite[kind]
    if (last !== null && now - last < INSTALLATION_WRITE_INTERVAL_MS) return false
    state.lastWrite[kind] = now
    try {
      const next = platformStatusSchema.parse({ ...(await current(platform, state)), ...change })
      await store.put({ ...keys.installationStatus(platform), data: next })
      state.known = next
      return true
    } catch (error) {
      if (error instanceof TransientStoreError) return false
      throw error
    }
  }

  return {
    recordAccepted(platform, clientVersion): Promise<boolean> {
      const change: PlatformStatus = { lastAcceptedAt: formatTimestamp(clock.now()) }
      if (clientVersion !== undefined) change.clientVersion = clientVersion
      return record(platform, 'accepted', change)
    },

    recordRejected(platform, reason): Promise<boolean> {
      const change = { lastRejectedAt: formatTimestamp(clock.now()), lastRejectionReason: reason }
      return record(platform, 'rejected', change)
    },

    async status(): Promise<InstallationStatus['platforms']> {
      const platforms = nullMap<PlatformStatus>()
      for (const doc of await queryAll(store, keys.installationStatuses())) {
        const parsed = platformStatusSchema.safeParse(doc.data)
        const platform = PLATFORMS.find((candidate) => candidate === doc.sk)
        if (parsed.success && platform !== undefined) platforms[platform] = parsed.data
      }
      return platforms
    },
  }
}
