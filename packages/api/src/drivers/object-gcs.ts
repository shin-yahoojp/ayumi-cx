import type { ObjectStore } from '../kernel/ports/object-store.js'
import type { ObjectCallOptions } from './object-calls.js'
import { createHttpObjectStore } from './object-http.js'
import type { FetchFunction, TokenSource } from './object-http.js'

const STORAGE_ORIGIN = 'https://storage.googleapis.com'
const STORAGE_SCOPE = 'https://www.googleapis.com/auth/devstorage.read_write'

export interface GcsObjectStoreOptions extends ObjectCallOptions {
  readonly bucket: string
  readonly token: TokenSource
  readonly fetch: FetchFunction
}

function encodedKey(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/')
}

export function createGcsObjectStore(options: GcsObjectStoreOptions): ObjectStore {
  const bucket = encodeURIComponent(options.bucket)
  return createHttpObjectStore({
    ...options,
    urlOf: (key) => `${STORAGE_ORIGIN}/${bucket}/${encodedKey(key)}`,
    baseHeaders: {},
    putHeaders: (metadata) => ({
      'content-type': metadata.contentType,
      'cache-control': metadata.cacheControl,
      'content-disposition': metadata.contentDisposition,
    }),
  })
}

export async function openGcsObjectStore(bucket: string): Promise<ObjectStore> {
  const { GoogleAuth } = await import('google-auth-library')
  const auth = new GoogleAuth({ scopes: [STORAGE_SCOPE] })
  const token: TokenSource = async () => {
    const value = await auth.getAccessToken()
    if (typeof value !== 'string' || value === '') throw new Error('no access token was issued')
    return value
  }
  return createGcsObjectStore({ bucket, token, fetch: (url, init) => fetch(url, init) })
}
