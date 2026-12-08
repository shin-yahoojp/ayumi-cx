import {
  applyEvents,
  deviceRecordSchema,
  formatTimestamp,
  mergeProfiles,
  parseTimestamp,
  profileRecordSchema,
} from '@ayumi-cx/core'
import type { DeviceRecord, LiveCampaign, Profile, ProfileLink, ProfileRecord } from '@ayumi-cx/core'
import type { Clock } from '../kernel/ports/clock.js'
import type { DocumentStore, PutCondition } from '../kernel/ports/document-store.js'
import {
  StoredDataError,
  decode,
  ignoreConflict,
  isConflict,
  readDocument,
  retryOnConflict,
} from './documents.js'
import type { Versioned } from './documents.js'
import { expiry, keys } from './keys.js'
import type { RetentionConfig } from './keys.js'

export interface ResolvedProfile {
  readonly profileId: string
  readonly profile: Profile | null
  readonly version: number | null
  readonly linked: boolean
}

export interface MergeInput {
  readonly live: readonly LiveCampaign[]
}

export interface DevicePage {
  readonly items: DeviceRecord[]
  readonly cursor: string | null
}

export interface DevicePageRequest {
  readonly limit: number
  readonly cursor?: string
  readonly after?: string
  readonly from?: string
  readonly through?: string
}

export interface ProfilesRepository {
  read(profileId: string): Promise<Versioned<ProfileRecord> | null>
  resolveVisitor(visitorId: string, input: MergeInput): Promise<ResolvedProfile>
  resolveUser(userKey: string): Promise<ResolvedProfile>
  commit(profile: Profile, condition: PutCondition): Promise<number>
  link(visitorId: string, userKey: string, input: MergeInput): Promise<ResolvedProfile>
  device(userKey: string, visitorId: string): Promise<DeviceRecord | null>
  devices(userKey: string, page: DevicePageRequest): Promise<DevicePage>
  deleteLink(visitorId: string, profileId: string): Promise<boolean>
  deleteDevice(userKey: string, visitorId: string): Promise<void>
  deleteProfile(profileId: string): Promise<void>
}

export interface ProfilesDependencies {
  readonly store: DocumentStore
  readonly clock: Clock
  readonly retention: RetentionConfig
  readonly timezone: string
}

const USER_PREFIX = 'u:'
const VISITOR_PREFIX = 'v:'
const KEY_SUCCESSOR = ' '

function isLink(record: ProfileRecord): record is ProfileLink {
  return record.kind === 'link'
}

function asLink(doc: Versioned<ProfileRecord>): Versioned<ProfileLink> {
  if (!isLink(doc.value)) throw new StoredDataError('profile link')
  return { ...doc, value: doc.value }
}

function userKeyOf(profileId: string): string {
  if (!profileId.startsWith(USER_PREFIX)) throw new StoredDataError('profile link')
  return profileId.slice(USER_PREFIX.length)
}

