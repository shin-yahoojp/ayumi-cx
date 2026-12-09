import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { describe, expect, it } from 'vitest'
import { createAzureBlobObjectStore } from '../../src/drivers/object-azure-blob.js'
import { createGcsObjectStore } from '../../src/drivers/object-gcs.js'
import type { FetchFunction } from '../../src/drivers/object-http.js'
import { createS3ObjectStore } from '../../src/drivers/object-s3.js'
import type { S3ObjectClient } from '../../src/drivers/object-s3.js'
import { MAX_OBJECT_BYTES } from '../../src/kernel/ports/object-store.js'
import type { ObjectStore } from '../../src/kernel/ports/object-store.js'
import { TEST_OBJECT_METADATA, describeObjectStore } from '../support/object-store-contract.js'

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    return (error as Error).name
  }
  throw new Error('expected the call to be rejected')
}

interface SentRequest {
  url: string
  method: string
  headers: Record<string, string>
  body: Uint8Array | null
}

function fakeHttpStorage(prefix: string): { fetch: FetchFunction; sent: SentRequest[] } {
  const objects = new Map<string, Uint8Array>()
  const sent: SentRequest[] = []
  const fetch: FetchFunction = (url, init) => {
    const headers = { ...(init.headers as Record<string, string>) }
    const body = init.body instanceof Uint8Array ? Uint8Array.from(init.body) : null
    sent.push({ url, method: init.method ?? 'GET', headers, body })
    const key = url.slice(prefix.length)
    if (init.method === 'PUT') {
      objects.set(key, body ?? new Uint8Array(0))
      return Promise.resolve(new Response(null, { status: 201 }))
    }
    const found = objects.get(key)
    if (init.method === 'DELETE') {
      objects.delete(key)
      return Promise.resolve(new Response(null, { status: found === undefined ? 404 : 202 }))
    }
    if (found === undefined) return Promise.resolve(new Response('missing', { status: 404 }))
    return Promise.resolve(new Response(Uint8Array.from(found), { status: 200 }))
  }
  return { fetch, sent }
}

function answering(
  status: number,
  body: BodyInit | null = null,
  headers: Record<string, string> = {},
): FetchFunction {
  return () => Promise.resolve(new Response(body, { status, headers }))
}

const hanging: FetchFunction = () => new Promise(() => undefined)
const token = (): Promise<string> => Promise.resolve('test-token')

const GCS_PREFIX = 'https://storage.googleapis.com/ayumi-uploads/'
const BLOB_PREFIX = 'https://account.blob.example.net/uploads/'

function gcs(fetch: FetchFunction, timeoutMs?: number): ObjectStore {
  return createGcsObjectStore({
    bucket: 'ayumi-uploads',
    token,
    fetch,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  })
}

function blob(
  fetch: FetchFunction,
  endpoint = 'https://account.blob.example.net/',
  timeoutMs?: number,
): ObjectStore {
  return createAzureBlobObjectStore({
    endpoint,
    container: 'uploads',
    token,
    fetch,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  })
}

describeObjectStore('gcs over a fake service', () => gcs(fakeHttpStorage(GCS_PREFIX).fetch))
describeObjectStore('azure-blob over a fake service', () => blob(fakeHttpStorage(BLOB_PREFIX).fetch))

