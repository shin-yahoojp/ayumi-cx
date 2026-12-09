import {
  MAX_OBJECT_BYTES,
  ObjectStoreError,
  requireObjectBytes,
  requireObjectKey,
} from '../kernel/ports/object-store.js'
import type { ObjectMetadata, ObjectStore } from '../kernel/ports/object-store.js'
import { asObjectStoreError, statusError, withDeadline } from './object-calls.js'
import type { ObjectCallOptions } from './object-calls.js'

export type FetchFunction = (url: string, init: RequestInit) => Promise<Response>
export type TokenSource = () => Promise<string>

export interface HttpObjectStoreOptions extends ObjectCallOptions {
  readonly urlOf: (key: string) => string
  readonly token: TokenSource
  readonly fetch: FetchFunction
  readonly baseHeaders: Readonly<Record<string, string>>
  readonly putHeaders: (metadata: ObjectMetadata) => Readonly<Record<string, string>>
}

async function readLimited(response: Response): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (declared > MAX_OBJECT_BYTES) throw new ObjectStoreError('the stored object is too large')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length > MAX_OBJECT_BYTES) throw new ObjectStoreError('the stored object is too large')
  return bytes
}

async function discard(response: Response): Promise<void> {
  await response.body?.cancel()
}

export function createHttpObjectStore(options: HttpObjectStoreOptions): ObjectStore {
  async function request(
    key: string,
    method: 'PUT' | 'GET' | 'DELETE',
    signal: AbortSignal,
    extra: Readonly<Record<string, string>> = {},
    body?: Uint8Array,
  ): Promise<Response> {
    const url = options.urlOf(requireObjectKey(key))
    const token = await options.token()
    const headers = { ...options.baseHeaders, ...extra, authorization: `Bearer ${token}` }
    const init: RequestInit = { method, headers, signal, redirect: 'error' }
    if (body !== undefined) init.body = new Uint8Array(body)
    return options.fetch(url, init)
  }

  async function call<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    try {
      return await withDeadline(options, run)
    } catch (error) {
      throw asObjectStoreError(error)
    }
  }

  return {
    put: (key, bytes, metadata) =>
      call(async (signal) => {
        const body = requireObjectBytes(bytes)
        const response = await request(key, 'PUT', signal, options.putHeaders(metadata), body)
        await discard(response)
        if (!response.ok) throw statusError(response.status)
      }),
    get: (key) =>
      call(async (signal) => {
        const response = await request(key, 'GET', signal)
        if (response.status === 404) {
          await discard(response)
          return null
        }
        if (!response.ok) {
          await discard(response)
          throw statusError(response.status)
        }
        return readLimited(response)
      }),
    delete: (key) =>
      call(async (signal) => {
        const response = await request(key, 'DELETE', signal)
        await discard(response)
        if (!response.ok && response.status !== 404) throw statusError(response.status)
      }),
    close: () => Promise.resolve(),
  }
}
