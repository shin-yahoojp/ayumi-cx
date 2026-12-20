import { eraseContact } from '../email-contacts.js'
import { profileEraseRequestSchema, visitorIdSchema } from '@ayumi-cx/core'
import type { DeviceRecord, ProfileEraseResponse } from '@ayumi-cx/core'
import { z } from 'zod'
import { getOperator } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { json, parseBody } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { ConditionFailedError, TransientStoreError } from '../../kernel/ports/document-store.js'
import { requireOperator } from '../../kernel/security/access.js'
import type { ModuleDeps } from '../deps.js'
import { resolveHandle } from './handles.js'
import { USER_PREFIX, VISITOR_PREFIX, deviceSelector, ownSelector } from './history.js'
import { audit, openProfileCursor, sealProfileCursor } from './shared.js'

export const ERASE_PAGE = 500
export const ERASE_BUDGET = 2000
const ERASE_CURSOR = 'e2'
const PROFILE_DELETE_ATTEMPTS = 5

const storeCursorSchema = z.string().min(1).max(512)

const eraseStateSchema = z.discriminatedUnion('s', [
  z.strictObject({ s: z.literal('devices'), v: visitorIdSchema.optional(), c: storeCursorSchema.optional() }),
  z.strictObject({ s: z.literal('own'), c: storeCursorSchema.optional() }),
  z.strictObject({ s: z.literal('profile') }),
])

type EraseState = z.infer<typeof eraseStateSchema>

interface Progress {
  state: EraseState
  erased: number
  budget: number
}

export interface EraseOutcome {
  readonly done: boolean
  readonly state: EraseState
  readonly erased: number
}

function initialState(profileId: string): EraseState {
  return profileId.startsWith(USER_PREFIX) ? { s: 'devices' } : { s: 'own' }
}

async function deleteAnonymousProfile(deps: ModuleDeps, profileId: string): Promise<void> {
  const key = deps.keys.profile(profileId)
  for (let attempt = 0; attempt < PROFILE_DELETE_ATTEMPTS; attempt += 1) {
    const record = await deps.repositories.profiles.read(profileId)
    if (record === null || record.value.kind === 'link') return
    try {
      await deps.store.delete(key.pk, key.sk, { ifVersion: record.version })
      return
    } catch (error) {
      if (!(error instanceof ConditionFailedError)) throw error
    }
  }
  throw new TransientStoreError()
}

// Step 1 of §12.4: the link is gone, or points elsewhere, before the device record that leads to it is removed.
async function deleteLinkOf(deps: ModuleDeps, visitorId: string, profileId: string): Promise<void> {
  const { profiles } = deps.repositories
  for (let attempt = 0; attempt < PROFILE_DELETE_ATTEMPTS; attempt += 1) {
    if (await profiles.deleteLink(visitorId, profileId)) return
    const record = await profiles.read(VISITOR_PREFIX + visitorId)
    if (record === null || record.value.kind !== 'link' || record.value.linkedTo !== profileId) return
  }
  throw new TransientStoreError()
}

async function deleteProfileDocument(deps: ModuleDeps, profileId: string): Promise<void> {
  if (profileId.startsWith(USER_PREFIX)) {
    await deps.repositories.profiles.deleteProfile(profileId)
    await eraseContact(deps, profileId.slice(USER_PREFIX.length))
    return
  }
  await deleteAnonymousProfile(deps, profileId)
}

async function currentDevice(
  deps: ModuleDeps,
  userKey: string,
  state: Extract<EraseState, { s: 'devices' }>,
): Promise<{ device: DeviceRecord; cursor: string | undefined } | null> {
  const { profiles } = deps.repositories
  if (state.v !== undefined) {
    const device = await profiles.device(userKey, state.v)
    if (device !== null) return { device, cursor: state.c }
  }
  const first = await profiles.devices(userKey, { limit: 1 })
  const device = first.items[0]
  return device === undefined ? null : { device, cursor: undefined }
}

