import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createMemoryObjectStore } from '../../src/drivers/object-memory.js'
import { openDirectoryObjectStore } from '../../src/drivers/object-directory.js'
import { ObjectStoreError } from '../../src/kernel/ports/object-store.js'
import { TEST_OBJECT_METADATA, describeObjectStore } from '../support/object-store-contract.js'
import { createSeededRandom } from '../support/seeded-random.js'

const roots: string[] = []

function freshRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'ayumi-objects-'))
  roots.push(root)
  return join(root, 'objects')
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

describeObjectStore('memory', () => createMemoryObjectStore())
describeObjectStore('directory', () =>
  openDirectoryObjectStore({ path: freshRoot(), random: createSeededRandom(3) }),
)

describe('directory object store', () => {
  it('creates the directories with mode 0700 and the files with mode 0600', async () => {
    const path = freshRoot()
    const store = await openDirectoryObjectStore({ path, random: createSeededRandom(1) })
    await store.put('images/a.png', Uint8Array.from([1]), TEST_OBJECT_METADATA)
    expect(statSync(path).mode & 0o777).toBe(0o700)
    expect(statSync(join(path, 'images')).mode & 0o777).toBe(0o700)
    expect(statSync(join(path, 'images', 'a.png')).mode & 0o777).toBe(0o600)
  })

  it('leaves no temporary file behind and never shows a partly written file under its key', async () => {
    const path = freshRoot()
    const store = await openDirectoryObjectStore({ path, random: createSeededRandom(2) })
    await store.put('images/a.png', new Uint8Array(100_000).fill(7), TEST_OBJECT_METADATA)
    expect(readdirSync(join(path, 'images'))).toEqual(['a.png'])
    writeFileSync(join(path, 'images', '.tmp-left-over'), 'partial')
    expect(await store.get('images/a.png')).toEqual(new Uint8Array(100_000).fill(7))
  })

  it('reports a file it cannot use as a failure that is not transient', async () => {
    const path = freshRoot()
    const store = await openDirectoryObjectStore({ path, random: createSeededRandom(4) })
    await store.put('images/a.png', Uint8Array.from([1]), TEST_OBJECT_METADATA)
    const error = await store
      .put('images/a.png/b.png', Uint8Array.from([1]), TEST_OBJECT_METADATA)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ObjectStoreError)
    expect((error as Error).name).toBe('ObjectStoreError')
  })
})
