import {
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_NAME_UNITS,
  MAX_IMAGE_SIDE,
  imageFileName,
  imageTypeSchema,
  operatorIdSchema,
} from '@ayumi-cx/core'
import type { ImageState, ImageType } from '@ayumi-cx/core'
import { z } from 'zod'
import type { Clock } from '../kernel/ports/clock.js'
import { ConditionFailedError, TransientStoreError } from '../kernel/ports/document-store.js'
import type { DocumentStore, StoredDocument } from '../kernel/ports/document-store.js'
import type { ObjectMetadata, ObjectStore } from '../kernel/ports/object-store.js'
import {
  StorageLimitError,
  StoredDataError,
  ignoreConflict,
  isConflict,
  queryAll,
  retryOnConflict,
} from './documents.js'
import { keys } from './keys.js'

export const IMAGE_PENDING_TAKEOVER_MS = 10 * 60 * 1000
export const IMAGE_GUARD_SETTLE_MS = 30_000
export const IMAGE_CACHE_TTL_MS = 60_000
export const IMAGE_CACHE_MAX_BYTES = 32 * 1_048_576
export const IMAGE_MISSING_TTL_MS = 30_000
export const IMAGE_MISSING_MAX_ENTRIES = 1024
export const IMAGE_CACHE_CONTROL = 'public, max-age=31536000, s-maxage=86400, immutable'

const CONTENT_TYPES: Readonly<Record<ImageType, string>> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

const sideSchema = z.int().min(1).max(MAX_IMAGE_SIDE)
const imageRecordSchema = z.strictObject({
  name: z.string().min(1).max(MAX_IMAGE_NAME_UNITS),
  type: imageTypeSchema,
  state: z.enum(['pending', 'stored', 'deleting']),
  stateAt: z.int().min(0),
  bytes: z.int().min(1).max(MAX_IMAGE_BYTES),
  width: sideSchema,
  height: sideSchema,
  createdAt: z.string().min(1).max(64),
  createdBy: operatorIdSchema,
})
const guardSchema = z.strictObject({
  count: z.int().min(0),
  bytes: z.int().min(0),
  imageId: z.string(),
  at: z.int().min(0),
})

type ImageRecordData = z.infer<typeof imageRecordSchema>

export interface NewImage {
  readonly id: string
  readonly name: string
  readonly type: ImageType
  readonly bytes: number
  readonly width: number
  readonly height: number
  readonly createdAt: string
  readonly createdBy: string
}

export interface StoredImage extends NewImage {
  readonly state: ImageState
  readonly stateAt: number
  readonly version: number
}

export interface ImageUsage {
  readonly count: number
  readonly bytes: number
}

export interface ImageLibrary {
  readonly totalBytes: number
  readonly writable: boolean
  list(): Promise<StoredImage[]>
  get(id: string): Promise<StoredImage | null>
  store(image: NewImage, bytes: Uint8Array, previous: StoredImage | null): Promise<StoredImage>
  remove(image: StoredImage): Promise<void>
  read(id: string, type: ImageType): Promise<Uint8Array | null>
}

export interface ImageLibraryDependencies {
  readonly store: DocumentStore
  readonly objects: ObjectStore | null
  readonly clock: Clock
  readonly totalBytes: number
}

export function imageObjectKey(id: string, type: ImageType): string {
  return `images/${imageFileName(id, type)}`
}

export function imageContentType(type: ImageType): string {
  return CONTENT_TYPES[type]
}

export function imageContentDisposition(id: string, type: ImageType): string {
  return `attachment; filename="${imageFileName(id, type)}"`
}

export function imageObjectMetadata(id: string, type: ImageType): ObjectMetadata {
  return {
    contentType: imageContentType(type),
    cacheControl: IMAGE_CACHE_CONTROL,
    contentDisposition: imageContentDisposition(id, type),
  }
}

export function isRunningUpload(image: StoredImage, now: number): boolean {
  return image.state === 'pending' && now - image.stateAt < IMAGE_PENDING_TAKEOVER_MS
}

export function usageOf(images: readonly Pick<StoredImage, 'bytes'>[]): ImageUsage {
  return { count: images.length, bytes: images.reduce((sum, image) => sum + image.bytes, 0) }
}

function toStoredImage(doc: StoredDocument<unknown>): StoredImage {
  const parsed = imageRecordSchema.safeParse(doc.data)
  if (!parsed.success) throw new StoredDataError('image')
  return { id: doc.sk, ...parsed.data, version: doc.version }
}

function recordOf(image: NewImage, state: ImageState, stateAt: number): ImageRecordData {
  return {
    name: image.name,
    type: image.type,
    state,
    stateAt,
    bytes: image.bytes,
    width: image.width,
    height: image.height,
    createdAt: image.createdAt,
    createdBy: image.createdBy,
  }
}

interface CachedBytes {
  readonly bytes: Uint8Array
  readonly expiresAt: number
}

interface DeliveryCache {
  read(key: string, load: () => Promise<Uint8Array | null>): Promise<Uint8Array | null>
  forget(key: string): void
}

