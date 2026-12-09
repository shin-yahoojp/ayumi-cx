import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import {
  MAX_OBJECT_BYTES,
  ObjectStoreError,
  requireObjectBytes,
  requireObjectKey,
} from '../kernel/ports/object-store.js'
import type { ObjectMetadata, ObjectStore } from '../kernel/ports/object-store.js'
import { asObjectStoreError, statusError, withDeadline } from './object-calls.js'
import type { ObjectCallOptions } from './object-calls.js'

type S3Command = PutObjectCommand | GetObjectCommand | DeleteObjectCommand

export interface S3ObjectClient {
  send(command: S3Command, options: { abortSignal: AbortSignal }): Promise<unknown>
  destroy(): void
}

export interface S3ObjectStoreOptions extends ObjectCallOptions {
  readonly client: S3ObjectClient
  readonly bucket: string
}

const MISSING_ERRORS: readonly string[] = ['NoSuchKey', 'NotFound']

function statusOf(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('$metadata' in error)) return 0
  const metadata = error.$metadata
  if (typeof metadata !== 'object' || metadata === null || !('httpStatusCode' in metadata)) return 0
  return typeof metadata.httpStatusCode === 'number' ? metadata.httpStatusCode : 0
}

function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : ''
}

function isMissing(error: unknown): boolean {
  return MISSING_ERRORS.includes(nameOf(error)) || statusOf(error) === 404
}

function s3Error(error: unknown): ObjectStoreError {
  if (error instanceof ObjectStoreError) return error
  const status = statusOf(error)
  if (status > 0) return statusError(status)
  return asObjectStoreError(error)
}

interface ObjectBody {
  readonly ContentLength?: number | undefined
  readonly Body?: { transformToByteArray(): Promise<Uint8Array> } | undefined
}

async function readBody(output: unknown): Promise<Uint8Array> {
  const result = output as ObjectBody
  if (result.ContentLength !== undefined && result.ContentLength > MAX_OBJECT_BYTES) {
    throw new ObjectStoreError('the stored object is too large')
  }
  if (result.Body === undefined) throw new ObjectStoreError('the object store answered without a body')
  const bytes = await result.Body.transformToByteArray()
  if (bytes.length > MAX_OBJECT_BYTES) throw new ObjectStoreError('the stored object is too large')
  return bytes
}

export function createS3ObjectStore(options: S3ObjectStoreOptions): ObjectStore {
  const { client, bucket } = options

  async function call<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    try {
      return await withDeadline(options, run)
    } catch (error) {
      throw s3Error(error)
    }
  }

  return {
    put: (key: string, bytes: Uint8Array, metadata: ObjectMetadata) =>
      call(async (abortSignal) => {
        const command = new PutObjectCommand({
          Bucket: bucket,
          Key: requireObjectKey(key),
          Body: requireObjectBytes(bytes),
          ContentType: metadata.contentType,
          CacheControl: metadata.cacheControl,
          ContentDisposition: metadata.contentDisposition,
        })
        await client.send(command, { abortSignal })
      }),
    get: (key: string) =>
      call(async (abortSignal) => {
        const command = new GetObjectCommand({ Bucket: bucket, Key: requireObjectKey(key) })
        try {
          return await readBody(await client.send(command, { abortSignal }))
        } catch (error) {
          if (isMissing(error)) return null
          throw error
        }
      }),
    delete: (key: string) =>
      call(async (abortSignal) => {
        const command = new DeleteObjectCommand({ Bucket: bucket, Key: requireObjectKey(key) })
        try {
          await client.send(command, { abortSignal })
        } catch (error) {
          if (!isMissing(error)) throw error
        }
      }),
    close(): Promise<void> {
      client.destroy()
      return Promise.resolve()
    },
  }
}

export function openS3ObjectStore(bucket: string, region: string | null): ObjectStore {
  const client = new S3Client({ ...(region === null ? {} : { region }), maxAttempts: 1 })
  return createS3ObjectStore({ client, bucket })
}
