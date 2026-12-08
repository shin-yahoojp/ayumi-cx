import { randomUUID } from 'node:crypto'
import { CosmosClient } from '@azure/cosmos'
import { afterAll, describe, expect, it } from 'vitest'
import { COSMOS_WRITE_ATTEMPTS, cosmosItemId, createCosmosStore } from '../../src/drivers/cosmosdb.js'
import type { CosmosContainerHandle } from '../../src/drivers/cosmosdb.js'
import { TransientStoreError } from '../../src/kernel/ports/document-store.js'
import type { StoreArgumentError } from '../../src/kernel/ports/document-store.js'
import { createFakeClock } from '../support/fake-clock.js'
import { describeDocumentStore } from '../support/store-contract.js'
import { FakeCosmosContainer } from './fakes/cosmosdb.js'

const noSleep = (): Promise<void> => Promise.resolve()

describeDocumentStore('cosmosdb (in-memory fake)', ({ clock }) =>
  createCosmosStore({ container: new FakeCosmosContainer(), clock, sleep: noSleep }),
)

const emulatorEndpoint = process.env.AYUMI_TEST_COSMOS_ENDPOINT
const emulatorKey = process.env.AYUMI_TEST_COSMOS_KEY
const useEmulator =
  process.env.AYUMI_TEST_COSMOS_EMULATOR === '1' &&
  emulatorEndpoint !== undefined &&
  emulatorKey !== undefined

describe.runIf(useEmulator)('cosmosdb emulator', () => {
  const clients: CosmosClient[] = []

  afterAll(() => {
    for (const client of clients) client.dispose()
  })

  describeDocumentStore('cosmosdb (emulator)', async ({ clock }) => {
    const client = new CosmosClient({ endpoint: emulatorEndpoint ?? '', key: emulatorKey ?? '' })
    clients.push(client)
    const { database } = await client.databases.createIfNotExists({ id: 'ayumi' })
    const { container } = await database.containers.createIfNotExists({
      id: `ayumi-${randomUUID()}`,
      partitionKey: { paths: ['/pk'] },
      defaultTtl: -1,
    })
    const handle: CosmosContainerHandle = container
    return createCosmosStore({ container: handle, clock })
  })
})

function setup(): {
  fake: FakeCosmosContainer
  store: ReturnType<typeof createCosmosStore>
  sleeps: number[]
} {
  const fake = new FakeCosmosContainer()
  const sleeps: number[] = []
  const clock = createFakeClock()
  const store = createCosmosStore({
    container: fake,
    clock,
    sleep: (milliseconds) => {
      sleeps.push(milliseconds)
      return Promise.resolve()
    },
  })
  return { fake, store, sleeps }
}

