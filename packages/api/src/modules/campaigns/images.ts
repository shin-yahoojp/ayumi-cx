import {
  IMAGE_TYPES,
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DATA_UNITS,
  MAX_IMAGE_PIXELS,
  MAX_IMAGE_SIDE,
  base64Decode,
  hasPermission,
  imageDeleteQuerySchema,
  imageIdSchema,
  imageIdsIn,
  imageListQuerySchema,
  imagePath,
  imageUploadSchema,
  inspectImage,
  sha256Hex,
} from '@ayumi-cx/core'
import type { Definition, Image, ImageList, ImageProblem, Scalar } from '@ayumi-cx/core'
import { getOperator } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError, rateLimited, validationFailed } from '../../kernel/http/errors.js'
import { json, noContent, page, parseBody, parseParam, parseQuery } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { requireOperator } from '../../kernel/security/access.js'
import { isRunningUpload, usageOf } from '../../storage/images.js'
import type { StoredImage } from '../../storage/images.js'
import type { ModuleDeps } from '../deps.js'
import { audited, auditDenied, isRecentlyAuthenticated, nowStamp } from './shared.js'

export const IMAGE_WRITES = Object.freeze({ burst: 30, refillPerSecond: 1 })

const IMAGE_CURSOR_PATTERN = /^i1\.([0-9]{1,3})$/

function offsetOf(cursor: string | undefined): number {
  if (cursor === undefined) return 0
  const match = IMAGE_CURSOR_PATTERN.exec(cursor)
  if (match?.[1] === undefined) throw validationFailed('cursor', 'is not a valid cursor')
  return Number(match[1])
}

