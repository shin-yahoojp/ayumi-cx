import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_OBJECT_BYTES, ObjectStoreArgumentError } from '../../src/kernel/ports/object-store.js'
import type { ObjectMetadata, ObjectStore } from '../../src/kernel/ports/object-store.js'

export type ObjectStoreFactory = () => ObjectStore | Promise<ObjectStore>

export const TEST_OBJECT_METADATA: ObjectMetadata = {
  contentType: 'image/png',
  cacheControl: 'public, max-age=31536000, s-maxage=86400, immutable',
  contentDisposition: 'attachment; filename="x.png"',
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected the call to be rejected')
}

export function describeObjectStore(name: string, factory: ObjectStoreFactory): void {
  describe(`object store contract: ${name}`, () => {
    let store: ObjectStore

    beforeEach(async () => {
      store = await factory()
    })

    afterEach(async () => {
      await store.close()
    })

    it('answers null for a key that does not exist and deletes it without an error', async () => {
      expect(await store.get('images/missing.png')).toBeNull()
      await store.delete('images/missing.png')
    })

    it('stores, reads back and overwrites an object', async () => {
      await store.put('images/a.png', Uint8Array.from([1, 2, 3]), TEST_OBJECT_METADATA)
      expect(await store.get('images/a.png')).toEqual(Uint8Array.from([1, 2, 3]))
      await store.put('images/a.png', Uint8Array.from([4]), TEST_OBJECT_METADATA)
      expect(await store.get('images/a.png')).toEqual(Uint8Array.from([4]))
      await store.put('images/a.png', Uint8Array.from([4]), TEST_OBJECT_METADATA)
      expect(await store.get('images/a.png')).toEqual(Uint8Array.from([4]))
    })

    it('deletes an object', async () => {
      await store.put('images/b.gif', Uint8Array.from([9]), TEST_OBJECT_METADATA)
      await store.delete('images/b.gif')
      expect(await store.get('images/b.gif')).toBeNull()
    })

    it('keeps the bytes it was given and returns a copy', async () => {
      const bytes = Uint8Array.from([5, 6])
      await store.put('images/c.webp', bytes, TEST_OBJECT_METADATA)
      bytes[0] = 0
      const read = await store.get('images/c.webp')
      expect(read).toEqual(Uint8Array.from([5, 6]))
      if (read !== null) read[1] = 0
      expect(await store.get('images/c.webp')).toEqual(Uint8Array.from([5, 6]))
    })

    it.each([
      '',
      '/images/a.png',
      'images/../a.png',
      '../a.png',
      'Images/a.png',
      'images//a.png',
      '.hidden',
      'a/b/c/d/e',
      `images/${'a'.repeat(129)}`,
      'images/a b.png',
    ])('refuses the key %j before anything is sent', async (key) => {
      expect(await rejection(store.put(key, Uint8Array.from([1]), TEST_OBJECT_METADATA))).toBeInstanceOf(
        ObjectStoreArgumentError,
      )
      expect(await rejection(store.get(key))).toBeInstanceOf(ObjectStoreArgumentError)
      expect(await rejection(store.delete(key))).toBeInstanceOf(ObjectStoreArgumentError)
    })

    it('accepts 4 MiB and refuses one byte more', async () => {
      await store.put('images/big.png', new Uint8Array(MAX_OBJECT_BYTES), TEST_OBJECT_METADATA)
      expect((await store.get('images/big.png'))?.length).toBe(MAX_OBJECT_BYTES)
      const error = await rejection(
        store.put('images/bigger.png', new Uint8Array(MAX_OBJECT_BYTES + 1), TEST_OBJECT_METADATA),
      )
      expect(error).toBeInstanceOf(ObjectStoreArgumentError)
      expect(await store.get('images/bigger.png')).toBeNull()
    })
  })
}
