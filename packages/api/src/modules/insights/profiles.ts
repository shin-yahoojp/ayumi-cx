import { exportContact } from '../email-contacts.js'
import {
  formatTimestamp,
  MAX_LOOKUP_DEVICES,
  PrivacyError,
  evaluateRule,
  profileEventsRequestSchema,
  profileExportPageSchema,
  profileExportRequestSchema,
  profileLookupRequestSchema,
  profileLookupResponseSchema,
  userKey,
} from '@ayumi-cx/core'
import type {
  CampaignState,
  DeviceRecord,
  Profile,
  ProfileExportPage,
  ProfileLookupResponse,
  RuleGroup,
  Subject,
} from '@ayumi-cx/core'
import { z } from 'zod'
import { getOperator } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError, validationFailed } from '../../kernel/http/errors.js'
import { json, page, parseBody } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { requireOperator } from '../../kernel/security/access.js'
import type { ResolvedProfile } from '../../storage/profiles.js'
import type { ModuleDeps } from '../deps.js'
import { issueHandle, resolveHandle } from './handles.js'
import { USER_PREFIX, VISITOR_PREFIX, historyStateSchema, readHistory } from './history.js'
import type { HistoryState } from './history.js'
import { audit, openProfileCursor, sealProfileCursor } from './shared.js'

export const EXPORT_EVENTS_PER_PAGE = 500
const EXPORT_CURSOR = 'x3'
const EVENTS_CURSOR = 'h2'

const exportCursorSchema = z.strictObject({
  d: z.string().min(1).max(512).nullable(),
  h: historyStateSchema.nullable(),
})

type ExportCursor = z.infer<typeof exportCursorSchema>

function matchesSafely(rule: RuleGroup, profile: Profile, now: number, timezone: string): boolean {
  try {
    return evaluateRule(rule, profile, { now, timezone })
  } catch {
    return false
  }
}

export async function readProfile(deps: ModuleDeps, profileId: string): Promise<Profile | null> {
  const record = await deps.repositories.profiles.read(profileId)
  if (record === null || record.value.kind === 'link') return null
  return record.value
}

async function devicePage(
  deps: ModuleDeps,
  profileId: string,
  cursor: string | undefined,
): Promise<{ items: DeviceRecord[]; cursor: string | null }> {
  if (!profileId.startsWith(USER_PREFIX)) return { items: [], cursor: null }
  return deps.repositories.profiles.devices(profileId.slice(USER_PREFIX.length), {
    limit: MAX_LOOKUP_DEVICES,
    ...(cursor === undefined ? {} : { cursor }),
  })
}