describe('cosmosdb driver', () => {
  it('derives the item id from the sort key and recomputes the time-to-live on every write', async () => {
    const { fake, store } = setup()
    const clock = createFakeClock()
    const now = Math.floor(clock.now() / 1000)
    await store.put({ pk: 'P#1', sk: 'S#a', data: { n: 1 }, expiresAt: now + 3600 })
    const id = cosmosItemId('S#a')
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    expect(fake.stored('P#1', id)).toMatchObject({
      pk: 'P#1',
      sk: 'S#a',
      data: '{"n":1}',
      version: 1,
      ttl: 3600,
    })
    await store.increment('P#1', 'S#a', { n: 1 })
    expect(fake.stored('P#1', id)).toMatchObject({ ttl: 3600, data: '{"n":2}', version: 2 })
    await store.put({ pk: 'P#1', sk: 'S#a', data: { n: 3 } })
    expect(fake.stored('P#1', id)).toMatchObject({ ttl: -1, version: 3 })
  })

  it('writes an already expired document with the smallest time-to-live', async () => {
    const { fake, store } = setup()
    await store.batchPut([{ pk: 'p', sk: 'a', data: {}, expiresAt: 0 }])
    expect(fake.stored('p', cosmosItemId('a'))?.ttl).toBe(1)
  })

  it('SEC-43: increments with a read and a replace under If-Match and never with a patch', async () => {
    const { fake, store } = setup()
    await store.put({ pk: 'p', sk: 'a', data: { first: 1, label: 'kept' } })
    const before = fake.operations
    await store.increment('p', 'a', { first: 1, second: 2 })
    expect(fake.operations - before).toBe(2)
    await store.increment('p', 'a', { first: 1, third: 3 })
    const wide = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`w${String(index)}`, 1]))
    await store.increment('p', 'a', wide)
    await store.increment('p', 'fresh', { n: 1 })
    const stored = await store.get<Record<string, unknown>>('p', 'a')
    expect(stored?.version).toBe(4)
    expect(stored?.data).toMatchObject({ first: 3, second: 2, third: 3, label: 'kept', w8: 1 })
    expect(Object.keys(fake.stored('p', cosmosItemId('a')) ?? {}).sort()).toEqual(
      ['_etag', 'data', 'id', 'pk', 'sk', 'ttl', 'version', 'w'].sort(),
    )
    expect(fake.patchCalls).toBe(0)
  })

  it('counts an increment once when the response of its replace is lost', async () => {
    const { fake, store } = setup()
    await store.increment('p', 'a', { clicks: 1 })
    await store.increment('p', 'a', { clicks: 1 })
    fake.loseNextResponse('replace')
    await store.increment('p', 'a', { clicks: 1 })
    expect((await store.get<{ clicks: number }>('p', 'a'))?.data.clicks).toBe(3)
  })

  it('counts a creating increment once when the response of its create is lost', async () => {
    const { fake, store } = setup()
    fake.loseNextResponse('create')
    await store.increment('p', 'a', { clicks: 1 })
    expect((await store.get<{ clicks: number }>('p', 'a'))?.data.clicks).toBe(1)
  })

  it('reports conditional puts as written when their response is lost', async () => {
    const { fake, store } = setup()
    fake.loseNextResponse('create')
    const first = await store.put({ pk: 'p', sk: 'a', data: { status: 'published' } }, { ifAbsent: true })
    expect(first.version).toBe(1)
    fake.loseNextResponse('replace')
    const written = await store.put({ pk: 'p', sk: 'a', data: { status: 'paused' } }, { ifVersion: 1 })
    expect(written.version).toBe(2)
    expect((await store.get('p', 'a'))?.data).toEqual({ status: 'paused' })
  })

  it('counts an increment once when another instance increments before the replay', async () => {
    const { fake, store } = setup()
    const other = createCosmosStore({ container: fake, clock: createFakeClock(), sleep: noSleep })
    await store.increment('p', 'a', { clicks: 1 })
    fake.loseNextResponse('replace', () => other.increment('p', 'a', { clicks: 1 }))
    await store.increment('p', 'a', { clicks: 1 })
    expect((await store.get<{ clicks: number }>('p', 'a'))?.data.clicks).toBe(3)
  })

  it('reports a version-conditional put as written when another put lands before the replay', async () => {
    const { fake, store } = setup()
    const other = createCosmosStore({ container: fake, clock: createFakeClock(), sleep: noSleep })
    await store.put({ pk: 'p', sk: 'a', data: { n: 1 } }, { ifAbsent: true })
    fake.loseNextResponse('replace', async () => {
      await other.put({ pk: 'p', sk: 'a', data: { n: 3 } }, { ifVersion: 2 })
    })
    const written = await store.put({ pk: 'p', sk: 'a', data: { n: 2 } }, { ifVersion: 1 })
    expect(written.version).toBe(2)
    expect(await store.get('p', 'a')).toMatchObject({ data: { n: 3 }, version: 3 })
  })

  it('never applies a replay twice when more writes than the history holds landed in between', async () => {
    const { fake, store } = setup()
    const other = createCosmosStore({ container: fake, clock: createFakeClock(), sleep: noSleep })
    await store.increment('p', 'a', { clicks: 1 })
    fake.loseNextResponse('replace', async () => {
      for (let index = 0; index < 20; index += 1) await other.increment('p', 'a', { clicks: 1 })
    })
    await expect(store.increment('p', 'a', { clicks: 1 })).rejects.toBeInstanceOf(TransientStoreError)
    expect((await store.get<{ clicks: number }>('p', 'a'))?.data.clicks).toBe(22)
    expect(fake.stored('p', cosmosItemId('a'))?.w).toHaveLength(16)
  })

  it('answers a patch with a refusal, as the data role of the deployment does', async () => {
    const { fake } = setup()
    await expect(fake.item(cosmosItemId('a'), 'p').patch()).rejects.toMatchObject({ code: 403 })
    expect(fake.patchCalls).toBe(1)
  })

  it('runs the increments of one instance in turn, so that none of them loses a replace', async () => {
    const { fake, store } = setup()
    await store.put({ pk: 'p', sk: 'a', data: { n: 0 } })
    const before = fake.operations
    await Promise.all(Array.from({ length: 40 }, () => store.increment('p', 'a', { n: 1 })))
    expect(fake.operations - before).toBe(80)
    expect((await store.get('p', 'a'))?.data).toEqual({ n: 40 })
  })

  it('retries an increment that loses the replace to another writer and gives up after the bound', async () => {
    const { fake, store } = setup()
    await store.put({ pk: 'p', sk: 'a', data: { n: 1 } })
    fake.failNextReplace(3)
    await store.increment('p', 'a', { n: 1 })
    expect((await store.get('p', 'a'))?.data).toEqual({ n: 2 })
    fake.failNextReplace(COSMOS_WRITE_ATTEMPTS)
    await expect(store.increment('p', 'a', { n: 1 })).rejects.toBeInstanceOf(TransientStoreError)
    expect((await store.get('p', 'a'))?.data).toEqual({ n: 2 })
    await store.increment('p', 'a', { n: 1 })
    expect((await store.get('p', 'a'))?.data).toEqual({ n: 3 })
  })

  it('lets two instances over one container increment the same document without losing an update', async () => {
    const fake = new FakeCosmosContainer()
    const clock = createFakeClock()
    const first = createCosmosStore({ container: fake, clock, sleep: noSleep })
    const second = createCosmosStore({ container: fake, clock, sleep: noSleep })
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        (index % 2 === 0 ? first : second).increment('p', 'a', { n: 1 }),
      ),
    )
    expect((await first.get('p', 'a'))?.data).toEqual({ n: 12 })
    expect(fake.patchCalls).toBe(0)
  })

  it('retries throttling with back-off and maps the final failure to TransientStoreError', async () => {
    const { fake, store, sleeps } = setup()
    fake.failNext(429, 2)
    await store.put({ pk: 'p', sk: 'a', data: {} })
    expect(sleeps.length).toBeGreaterThanOrEqual(2)
    fake.failNext(503, 50)
    await expect(store.get('p', 'a')).rejects.toBeInstanceOf(TransientStoreError)
  })

  it('does not retry a forbidden request', async () => {
    const { fake, store, sleeps } = setup()
    fake.failNext(403)
    await expect(store.get('p', 'a')).rejects.toBeInstanceOf(TransientStoreError)
    expect(sleeps).toHaveLength(0)
  })

  it('maps an entity-too-large response to data_too_large', async () => {
    const { fake, store } = setup()
    fake.failNext(413)
    const error = await store.get('p', 'a').catch((caught: unknown) => caught)
    expect((error as StoreArgumentError).reason).toBe('data_too_large')
  })

  it('treats an item whose stored key differs from the requested key as a failure', async () => {
    const { fake, store } = setup()
    await store.put({ pk: 'p', sk: 'a', data: {} })
    await fake.items.upsert({
      id: cosmosItemId('b'),
      pk: 'p',
      sk: 'a',
      data: '{}',
      version: 1,
      ttl: -1,
    })
    await expect(store.get('p', 'b')).rejects.toBeInstanceOf(TransientStoreError)
  })
})