function createDeliveryCache(clock: Clock): DeliveryCache {
  const present = new Map<string, CachedBytes>()
  const missing = new Map<string, number>()
  let held = 0

  function drop(key: string): void {
    const entry = present.get(key)
    if (entry !== undefined) held -= entry.bytes.length
    present.delete(key)
    missing.delete(key)
  }

  function keep(key: string, bytes: Uint8Array): void {
    drop(key)
    for (const [oldest] of present) {
      if (held + bytes.length <= IMAGE_CACHE_MAX_BYTES) break
      drop(oldest)
    }
    present.set(key, { bytes, expiresAt: clock.now() + IMAGE_CACHE_TTL_MS })
    held += bytes.length
  }

  function remember(key: string): void {
    drop(key)
    const [oldest] = missing.keys()
    if (missing.size >= IMAGE_MISSING_MAX_ENTRIES && oldest !== undefined) missing.delete(oldest)
    missing.set(key, clock.now() + IMAGE_MISSING_TTL_MS)
  }

  function cached(key: string): Uint8Array | null | undefined {
    const now = clock.now()
    const entry = present.get(key)
    if (entry !== undefined && entry.expiresAt > now) {
      present.delete(key)
      present.set(key, entry)
      return entry.bytes
    }
    const until = missing.get(key)
    if (until !== undefined && until > now) return null
    drop(key)
    return undefined
  }

  return {
    async read(key, load): Promise<Uint8Array | null> {
      const hit = cached(key)
      if (hit !== undefined) return hit
      const bytes = await load()
      if (bytes === null) remember(key)
      else keep(key, bytes)
      return bytes
    },
    forget: drop,
  }
}

export function createImageLibrary(deps: ImageLibraryDependencies): ImageLibrary {
  const { store, objects, clock } = deps
  const totalBytes = objects === null ? 0 : deps.totalBytes
  const cache = createDeliveryCache(clock)

  function requireObjects(): ObjectStore {
    if (objects === null || totalBytes === 0) throw new StorageLimitError('images')
    return objects
  }

  async function list(): Promise<StoredImage[]> {
    return (await queryAll(store, keys.images())).map(toStoredImage)
  }

  async function get(id: string): Promise<StoredImage | null> {
    const key = keys.image(id)
    const doc = await store.get<unknown>(key.pk, key.sk)
    return doc === null ? null : toStoredImage(doc)
  }

  async function guard(imageId: string, added: number, enforce: boolean): Promise<void> {
    await retryOnConflict(async () => {
      const key = keys.imageGuard()
      const doc = await store.get<unknown>(key.pk, key.sk)
      const images = await list()
      const listed = usageOf(images)
      const others = usageOf(images.filter((image) => image.id !== imageId))
      const now = clock.now()
      const reserved = doc === null ? null : guardSchema.safeParse(doc.data)
      const unsettled =
        reserved?.success === true &&
        reserved.data.imageId !== imageId &&
        (reserved.data.count !== listed.count || reserved.data.bytes !== listed.bytes) &&
        now - reserved.data.at < IMAGE_GUARD_SETTLE_MS
      // Another image's change has reserved the guard and is not visible in the list yet.
      if (unsettled) throw new ConditionFailedError()
      const next = added > 0 ? { count: others.count + 1, bytes: others.bytes + added } : others
      if (enforce && (next.count > MAX_IMAGES || next.bytes > totalBytes))
        throw new StorageLimitError('images')
      const data = { ...next, imageId, at: now }
      await store.put({ ...key, data }, doc === null ? { ifAbsent: true } : { ifVersion: doc.version })
    })
  }

  async function writeRecord(
    image: NewImage,
    state: ImageState,
    condition: { ifAbsent: true } | { ifVersion: number },
  ): Promise<StoredImage> {
    const data = recordOf(image, state, clock.now())
    try {
      return toStoredImage(await store.put({ ...keys.image(image.id), data }, condition))
    } catch (error) {
      if (isConflict(error)) throw new TransientStoreError({ cause: error })
      throw error
    }
  }

  async function settleStored(
    image: NewImage,
    pending: StoredImage,
    objectKey: string,
  ): Promise<StoredImage> {
    try {
      return await writeRecord(image, 'stored', { ifVersion: pending.version })
    } catch (error) {
      if ((await get(image.id)) === null) await requireObjects().delete(objectKey)
      throw error
    }
  }

  return {
    totalBytes,
    writable: objects !== null && totalBytes > 0,
    list,
    get,

    async store(image, bytes, previous): Promise<StoredImage> {
      const target = requireObjects()
      await guard(image.id, image.bytes, true)
      const condition = previous === null ? ({ ifAbsent: true } as const) : { ifVersion: previous.version }
      const pending = await writeRecord(image, 'pending', condition)
      const objectKey = imageObjectKey(image.id, image.type)
      await target.put(objectKey, bytes, imageObjectMetadata(image.id, image.type))
      const stored = await settleStored(image, pending, objectKey)
      cache.forget(objectKey)
      return stored
    },

    async remove(image): Promise<void> {
      const target = objects
      if (target === null) throw new StorageLimitError('images')
      await guard(image.id, 0, false)
      const deleting = await writeRecord(image, 'deleting', { ifVersion: image.version })
      const objectKey = imageObjectKey(image.id, image.type)
      await target.delete(objectKey)
      cache.forget(objectKey)
      const key = keys.image(image.id)
      await ignoreConflict(() => store.delete(key.pk, key.sk, { ifVersion: deleting.version }))
    },

    read(id, type): Promise<Uint8Array | null> {
      const objectKey = imageObjectKey(id, type)
      if (objects === null) return Promise.resolve(null)
      return cache.read(objectKey, () => objects.get(objectKey))
    },
  }
}