export function createProfilesRepository(deps: ProfilesDependencies): ProfilesRepository {
  const { store, clock, retention } = deps

  function read(profileId: string): Promise<Versioned<ProfileRecord> | null> {
    return readDocument(store, keys.profile(profileId), profileRecordSchema, 'profile')
  }

  async function readProfile(profileId: string): Promise<Versioned<Profile> | null> {
    const doc = await read(profileId)
    if (doc === null) return null
    if (isLink(doc.value)) throw new StoredDataError('profile')
    return { value: doc.value, version: doc.version }
  }

  function profileExpiry(profile: Profile): number {
    const lastSeenAtMs = parseTimestamp(profile.lastSeenAt)
    if (lastSeenAtMs === null) throw new StoredDataError('profile')
    return expiry.profile({ kind: profile.kind, sessionCount: profile.sessionCount, lastSeenAtMs }, retention)
  }

  async function commit(profile: Profile, condition: PutCondition): Promise<number> {
    const key = keys.profile(profile.id)
    const saved = await store.put({ ...key, data: profile, expiresAt: profileExpiry(profile) }, condition)
    return saved.version
  }

  async function putLink(
    visitorId: string,
    link: ProfileLink,
    condition: PutCondition,
  ): Promise<Versioned<ProfileLink>> {
    const key = keys.profile(VISITOR_PREFIX + visitorId)
    const expiresAt = expiry.link(clock.now(), retention)
    const saved = await store.put({ ...key, data: link, expiresAt }, condition)
    return { value: link, version: saved.version, expiresAt }
  }

  async function putDevice(userKey: string, record: DeviceRecord): Promise<void> {
    const key = keys.device(userKey, record.visitorId)
    await store.put({ ...key, data: record, expiresAt: expiry.link(clock.now(), retention) })
  }

  function newDevice(visitorId: string, merged: boolean): DeviceRecord {
    return { visitorId, linkedAt: formatTimestamp(clock.now()), merged }
  }

  function emptyIdentified(profileId: string): Profile {
    return applyEvents(null, [], {
      profileId,
      now: clock.now(),
      timezone: deps.timezone,
      live: [],
      registeredEventNames: new Set<string>(),
    }).profile
  }

  function mergeStep(
    profileId: string,
    visitorId: string,
    pending: Profile | undefined,
    input: MergeInput,
  ): Promise<Versioned<Profile>> {
    return retryOnConflict(async () => {
      const current = await readProfile(profileId)
      if (pending === undefined || current?.value.mergedVisitors.includes(visitorId) === true) {
        if (current !== null) return current
        const created = emptyIdentified(profileId)
        return { value: created, version: await commit(created, { ifAbsent: true }) }
      }
      const merged = mergeProfiles(current?.value ?? null, pending, {
        profileId,
        visitorId,
        now: clock.now(),
        live: input.live,
      })
      const condition: PutCondition = current === null ? { ifAbsent: true } : { ifVersion: current.version }
      return { value: merged, version: await commit(merged, condition) }
    })
  }

  async function completePending(
    visitorId: string,
    link: Versioned<ProfileLink>,
    input: MergeInput,
  ): Promise<{ link: Versioned<ProfileLink>; user: Versioned<Profile> }> {
    const userKey = userKeyOf(link.value.linkedTo)
    await putDevice(userKey, newDevice(visitorId, true))
    const user = await mergeStep(link.value.linkedTo, visitorId, link.value.pending, input)
    const cleared: ProfileLink = { kind: 'link', linkedTo: link.value.linkedTo }
    try {
      return { link: await putLink(visitorId, cleared, { ifVersion: link.version }), user }
    } catch (error) {
      if (!isConflict(error)) throw error
      return { link, user }
    }
  }

  function resolved(profileId: string, user: Versioned<Profile>): ResolvedProfile {
    return { profileId, profile: user.value, version: user.version, linked: true }
  }

  function unlinked(visitorId: string): ResolvedProfile {
    return { profileId: VISITOR_PREFIX + visitorId, profile: null, version: null, linked: false }
  }

  async function refreshLink(visitorId: string, link: Versioned<ProfileLink>): Promise<void> {
    if (!expiry.linkNeedsRefresh(link.expiresAt, clock.now(), retention)) return
    const userKey = userKeyOf(link.value.linkedTo)
    const existing = await device(userKey, visitorId)
    await putDevice(userKey, existing ?? newDevice(visitorId, false))
    await ignoreConflict(() => putLink(visitorId, link.value, { ifVersion: link.version }))
  }

  async function resolveVisitor(visitorId: string, input: MergeInput): Promise<ResolvedProfile> {
    const profileId = VISITOR_PREFIX + visitorId
    const doc = await read(profileId)
    if (doc === null) return unlinked(visitorId)
    if (!isLink(doc.value)) return { profileId, profile: doc.value, version: doc.version, linked: false }
    const link = asLink(doc)
    if (link.value.pending !== undefined) {
      const completed = await completePending(visitorId, link, input)
      return resolved(link.value.linkedTo, completed.user)
    }
    const user = await readProfile(link.value.linkedTo)
    if (user === null) {
      const key = keys.profile(profileId)
      await ignoreConflict(() => store.delete(key.pk, key.sk, { ifVersion: link.version }))
      return unlinked(visitorId)
    }
    await refreshLink(visitorId, link)
    return resolved(link.value.linkedTo, user)
  }

  async function resolveUser(userKey: string): Promise<ResolvedProfile> {
    const profileId = USER_PREFIX + userKey
    const doc = await readProfile(profileId)
    return { profileId, profile: doc?.value ?? null, version: doc?.version ?? null, linked: false }
  }

  async function linkOnce(visitorId: string, userKey: string, input: MergeInput): Promise<ResolvedProfile> {
    const target = USER_PREFIX + userKey
    const doc = await read(VISITOR_PREFIX + visitorId)
    if (doc !== null && !isLink(doc.value)) {
      const pending: ProfileLink = { kind: 'link', linkedTo: target, pending: doc.value }
      const written = await putLink(visitorId, pending, { ifVersion: doc.version })
      return resolved(target, (await completePending(visitorId, written, input)).user)
    }
    let current = doc === null ? null : asLink(doc)
    if (current?.value.pending !== undefined) {
      const completed = await completePending(visitorId, current, input)
      if (current.value.linkedTo === target) return resolved(target, completed.user)
      current = completed.link
    }
    if (current?.value.linkedTo !== target) {
      // The device record goes first here: without a pending snapshot no later resolver would write it.
      await putDevice(userKey, newDevice(visitorId, false))
      const repointed: ProfileLink = { kind: 'link', linkedTo: target }
      await putLink(
        visitorId,
        repointed,
        current === null ? { ifAbsent: true } : { ifVersion: current.version },
      )
    }
    return resolved(target, await mergeStep(target, visitorId, undefined, input))
  }

  function link(visitorId: string, userKey: string, input: MergeInput): Promise<ResolvedProfile> {
    return retryOnConflict(() => linkOnce(visitorId, userKey, input))
  }

  async function device(userKey: string, visitorId: string): Promise<DeviceRecord | null> {
    const doc = await readDocument(store, keys.device(userKey, visitorId), deviceRecordSchema, 'device')
    return doc?.value ?? null
  }

  function deviceRange(userKey: string, page: DevicePageRequest): { skFrom?: string; skTo?: string } {
    const range = keys.devices(userKey)
    const deviceSk = (visitorId: string): string => keys.device(userKey, visitorId).sk
    let skFrom = range.skFrom
    if (page.from !== undefined) skFrom = deviceSk(page.from)
    if (page.after !== undefined) skFrom = deviceSk(page.after) + KEY_SUCCESSOR
    const skTo = page.through === undefined ? range.skTo : deviceSk(page.through) + KEY_SUCCESSOR
    return { ...(skFrom === undefined ? {} : { skFrom }), ...(skTo === undefined ? {} : { skTo }) }
  }

  async function devices(userKey: string, page: DevicePageRequest): Promise<DevicePage> {
    const range = keys.devices(userKey)
    const result = await store.query<unknown>(range.pk, {
      ...deviceRange(userKey, page),
      limit: page.limit,
      ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
    })
    return {
      items: result.items.map((item) => decode(deviceRecordSchema, 'device', item).value),
      cursor: result.cursor,
    }
  }

  async function deleteLink(visitorId: string, profileId: string): Promise<boolean> {
    const key = keys.profile(VISITOR_PREFIX + visitorId)
    const doc = await read(VISITOR_PREFIX + visitorId)
    if (doc === null || !isLink(doc.value) || doc.value.linkedTo !== profileId) return false
    return ignoreConflict(() => store.delete(key.pk, key.sk, { ifVersion: doc.version }))
  }

  async function deleteDevice(userKey: string, visitorId: string): Promise<void> {
    const key = keys.device(userKey, visitorId)
    await store.delete(key.pk, key.sk)
  }

  async function deleteProfile(profileId: string): Promise<void> {
    const key = keys.profile(profileId)
    await store.delete(key.pk, key.sk)
  }

  return {
    read,
    resolveVisitor,
    resolveUser,
    commit,
    link,
    device,
    devices,
    deleteLink,
    deleteDevice,
    deleteProfile,
  }
}