describe('gcs and azure-blob requests', () => {
  it('sends the metadata and the token to Cloud Storage', async () => {
    const service = fakeHttpStorage(GCS_PREFIX)
    const store = gcs(service.fetch)
    await store.put('images/a.png', Uint8Array.from([1]), TEST_OBJECT_METADATA)
    await store.get('images/a.png')
    await store.delete('images/a.png')
    expect(service.sent.map((request) => [request.method, request.url])).toEqual([
      ['PUT', `${GCS_PREFIX}images/a.png`],
      ['GET', `${GCS_PREFIX}images/a.png`],
      ['DELETE', `${GCS_PREFIX}images/a.png`],
    ])
    expect(service.sent[0]?.headers).toEqual({
      authorization: 'Bearer test-token',
      'content-type': 'image/png',
      'cache-control': TEST_OBJECT_METADATA.cacheControl,
      'content-disposition': TEST_OBJECT_METADATA.contentDisposition,
    })
  })

  it('sends a block blob with its properties and the service version to Blob Storage', async () => {
    const service = fakeHttpStorage(BLOB_PREFIX)
    await blob(service.fetch).put('images/a.png', Uint8Array.from([1]), TEST_OBJECT_METADATA)
    expect(service.sent[0]?.headers).toEqual({
      authorization: 'Bearer test-token',
      'x-ms-version': '2023-11-03',
      'x-ms-blob-type': 'BlockBlob',
      'content-type': 'image/png',
      'x-ms-blob-content-type': 'image/png',
      'x-ms-blob-cache-control': TEST_OBJECT_METADATA.cacheControl,
      'x-ms-blob-content-disposition': TEST_OBJECT_METADATA.contentDisposition,
    })
  })

  it('builds the same blob URL with and without the final slash of the endpoint', async () => {
    for (const endpoint of ['https://account.blob.example.net', 'https://account.blob.example.net/']) {
      const service = fakeHttpStorage(BLOB_PREFIX)
      await blob(service.fetch, endpoint).get('images/a.png')
      expect(service.sent[0]?.url).toBe(`${BLOB_PREFIX}images/a.png`)
    }
  })

  it.each([
    [500, 'TransientObjectStoreError'],
    [503, 'TransientObjectStoreError'],
    [429, 'TransientObjectStoreError'],
    [408, 'TransientObjectStoreError'],
    [403, 'ObjectStoreError'],
    [400, 'ObjectStoreError'],
  ])('maps an answer %i to %s', async (status, name) => {
    for (const store of [gcs(answering(status)), blob(answering(status))]) {
      expect(await failure(store.put('images/a.png', Uint8Array.from([1]), TEST_OBJECT_METADATA))).toBe(name)
      expect(await failure(store.get('images/a.png'))).toBe(name)
      expect(await failure(store.delete('images/a.png'))).toBe(name)
    }
  })

  it('treats a lost connection and a failing token source as transient', async () => {
    const broken: FetchFunction = () => Promise.reject(new TypeError('fetch failed'))
    expect(await failure(gcs(broken).get('images/a.png'))).toBe('TransientObjectStoreError')
    const noToken = createGcsObjectStore({
      bucket: 'ayumi-uploads',
      token: () => Promise.reject(new Error('metadata server unreachable')),
      fetch: fakeHttpStorage(GCS_PREFIX).fetch,
    })
    expect(await failure(noToken.get('images/a.png'))).toBe('TransientObjectStoreError')
  })

  it('gives up a call after its deadline as transient', async () => {
    expect(await failure(gcs(hanging, 5).get('images/a.png'))).toBe('TransientObjectStoreError')
    expect(await failure(blob(hanging, undefined, 5).delete('images/a.png'))).toBe(
      'TransientObjectStoreError',
    )
  })

  it('refuses a stored object larger than 4 MiB', async () => {
    const declared = answering(200, 'x', { 'content-length': String(MAX_OBJECT_BYTES + 1) })
    expect(await failure(gcs(declared).get('images/a.png'))).toBe('ObjectStoreError')
    const actual = answering(200, new Uint8Array(MAX_OBJECT_BYTES + 1))
    expect(await failure(blob(actual).get('images/a.png'))).toBe('ObjectStoreError')
  })

  it('refuses a redirect instead of following it', async () => {
    const service = fakeHttpStorage(GCS_PREFIX)
    await gcs(service.fetch).get('images/a.png')
    expect(service.sent).toHaveLength(1)
    let redirect: RequestRedirect | undefined
    const capture: FetchFunction = (_url, init) => {
      redirect = init.redirect
      return Promise.resolve(new Response(null, { status: 404 }))
    }
    await blob(capture).get('images/a.png')
    expect(redirect).toBe('error')
  })
})

type SentCommand = PutObjectCommand | GetObjectCommand | DeleteObjectCommand

