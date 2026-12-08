import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createFirestoreStore, firestoreDocumentId, openFirestoreStore } from '../../src/drivers/firestore.js'
import { TransientStoreError } from '../../src/kernel/ports/document-store.js'
import type { StoreArgumentError } from '../../src/kernel/ports/document-store.js'
import { createFakeClock } from '../support/fake-clock.js'
import { describeDocumentStore } from '../support/store-contract.js'
import { FakeFirestore, fakeTimestamps } from './fakes/firestore.js'

const noSleep = (): Promise<void> => Promise.resolve()

describeDocumentStore('firestore (in-memory fake)', ({ clock }) =>
  createFirestoreStore({
    client: new FakeFirestore(),
    collection: 'ayumi',
    clock,
    timestamps: fakeTimestamps,
    ownsClient: true,
    sleep: noSleep,
  }),
)

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST
const useEmulator = process.env.AYUMI_TEST_FIRESTORE_EMULATOR === '1' && emulatorHost !== undefined

describe.runIf(useEmulator)('firestore emulator', () => {
  describeDocumentStore('firestore (emulator)', ({ clock }) =>
    openFirestoreStore({ database: '(default)', collection: `ayumi-${randomUUID()}` }, clock),
  )
})

function setup(): { fake: FakeFirestore; store: ReturnType<typeof createFirestoreStore>; sleeps: number[] } {
  const fake = new FakeFirestore()
  const sleeps: number[] = []
  const store = createFirestoreStore({
    client: fake,
    collection: 'ayumi',
    clock: createFakeClock(),
    timestamps: fakeTimestamps,
    sleep: (milliseconds) => {
      sleeps.push(milliseconds)
      return Promise.resolve()
    },
  })
  return { fake, store, sleeps }
}