export function profileRoutes(deps: ModuleDeps): RouteDefinition[] {
  const { profiles, segments, campaigns } = deps.repositories

  async function userKeyOf(userId: string): Promise<string> {
    try {
      return await userKey(deps.secrets.keys, userId)
    } catch (error) {
      if (error instanceof PrivacyError) throw validationFailed('subject.userId', 'is not a valid user id')
      throw error
    }
  }

  async function resolveSubject(subject: Subject): Promise<ResolvedProfile> {
    if ('visitorId' in subject) {
      const live = await deps.liveSet.get()
      return profiles.resolveVisitor(subject.visitorId, { live: live.campaigns })
    }
    return profiles.resolveUser(await userKeyOf(subject.userId))
  }

  async function segmentMatches(profile: Profile): Promise<ProfileLookupResponse['segments']> {
    const now = deps.clock.now()
    const all = await segments.list()
    return all.map((segment) => ({
      id: segment.id,
      name: segment.name,
      matches: matchesSafely(segment.rule, profile, now, deps.config.timezone),
    }))
  }

  async function campaignStates(profile: Profile): Promise<ProfileLookupResponse['campaigns']> {
    const live = await deps.liveSet.get()
    const names = new Map(live.campaigns.map((campaign) => [campaign.campaignId, campaign.name]))
    const states: { campaignId: string; name: string; state: CampaignState }[] = []
    for (const campaignId of Object.keys(profile.campaigns)) {
      const state = profile.campaigns[campaignId]
      if (state === undefined) continue
      const name = names.get(campaignId) ?? (await campaigns.get(campaignId))?.campaign.name
      if (name === undefined) continue
      states.push({ campaignId, name, state })
    }
    return states.sort((a, b) => (a.state.lastExposureAt < b.state.lastExposureAt ? 1 : -1))
  }

  async function pushDevicesOf(visitors: readonly string[]): Promise<ProfileExportPage['pushDevices']> {
    const found: NonNullable<ProfileExportPage['pushDevices']> = []
    for (const visitorId of visitors) {
      const device = await deps.repositories.push.device(visitorId)
      if (device === null) continue
      const expiresAt = device.expiresAt === undefined ? null : formatTimestamp(device.expiresAt * 1000)
      if (expiresAt === null) continue
      found.push({ platform: device.value.p, registeredAt: device.value.r, expiresAt })
    }
    return found
  }

  async function lookup(c: ApiContext): Promise<Response> {
    const principal = getOperator(c)
    const { subject } = parseBody(c, profileLookupRequestSchema)
    const resolved = await resolveSubject(subject)
    await audit(deps, c, {
      action: 'profile.lookup',
      profileId: resolved.profileId,
      details: { subject: 'visitorId' in subject ? 'visitor' : 'user', found: resolved.profile !== null },
    })
    const profile = resolved.profile
    if (profile === null) throw new ApiError('not_found')
    const devices = profile.id.startsWith(USER_PREFIX)
      ? await profiles.devices(profile.id.slice(USER_PREFIX.length), { limit: MAX_LOOKUP_DEVICES + 1 })
      : { items: [], cursor: null }
    const response: ProfileLookupResponse = {
      handle: await issueHandle(deps, profile.id, principal.sessionId),
      profile,
      linked: resolved.linked,
      devices: devices.items.slice(0, MAX_LOOKUP_DEVICES),
      moreDevices: devices.items.length > MAX_LOOKUP_DEVICES,
      segments: await segmentMatches(profile),
      campaigns: await campaignStates(profile),
    }
    return json(c, profileLookupResponseSchema.parse(response))
  }

  async function events(c: ApiContext): Promise<Response> {
    const principal = getOperator(c)
    const request = parseBody(c, profileEventsRequestSchema)
    const profileId = await resolveHandle(deps, request.handle, principal.sessionId)
    const scope = { profileId, handle: request.handle }
    const state =
      request.cursor === undefined
        ? null
        : await openProfileCursor(deps, EVENTS_CURSOR, scope, request.cursor, historyStateSchema)
    const history = await readHistory(deps, profileId, { limit: request.limit, state })
    const next =
      history.next === null ? null : await sealProfileCursor(deps, EVENTS_CURSOR, scope, history.next)
    return json(c, page(history.items, next))
  }

  async function exportPage(c: ApiContext): Promise<Response> {
    const principal = getOperator(c)
    const request = parseBody(c, profileExportRequestSchema)
    const profileId = await resolveHandle(deps, request.handle, principal.sessionId)
    const scope = { profileId, handle: request.handle }
    const cursor: ExportCursor | null =
      request.cursor === undefined
        ? null
        : await openProfileCursor(deps, EXPORT_CURSOR, scope, request.cursor, exportCursorSchema)
    await audit(deps, c, { action: 'profile.export', profileId, details: { first: cursor === null } })
    const response: ProfileExportPage = { events: [], nextCursor: null }
    let devicesCursor: string | null = null
    if (cursor === null) {
      const profile = await readProfile(deps, profileId)
      if (profile === null) throw new ApiError('not_found')
      const devices = await devicePage(deps, profileId, undefined)
      if (profileId.startsWith(USER_PREFIX)) {
        const contact = await exportContact(deps, profileId.slice(USER_PREFIX.length))
        if (contact) response.emailSubscription = contact
      }
      response.profile = profile
      response.devices = devices.items
      devicesCursor = devices.cursor
    } else if (cursor.d !== null) {
      const devices = await devicePage(deps, profileId, cursor.d)
      response.devices = devices.items
      devicesCursor = devices.cursor
    }
    const visitors = (response.devices ?? []).map((device) => device.visitorId)
    if (cursor === null && profileId.startsWith(VISITOR_PREFIX))
      visitors.push(profileId.slice(VISITOR_PREFIX.length))
    if (visitors.length > 0) response.pushDevices = await pushDevicesOf(visitors)
    let historyCursor: HistoryState | null = null
    if (cursor === null || cursor.h !== null) {
      const history = await readHistory(deps, profileId, {
        limit: EXPORT_EVENTS_PER_PAGE,
        state: cursor?.h ?? null,
      })
      response.events = history.items
      historyCursor = history.next
    }
    if (devicesCursor !== null || historyCursor !== null) {
      response.nextCursor = await sealProfileCursor(deps, EXPORT_CURSOR, scope, {
        d: devicesCursor,
        h: historyCursor,
      })
    }
    return json(c, profileExportPageSchema.parse(response))
  }

  return [
    {
      method: 'POST',
      path: '/v1/admin/profiles/lookup',
      access: requireOperator('profile:read'),
      body: 'json',
      handler: lookup,
    },
    {
      method: 'POST',
      path: '/v1/admin/profiles/events',
      access: requireOperator('profile:read'),
      body: 'json',
      handler: events,
    },
    {
      method: 'POST',
      path: '/v1/admin/profiles/export',
      access: requireOperator('profile:export', { reauth: true }),
      body: 'json',
      handler: exportPage,
    },
  ]
}