function fakeS3(): { client: S3ObjectClient; sent: SentCommand[] } {
  const objects = new Map<string, Uint8Array>()
  const sent: SentCommand[] = []
  const missing = Object.assign(new Error('missing'), {
    name: 'NoSuchKey',
    $metadata: { httpStatusCode: 404 },
  })
  const client: S3ObjectClient = {
    send(command) {
      sent.push(command)
      const key = command.input.Key ?? ''
      if (command instanceof PutObjectCommand) {
        objects.set(key, Uint8Array.from(command.input.Body as Uint8Array))
        return Promise.resolve({})
      }
      if (command instanceof DeleteObjectCommand) {
        objects.delete(key)
        return Promise.resolve({})
      }
      const found = objects.get(key)
      if (found === undefined) return Promise.reject(missing)
      const copy = Uint8Array.from(found)
      return Promise.resolve({
        ContentLength: copy.length,
        Body: { transformToByteArray: () => Promise.resolve(copy) },
      })
    },
    destroy: () => undefined,
  }
  return { client, sent }
}

function failingS3(error: Error): S3ObjectClient {
  return { send: () => Promise.reject(error), destroy: () => undefined }
}

describeObjectStore('s3 over a fake client', () =>
  createS3ObjectStore({ client: fakeS3().client, bucket: 'ayumi-uploads' }),
)

describe('s3 requests', () => {
  it('writes the metadata as the properties of the object', async () => {
    const fake = fakeS3()
    const store = createS3ObjectStore({ client: fake.client, bucket: 'ayumi-uploads' })
    await store.put('images/a.png', Uint8Array.from([1]), TEST_OBJECT_METADATA)
    expect(fake.sent[0]?.input).toMatchObject({
      Bucket: 'ayumi-uploads',
      Key: 'images/a.png',
      ContentType: 'image/png',
      CacheControl: TEST_OBJECT_METADATA.cacheControl,
      ContentDisposition: TEST_OBJECT_METADATA.contentDisposition,
    })
  })

  it.each([
    [{ name: 'InternalError', $metadata: { httpStatusCode: 500 } }, 'TransientObjectStoreError'],
    [{ name: 'SlowDown', $metadata: { httpStatusCode: 503 } }, 'TransientObjectStoreError'],
    [{ name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }, 'ObjectStoreError'],
    [{ name: 'TimeoutError' }, 'TransientObjectStoreError'],
  ])('maps %o to %s', async (shape, name) => {
    const store = createS3ObjectStore({
      client: failingS3(Object.assign(new Error('failed'), shape)),
      bucket: 'ayumi-uploads',
    })
    expect(await failure(store.put('images/a.png', Uint8Array.from([1]), TEST_OBJECT_METADATA))).toBe(name)
  })

  it('answers null for a missing object and gives up a hanging call', async () => {
    const store = createS3ObjectStore({ client: fakeS3().client, bucket: 'ayumi-uploads' })
    expect(await store.get('images/none.png')).toBeNull()
    const slow = createS3ObjectStore({
      client: { send: () => new Promise(() => undefined), destroy: () => undefined },
      bucket: 'ayumi-uploads',
      timeoutMs: 5,
    })
    expect(await failure(slow.get('images/a.png'))).toBe('TransientObjectStoreError')
  })

  it('refuses a stored object larger than 4 MiB without reading it', async () => {
    let read = false
    const client: S3ObjectClient = {
      send: () =>
        Promise.resolve({
          ContentLength: MAX_OBJECT_BYTES + 1,
          Body: {
            transformToByteArray: () => {
              read = true
              return Promise.resolve(new Uint8Array(0))
            },
          },
        }),
      destroy: () => undefined,
    }
    const store = createS3ObjectStore({ client, bucket: 'ayumi-uploads' })
    expect(await failure(store.get('images/a.png'))).toBe('ObjectStoreError')
    expect(read).toBe(false)
  })

  it('uses the GetObject command for reads', async () => {
    const fake = fakeS3()
    const store = createS3ObjectStore({ client: fake.client, bucket: 'ayumi-uploads' })
    await store.get('images/a.png')
    expect(fake.sent[0]).toBeInstanceOf(GetObjectCommand)
  })
})
