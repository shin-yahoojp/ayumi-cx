import type { ObjectStore } from '../kernel/ports/object-store.js'
import type { ObjectCallOptions } from './object-calls.js'
import { createHttpObjectStore } from './object-http.js'
import type { FetchFunction, TokenSource } from './object-http.js'

const STORAGE_SCOPE = 'https://storage.azure.com/.default'
const SERVICE_VERSION = '2023-11-03'

export interface AzureBlobObjectStoreOptions extends ObjectCallOptions {
  readonly endpoint: string
  readonly container: string
  readonly token: TokenSource
  readonly fetch: FetchFunction
}

function encodedKey(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/')
}

export function createAzureBlobObjectStore(options: AzureBlobObjectStoreOptions): ObjectStore {
  const container = encodeURIComponent(options.container)
  return createHttpObjectStore({
    ...options,
    urlOf: (key) => new URL(`/${container}/${encodedKey(key)}`, options.endpoint).href,
    baseHeaders: { 'x-ms-version': SERVICE_VERSION },
    putHeaders: (metadata) => ({
      'x-ms-blob-type': 'BlockBlob',
      'content-type': metadata.contentType,
      'x-ms-blob-content-type': metadata.contentType,
      'x-ms-blob-cache-control': metadata.cacheControl,
      'x-ms-blob-content-disposition': metadata.contentDisposition,
    }),
  })
}

export async function openAzureBlobObjectStore(endpoint: string, container: string): Promise<ObjectStore> {
  const { DefaultAzureCredential } = await import('@azure/identity')
  const credential = new DefaultAzureCredential()
  const token: TokenSource = async () => {
    const issued = await credential.getToken(STORAGE_SCOPE)
    return issued.token
  }
  return createAzureBlobObjectStore({ endpoint, container, token, fetch: (url, init) => fetch(url, init) })
}
