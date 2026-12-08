import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createMemoryStore } from '../../src/drivers/memory.js'
import { SQLITE_MEMORY_PATH, createSqliteStore } from '../../src/drivers/sqlite.js'
import { StoreArgumentError, TransientStoreError } from '../../src/kernel/ports/document-store.js'
import { createFakeClock } from '../support/fake-clock.js'
import { describeDocumentStore } from '../support/store-contract.js'

const directory = mkdtempSync(join(tmpdir(), 'ayumi-api-sqlite-'))
let files = 0

function nextFile(): string {
  files += 1
  return join(directory, `store-${files}.sqlite`)
}

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})

describeDocumentStore('memory', ({ clock }) => createMemoryStore({ clock }))
describeDocumentStore('sqlite in memory', ({ clock }) =>
  createSqliteStore({ path: SQLITE_MEMORY_PATH, clock }),
)
describeDocumentStore('sqlite file', ({ clock }) => createSqliteStore({ path: nextFile(), clock }))

describe('sqlite driver', () => {
  it('keeps documents across a reopen of the file', async () => {
    const clock = createFakeClock()
    const path = nextFile()
    const first = createSqliteStore({ path, clock })
    await first.put({ pk: 'p', sk: 'a', data: { n: 1 } })
    await first.put({ pk: 'p', sk: 'a', data: { n: 2 } })
    await first.close()
    const second = createSqliteStore({ path, clock })
    expect(await second.get('p', 'a')).toEqual({ pk: 'p', sk: 'a', data: { n: 2 }, version: 2 })
    await second.close()
  })

  it('creates the file readable and writable by its owner only', async () => {
    const path = nextFile()
    const store = createSqliteStore({ path, clock: createFakeClock() })
    await store.put({ pk: 'p', sk: 'a', data: {} })
    expect(statSync(path).mode & 0o777).toBe(0o600)
    await store.close()
  })

  it('lets two connections to one file take turns, and exactly one conditional write wins', async () => {
    const clock = createFakeClock()
    const path = nextFile()
    const left = createSqliteStore({ path, clock })
    const right = createSqliteStore({ path, clock })
    const results = await Promise.allSettled([
      left.put({ pk: 'p', sk: 'a', data: { n: 1 } }, { ifAbsent: true }),
      right.put({ pk: 'p', sk: 'a', data: { n: 2 } }, { ifAbsent: true }),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    await left.increment('p', 'counter', { n: 1 })
    await right.increment('p', 'counter', { n: 1 })
    expect((await left.get('p', 'counter'))?.data).toEqual({ n: 2 })
    await left.close()
    await right.close()
  })

  it('removes expired rows from the file when their partition is read', async () => {
    const clock = createFakeClock()
    const path = nextFile()
    const store = createSqliteStore({ path, clock })
    const expiry = Math.floor(clock.now() / 1000) + 1
    await store.batchPut(
      Array.from({ length: 50 }, (_, n) => ({ pk: 'p', sk: `k${n}`, data: { n }, expiresAt: expiry })),
    )
    await store.put({ pk: 'p', sk: 'kept', data: {} })
    clock.advance(2_000)
    expect((await store.query('p')).items.map((item) => item.sk)).toEqual(['kept'])
    clock.advance(-2_000)
    expect((await store.query('p')).items.map((item) => item.sk)).toEqual(['kept'])
    await store.close()
  })

  it('reports a path that cannot be opened as a transient store error without the path', () => {
    const path = join(directory, 'missing-directory', 'store.sqlite')
    let thrown: unknown
    try {
      createSqliteStore({ path, clock: createFakeClock() })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(TransientStoreError)
    expect((thrown as Error).message).not.toContain('missing-directory')
  })

  it('refuses every operation after close', async () => {
    for (const store of [
      createSqliteStore({ path: SQLITE_MEMORY_PATH, clock: createFakeClock() }),
      createMemoryStore({ clock: createFakeClock() }),
    ]) {
      await store.close()
      await expect(store.get('p', 'a')).rejects.toBeInstanceOf(StoreArgumentError)
      await expect(store.put({ pk: 'p', sk: 'a', data: {} })).rejects.toBeInstanceOf(StoreArgumentError)
      await expect(store.query('p')).rejects.toBeInstanceOf(StoreArgumentError)
    }
  })
})