function newestFirst(left: StoredImage, right: StoredImage): number {
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

function imageTarget(image: Pick<StoredImage, 'id' | 'name'>): { type: string; id: string; label: string } {
  return { type: 'image', id: image.id, label: image.name }
}

function problemError(problem: ImageProblem): ApiError {
  if (problem === 'too_large') return new ApiError('payload_too_large')
  if (problem === 'unsupported_type') return new ApiError('unsupported_media_type')
  return validationFailed('data', problem)
}

export function definitionImageIds(definition: Definition): string[] {
  const ids = new Set<string>()
  for (const variant of definition.variants) {
    for (const id of imageIdsIn(variant.content.html, variant.content.css)) ids.add(id)
  }
  return [...ids].sort()
}

export async function unstoredImages(deps: ModuleDeps, definition: Definition): Promise<string[]> {
  const named = definitionImageIds(definition)
  if (named.length === 0) return []
  const stored = new Set(
    (await deps.images.list()).filter((image) => image.state === 'stored').map((image) => image.id),
  )
  return named.filter((id) => !stored.has(id))
}

export async function assertImagesStored(deps: ModuleDeps, definition: Definition): Promise<void> {
  const missing = await unstoredImages(deps, definition)
  if (missing.length === 0) return
  throw new ApiError('validation_failed', {
    details: missing.map((id) => ({ path: 'images', message: id })),
  })
}

async function campaignsNaming(deps: ModuleDeps, id: string): Promise<string[]> {
  const users: string[] = []
  for (const item of await deps.repositories.campaigns.listAll({ archived: false })) {
    if ((await deps.repositories.campaigns.namedImages(item)).has(id)) users.push(item.record.campaign.id)
  }
  return users
}

function inUse(users: readonly string[]): ApiError {
  return new ApiError('image_in_use', { details: users.map((id) => ({ path: 'campaigns', message: id })) })
}

export function createImageRoutes(deps: ModuleDeps): RouteDefinition[] {
  const limiter = deps.rateLimiter.get('image:write', IMAGE_WRITES)
  const origin = new URL(deps.config.publicUrl).origin

  function take(c: ApiContext): void {
    const decision = limiter.take(getOperator(c).operatorId)
    if (!decision.allowed) throw rateLimited(decision.retryAfterSeconds)
  }

  function view(image: StoredImage): Image {
    return {
      id: image.id,
      name: image.name,
      type: image.type,
      state: image.state,
      bytes: image.bytes,
      width: image.width,
      height: image.height,
      url: `${origin}${imagePath(image.id, image.type)}`,
      createdAt: image.createdAt,
      createdBy: image.createdBy,
    }
  }

  async function list(c: ApiContext): Promise<Response> {
    const query = parseQuery(c, imageListQuerySchema)
    const offset = offsetOf(query.cursor)
    const images = (await deps.images.list()).sort(newestFirst)
    const items = images.slice(offset, offset + query.limit)
    const end = offset + items.length
    const body: ImageList = {
      ...page(items.map(view), end < images.length ? `i1.${String(end)}` : null),
      usage: usageOf(images),
      limits: {
        maxFileBytes: MAX_IMAGE_BYTES,
        maxSide: MAX_IMAGE_SIDE,
        maxPixels: MAX_IMAGE_PIXELS,
        maxCount: MAX_IMAGES,
        maxTotalBytes: deps.images.totalBytes,
        types: [...IMAGE_TYPES],
      },
    }
    return json(c, body)
  }

  async function upload(c: ApiContext): Promise<Response> {
    const input = parseBody(c, imageUploadSchema)
    if (input.data.length > MAX_IMAGE_DATA_UNITS) throw new ApiError('payload_too_large')
    take(c)
    const bytes = base64Decode(input.data)
    if (bytes === null) throw validationFailed('data', 'is not base64')
    const inspection = inspectImage(bytes)
    if (!inspection.ok) throw problemError(inspection.problem)
    if (!deps.images.writable) throw new ApiError('limit_exceeded')
    const id = await sha256Hex(bytes)
    const existing = await deps.images.get(id)
    if (existing?.state === 'stored') return json(c, { image: view(existing), created: false })
    if (existing?.state === 'deleting') throw new ApiError('invalid_state')
    if (existing !== null && isRunningUpload(existing, deps.clock.now())) throw new ApiError('unavailable')
    if (existing === null) {
      const users = await campaignsNaming(deps, id)
      if (users.length > 0) throw inUse(users)
    }
    const { type, width, height } = inspection
    const image = {
      id,
      name: input.name,
      type,
      bytes: bytes.length,
      width,
      height,
      createdAt: nowStamp(deps),
      createdBy: getOperator(c).operatorId,
    }
    const subject = {
      action: 'image.upload',
      target: imageTarget(image),
      details: { type, bytes: bytes.length, width, height },
    }
    const stored = await audited(deps, c, subject, () => deps.images.store(image, bytes, existing))
    return json(c, { image: view(stored), created: true }, 201)
  }

  async function authorizeForce(c: ApiContext, id: string): Promise<void> {
    const principal = getOperator(c)
    const subject = { action: 'image.delete', target: { type: 'image', id } }
    if (!hasPermission(principal.role, 'campaign:archive')) {
      await auditDenied(deps, c, subject)
      throw new ApiError('forbidden')
    }
    if (!isRecentlyAuthenticated(principal, deps.clock.now())) {
      await auditDenied(deps, c, subject)
      throw new ApiError('reauth_required')
    }
  }

  async function remove(c: ApiContext): Promise<Response> {
    const id = parseParam(c, 'id', imageIdSchema)
    const forced = parseQuery(c, imageDeleteQuerySchema).force ?? false
    if (forced) await authorizeForce(c, id)
    take(c)
    if (deps.objectStore === null) throw new ApiError('invalid_state')
    const image = await deps.images.get(id)
    if (image === null) throw new ApiError('not_found')
    if (isRunningUpload(image, deps.clock.now())) throw new ApiError('unavailable')
    const users = await campaignsNaming(deps, id)
    if (users.length > 0 && !forced) throw inUse(users)
    const details: Record<string, Scalar> = { bytes: image.bytes, forced }
    if (forced) details.campaigns = users.join(',')
    const subject = { action: 'image.delete', target: imageTarget(image), details }
    await audited(deps, c, subject, () => deps.images.remove(image))
    return noContent(c)
  }

  const writeAccess = requireOperator('campaign:write')
  return [
    { method: 'GET', path: '/v1/admin/images', access: requireOperator('campaign:read'), handler: list },
    { method: 'POST', path: '/v1/admin/images', access: writeAccess, body: 'large-json', handler: upload },
    { method: 'DELETE', path: '/v1/admin/images/:id', access: writeAccess, handler: remove },
  ]
}