async function eraseDeviceStep(deps: ModuleDeps, profileId: string, progress: Progress): Promise<void> {
  const state = progress.state
  if (state.s !== 'devices') return
  const userKey = profileId.slice(USER_PREFIX.length)
  const current = await currentDevice(deps, userKey, state)
  if (current === null) {
    progress.state = { s: 'own' }
    return
  }
  const { device } = current
  const limit = Math.min(ERASE_PAGE, progress.budget)
  const subjects = device.merged ? [profileId, VISITOR_PREFIX + device.visitorId] : [profileId]
  await deps.repositories.exports.recordErasure(subjects)
  const page = await deps.repositories.events.erase(VISITOR_PREFIX + device.visitorId, {
    limit,
    select: deviceSelector(profileId, device),
    ...(current.cursor === undefined ? {} : { cursor: current.cursor }),
  })
  progress.erased += page.erased
  progress.budget -= limit
  if (page.cursor !== null) {
    progress.state = { s: 'devices', v: device.visitorId, c: page.cursor }
    return
  }
  await deleteLinkOf(deps, device.visitorId, profileId)
  await deps.repositories.push.removeDevice(device.visitorId)
  await deps.repositories.profiles.deleteDevice(userKey, device.visitorId)
  progress.state = { s: 'devices' }
}

async function eraseOwnStep(deps: ModuleDeps, profileId: string, progress: Progress): Promise<void> {
  const state = progress.state
  if (state.s !== 'own') return
  const limit = Math.min(ERASE_PAGE, progress.budget)
  await deps.repositories.exports.recordErasure([profileId])
  const page = await deps.repositories.events.erase(profileId, {
    limit,
    select: ownSelector(profileId),
    ...(state.c === undefined ? {} : { cursor: state.c }),
  })
  progress.erased += page.erased
  progress.budget -= limit
  progress.state = page.cursor === null ? { s: 'profile' } : { s: 'own', c: page.cursor }
}

export async function eraseProfile(
  deps: ModuleDeps,
  profileId: string,
  resumeFrom: EraseState | null,
): Promise<EraseOutcome> {
  const progress: Progress = { state: resumeFrom ?? initialState(profileId), erased: 0, budget: ERASE_BUDGET }
  if (progress.state.s === 'devices' && !profileId.startsWith(USER_PREFIX)) progress.state = { s: 'own' }
  while (progress.budget > 0) {
    if (progress.state.s === 'devices') await eraseDeviceStep(deps, profileId, progress)
    else if (progress.state.s === 'own') await eraseOwnStep(deps, profileId, progress)
    else {
      if (profileId.startsWith(VISITOR_PREFIX)) {
        await deps.repositories.push.removeDevice(profileId.slice(VISITOR_PREFIX.length))
      }
      await deleteProfileDocument(deps, profileId)
      return { done: true, state: progress.state, erased: progress.erased }
    }
  }
  return { done: false, state: progress.state, erased: progress.erased }
}

export function erasureRoutes(deps: ModuleDeps): RouteDefinition[] {
  async function erase(c: ApiContext): Promise<Response> {
    const principal = getOperator(c)
    const request = parseBody(c, profileEraseRequestSchema)
    const profileId = await resolveHandle(deps, request.handle, principal.sessionId)
    const scope = { profileId, handle: request.handle }
    const resumeFrom =
      request.cursor === undefined
        ? null
        : await openProfileCursor(deps, ERASE_CURSOR, scope, request.cursor, eraseStateSchema)
    await audit(deps, c, { action: 'profile.erase', profileId, details: { resumed: resumeFrom !== null } })
    let outcome: EraseOutcome
    try {
      outcome = await eraseProfile(deps, profileId, resumeFrom)
    } catch (error) {
      await audit(deps, c, { action: 'profile.erase', outcome: 'failure', profileId }).catch(() => undefined)
      throw error
    }
    const response: ProfileEraseResponse = {
      done: outcome.done,
      cursor: outcome.done ? null : await sealProfileCursor(deps, ERASE_CURSOR, scope, outcome.state),
      erased: outcome.erased,
    }
    return json(c, response)
  }

  return [
    {
      method: 'POST',
      path: '/v1/admin/profiles/erase',
      access: requireOperator('profile:erase', { reauth: true }),
      body: 'json',
      handler: erase,
    },
  ]
}
