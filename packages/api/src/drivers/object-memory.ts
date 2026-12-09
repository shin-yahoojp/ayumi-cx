import { requireObjectBytes, requireObjectKey } from '../kernel/ports/object-store.js'
import type { ObjectStore } from '../kernel/ports/object-store.js'

function settle<T>(run: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(run())
  })
}

export function createMemoryObjectStore(): ObjectStore {
  const objects = new Map<string, Uint8Array>()
  return {
    put: (key, bytes) =>
      settle(() => {
        objects.set(requireObjectKey(key), Uint8Array.from(requireObjectBytes(bytes)))
      }),
    get: (key) =>
      settle(() => {
        const bytes = objects.get(requireObjectKey(key))
        return bytes === undefined ? null : Uint8Array.from(bytes)
      }),
    delete: (key) =>
      settle(() => {
        objects.delete(requireObjectKey(key))
      }),
    close: () => Promise.resolve(),
  }
}