describe('firestore driver', () => {
  it('derives the document id from a hash of the partition and sort key', async () => {
    const { fake, store } = setup()
    await store.put({ pk: 'P#1', sk: 'S', data: { n: 1 }, expiresAt: 4_000_000_000 })
    const stored = fake.read('ayumi', firestoreDocumentId('P#1', 'S'))
    expect(firestoreDocumentId('P#1', 'S')).toMatch(/^[0-9a-f]{64}$/)
    expect(firestoreDocumentId('P#1', 'S')).not.toBe(firestoreDocumentId('P', '1\nS'))
    expect(stored).toMatchObject({ pk: 'P#1', sk: 'S', data: '{"n":1}', version: 1 })
    expect(fakeTimestamps.toSeconds(stored?.expiresAt)).toBe(4_000_000_000)
  })

  it('retries unavailable and aborted errors with back-off', async () => {
    const { fake, store, sleeps } = setup()
    fake.failNext(14)
    fake.failNext(10)
    await store.put({ pk: 'p', sk: 'a', data: { n: 1 } })
    expect(sleeps).toHaveLength(2)
    expect((await store.get('p', 'a'))?.version).toBe(1)
  })

  it('applies an increment once when the commit response of its transaction is lost', async () => {
    const { fake, store } = setup()
    await store.increment('p', 'a', { clicks: 1 })
    fake.loseNextCommit()
    await store.increment('p', 'a', { clicks: 1 })
    fake.loseNextCommit()
    await store.increment('p', 'fresh', { clicks: 1 })
    expect((await store.get<{ clicks: number }>('p', 'a'))?.data.clicks).toBe(2)
    expect((await store.get<{ clicks: number }>('p', 'fresh'))?.data.clicks).toBe(1)
  })

  it('reports conditional puts as written when the commit response is lost', async () => {
    const { fake, store } = setup()
    fake.loseNextCommit()
    const first = await store.put({ pk: 'p', sk: 'a', data: { status: 'published' } }, { ifAbsent: true })
    expect(first.version).toBe(1)
    fake.loseNextCommit()
    const written = await store.put({ pk: 'p', sk: 'a', data: { status: 'paused' } }, { ifVersion: 1 })
    expect(written.version).toBe(2)
    expect((await store.get('p', 'a'))?.data).toEqual({ status: 'paused' })
  })

  function storeOver(fake: FakeFirestore, beforeRetry: () => Promise<void> = () => Promise.resolve()) {
    let pending = true
    return createFirestoreStore({
      client: fake,
      collection: 'ayumi',
      clock: createFakeClock(),
      timestamps: fakeTimestamps,
      sleep: async () => {
        if (!pending) return
        pending = false
        await beforeRetry()
      },
    })
  }

  it('applies an increment once when another writer commits between the lost commit and the retry', async () => {
    const fake = new FakeFirestore()
    const other = storeOver(fake)
    const store = storeOver(fake, () => other.increment('p', 'a', { clicks: 1 }))
    await store.increment('p', 'a', { clicks: 1 })
    fake.loseNextCommit()
    await store.increment('p', 'a', { clicks: 1 })
    expect((await store.get<{ clicks: number }>('p', 'a'))?.data.clicks).toBe(3)
  })

  it('reports the version a put produced when another put commits before the retry', async () => {
    const fake = new FakeFirestore()
    const other = storeOver(fake)
    const store = storeOver(fake, async () => {
      await other.put({ pk: 'p', sk: 'a', data: { n: 3 } }, { ifVersion: 2 })
    })
    await store.put({ pk: 'p', sk: 'a', data: { n: 1 } }, { ifAbsent: true })
    fake.loseNextCommit()
    const written = await store.put({ pk: 'p', sk: 'a', data: { n: 2 } }, { ifVersion: 1 })
    expect(written.version).toBe(2)
    expect(await store.get('p', 'a')).toMatchObject({ data: { n: 3 }, version: 3 })
  })

  it('never applies a retried transaction twice when more writes than the history holds came in between', async () => {
    const fake = new FakeFirestore()
    const other = storeOver(fake)
    const store = storeOver(fake, async () => {
      for (let index = 0; index < 20; index += 1) await other.increment('p', 'a', { clicks: 1 })
    })
    await store.increment('p', 'a', { clicks: 1 })
    fake.loseNextCommit()
    await expect(store.increment('p', 'a', { clicks: 1 })).rejects.toBeInstanceOf(TransientStoreError)
    expect((await store.get<{ clicks: number }>('p', 'a'))?.data.clicks).toBe(22)
    expect(fake.read('ayumi', firestoreDocumentId('p', 'a'))?.w).toHaveLength(16)
  })

  it('gives up after bounded retries with TransientStoreError', async () => {
    const { fake, store } = setup()
    fake.failNext(8, 50)
    await expect(store.get('p', 'a')).rejects.toBeInstanceOf(TransientStoreError)
    expect(fake.operations).toBe(5)
  })

  it('does not retry a missing index or permission failure', async () => {
    const { fake, store, sleeps } = setup()
    fake.failNext(9)
    await expect(store.query('p')).rejects.toBeInstanceOf(TransientStoreError)
    fake.failNext(7)
    await expect(store.get('p', 'a')).rejects.toBeInstanceOf(TransientStoreError)
    expect(sleeps).toHaveLength(0)
  })

  it('treats a document whose stored key differs from the requested key as a failure', async () => {
    const { fake, store } = setup()
    fake.apply('ayumi', [
      {
        kind: 'set',
        id: firestoreDocumentId('p', 'a'),
        fields: { pk: 'p', sk: 'other', data: '{}', version: 1 },
      },
    ])
    await expect(store.get('p', 'a')).rejects.toBeInstanceOf(TransientStoreError)
  })

  it('refuses an expiry beyond the timestamp range', async () => {
    const { store } = setup()
    const error = await store
      .put({ pk: 'p', sk: 'a', data: {}, expiresAt: 300_000_000_000 })
      .catch((caught: unknown) => caught)
    expect((error as StoreArgumentError).reason).toBe('expires_at')
  })

  it('commits batches in chunks below the batch limit', async () => {
    const { fake, store } = setup()
    const docs = Array.from({ length: 1200 }, (_, index) => ({
      pk: 'p',
      sk: `k${String(index).padStart(4, '0')}`,
      data: {},
    }))
    await store.batchPut(docs)
    expect(fake.all('ayumi')).toHaveLength(1200)
    await store.batchDelete(docs.map(({ pk, sk }) => ({ pk, sk })))
    expect(fake.all('ayumi')).toHaveLength(0)
  })

  it('terminates an owned client on close', async () => {
    const fake = new FakeFirestore()
    const store = createFirestoreStore({
      client: fake,
      collection: 'ayumi',
      clock: createFakeClock(),
      timestamps: fakeTimestamps,
      ownsClient: true,
    })
    await store.close()
    await expect(fake.collection('ayumi').doc('x').get()).rejects.toThrow()
  })
})
