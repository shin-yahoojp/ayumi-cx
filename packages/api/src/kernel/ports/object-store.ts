export interface ObjectMetadata {
  readonly contentType: string
  readonly cacheControl: string
  readonly contentDisposition: string
}

export interface ObjectStore {
  put(key: string, bytes: Uint8Array, metadata: ObjectMetadata): Promise<void>
  get(key: string): Promise<Uint8Array | null>
  delete(key: string): Promise<void>
  close(): Promise<void>
}

export const MAX_OBJECT_BYTES = 4_194_304
export const OBJECT_CALL_TIMEOUT_MS = 10_000
export const OBJECT_KEY_PATTERN = /^[a-z0-9][a-z0-9._=-]{0,127}(?:\/[a-z0-9][a-z0-9._=-]{0,127}){0,3}$/

export class ObjectStoreError extends Error {
  override readonly name: string = 'ObjectStoreError'
}

export class TransientObjectStoreError extends ObjectStoreError {
  override readonly name: string = 'TransientObjectStoreError'
}

export class ObjectStoreArgumentError extends ObjectStoreError {
  override readonly name: string = 'ObjectStoreArgumentError'
}

export function requireObjectKey(key: string): string {
  if (!OBJECT_KEY_PATTERN.test(key)) throw new ObjectStoreArgumentError('the object key is not accepted')
  return key
}

export function requireObjectBytes(bytes: Uint8Array): Uint8Array {
  if (bytes.length > MAX_OBJECT_BYTES) throw new ObjectStoreArgumentError('the object is too large')
  return bytes
}
