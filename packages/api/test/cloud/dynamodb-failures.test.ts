import {
  BatchWriteItemCommand,
  GetItemCommand,
  PutItemCommand,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb'
import type { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DYNAMODB_BATCH_SIZE, createDynamoStore } from '../../src/drivers/dynamodb.js'
import {
  ConditionFailedError,
  StoreArgumentError,
  TransientStoreError,
} from '../../src/kernel/ports/document-store.js'
import { createFakeClock } from '../support/fake-clock.js'
import { startLocalDynamo } from './dynalite-server.js'
import type { LocalDynamo } from './dynalite-server.js'

const TABLE = 'ayumi-failure-data'
let local: LocalDynamo
let partition = 0

beforeAll(async () => {
  local = await startLocalDynamo()
  await local.createTable(TABLE)
})

afterAll(async () => {
  await local.stop()
})

function failure(name: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(`simulated ${name}`), { name }, extra)
}

type Send = (command: unknown) => Promise<unknown>

function setup(): {
  client: DynamoDBClient
  original: Send
  sleeps: number[]
  store: ReturnType<typeof createDynamoStore>
  pk: string
} {
  const client = local.client()
  const original = client.send.bind(client) as Send
  const sleeps: number[] = []
  const store = createDynamoStore({
    client,
    table: TABLE,
    clock: createFakeClock(),
    sleep: (milliseconds) => {
      sleeps.push(milliseconds)
      return Promise.resolve()
    },
  })
  partition += 1
  return { client, original, sleeps, store, pk: `failures#${String(partition)}` }
}

function failFirst(
  client: DynamoDBClient,
  original: Send,
  errors: Error[],
  kind?: new (...args: never[]) => unknown,
) {
  const pending = [...errors]
  return vi.spyOn(client, 'send').mockImplementation(((command: unknown) => {
    const matches = kind === undefined || command instanceof kind
    const next = matches ? pending.shift() : undefined
    if (next !== undefined) return Promise.reject(next)
    return original(command)
  }) as never)
}

function loseFirstResponse(
  client: DynamoDBClient,
  original: Send,
  kind: new (...args: never[]) => unknown,
): void {
  let lost = false
  vi.spyOn(client, 'send').mockImplementation((async (command: unknown) => {
    const response = await original(command)
    if (!lost && command instanceof kind) {
      lost = true
      throw failure('TimeoutError')
    }
    return response
  }) as never)
}

describe('dynamodb driver: responses lost after the write was applied', () => {
  it('counts an increment once when the response of its overlay update is lost', async () => {
    const { client, original, store, pk } = setup()
    await store.increment(pk, 'c', { clicks: 1 })
    await store.increment(pk, 'c', { clicks: 1 })
    loseFirstResponse(client, original, UpdateItemCommand)
    await store.increment(pk, 'c', { clicks: 1 })
    expect((await store.get<{ clicks: number }>(pk, 'c'))?.data.clicks).toBe(3)
  })

  it('counts the first overlay update once when its response is lost', async () => {
    const { client, original, store, pk } = setup()
    await store.increment(pk, 'c', { clicks: 1 })
    loseFirstResponse(client, original, UpdateItemCommand)
    await store.increment(pk, 'c', { clicks: 1 })
    expect((await store.get<{ clicks: number }>(pk, 'c'))?.data.clicks).toBe(2)
  })

  it('counts a creating increment once when its response is lost', async () => {
    const { client, original, store, pk } = setup()
    loseFirstResponse(client, original, PutItemCommand)
    await store.increment(pk, 'c', { clicks: 1 })
    expect((await store.get<{ clicks: number }>(pk, 'c'))?.data.clicks).toBe(1)
  })

  it('reports a version-conditional put as written when its response is lost', async () => {
    const { client, original, store, pk } = setup()
    const first = await store.put({ pk, sk: 'a', data: { status: 'published' } }, { ifAbsent: true })
    loseFirstResponse(client, original, UpdateItemCommand)
    const written = await store.put({ pk, sk: 'a', data: { status: 'paused' } }, { ifVersion: first.version })
    expect(written.version).toBe(2)
    expect((await store.get(pk, 'a'))?.data).toEqual({ status: 'paused' })
  })

  it('reports a create-if-absent put as written when its response is lost', async () => {
    const { client, original, store, pk } = setup()
    loseFirstResponse(client, original, PutItemCommand)
    const written = await store.put({ pk, sk: 'a', data: { n: 1 } }, { ifAbsent: true })
    expect(written.version).toBe(1)
  })

  it('still refuses a conditional put whose replay meets another writer', async () => {
    const { client, original, store, pk } = setup()
    const first = await store.put({ pk, sk: 'a', data: { n: 1 } })
    vi.spyOn(client, 'send').mockImplementation((async (command: unknown) => {
      if (command instanceof UpdateItemCommand) {
        vi.mocked(client.send).mockImplementation(original as never)
        await store.put({ pk, sk: 'a', data: { n: 2 } })
        throw failure('TimeoutError')
      }
      return original(command)
    }) as never)
    const error = await store
      .put({ pk, sk: 'a', data: { n: 3 } }, { ifVersion: first.version })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ConditionFailedError)
    expect((await store.get(pk, 'a'))?.data).toEqual({ n: 2 })
  })
})

function loseFirstResponseThen(
  client: DynamoDBClient,
  original: Send,
  kind: new (...args: never[]) => unknown,
  between: () => Promise<void>,
): void {
  vi.spyOn(client, 'send').mockImplementation((async (command: unknown) => {
    const response = await original(command)
    if (!(command instanceof kind)) return response
    vi.mocked(client.send).mockImplementation(original as never)
    await between()
    throw failure('TimeoutError')
  }) as never)
}

async function storedHistory(client: DynamoDBClient, pk: string, sk: string): Promise<unknown[]> {
  const output = await client.send(
    new GetItemCommand({ TableName: TABLE, Key: { pk: { S: pk }, sk: { S: sk } }, ConsistentRead: true }),
  )
  return output.Item?.w?.L ?? []
}

function wideDeltas(value: number): Record<string, number> {
  return Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`f${String(index)}`, value]))
}

describe('dynamodb driver: another writer lands between a lost response and its replay', () => {
  it('counts an overlay increment once when another increment lands before the replay', async () => {
    const { client, original, store, pk } = setup()
    await store.increment(pk, 'c', { clicks: 1 })
    await store.increment(pk, 'c', { clicks: 1 })
    loseFirstResponseThen(client, original, UpdateItemCommand, () => store.increment(pk, 'c', { clicks: 1 }))
    await store.increment(pk, 'c', { clicks: 1 })
    expect((await store.get<{ clicks: number }>(pk, 'c'))?.data.clicks).toBe(4)
  })

  it('counts the first overlay update once when another increment lands before the replay', async () => {
    const { client, original, store, pk } = setup()
    await store.increment(pk, 'c', { clicks: 1 })
    loseFirstResponseThen(client, original, UpdateItemCommand, () => store.increment(pk, 'c', { clicks: 1 }))
    await store.increment(pk, 'c', { clicks: 1 })
    expect((await store.get<{ clicks: number }>(pk, 'c'))?.data.clicks).toBe(3)
  })

  it('counts a rewriting increment once when another rewrite lands before the replay', async () => {
    const { client, original, store, pk } = setup()
    await store.increment(pk, 'c', wideDeltas(1))
    loseFirstResponseThen(client, original, UpdateItemCommand, () => store.increment(pk, 'c', wideDeltas(1)))
    await store.increment(pk, 'c', wideDeltas(1))
    const data = (await store.get<Record<string, number>>(pk, 'c'))?.data
    expect(data?.f0).toBe(3)
    expect(data?.f20).toBe(3)
  })

  it('reports a version-conditional put as written when another put lands before the replay', async () => {
    const { client, original, store, pk } = setup()
    const first = await store.put({ pk, sk: 'a', data: { n: 1 } }, { ifAbsent: true })
    loseFirstResponseThen(client, original, UpdateItemCommand, async () => {
      await store.put({ pk, sk: 'a', data: { n: 3 } }, { ifVersion: 2 })
    })
    const written = await store.put({ pk, sk: 'a', data: { n: 2 } }, { ifVersion: first.version })
    expect(written.version).toBe(2)
    expect(await store.get(pk, 'a')).toMatchObject({ data: { n: 3 }, version: 3 })
  })

  it('never applies a replay twice when more writes than the history holds landed in between', async () => {
    const { client, original, store, pk } = setup()
    await store.increment(pk, 'c', { clicks: 1 })
    await store.increment(pk, 'c', { clicks: 1 })
    loseFirstResponseThen(client, original, UpdateItemCommand, async () => {
      for (let index = 0; index < 30; index += 1) await store.increment(pk, 'c', { clicks: 1 })
    })
    const outcome = await store.increment(pk, 'c', { clicks: 1 }).catch((error: unknown) => error)
    if (outcome !== undefined) expect(outcome).toBeInstanceOf(TransientStoreError)
    expect((await store.get<{ clicks: number }>(pk, 'c'))?.data.clicks).toBe(33)
  })

  it('keeps the write history of an item bounded', async () => {
    const { client, store, pk } = setup()
    for (let index = 0; index < 60; index += 1) await store.increment(pk, 'c', { clicks: 1 })
    let version = (await store.put({ pk, sk: 'a', data: { n: 0 } }, { ifAbsent: true })).version
    for (let index = 1; index <= 60; index += 1) {
      version = (await store.put({ pk, sk: 'a', data: { n: index } }, { ifVersion: version })).version
    }
    expect((await store.get<{ clicks: number }>(pk, 'c'))?.data.clicks).toBe(60)
    expect(version).toBe(61)
    for (const sk of ['a', 'c']) {
      const history = await storedHistory(client, pk, sk)
      expect(history.length).toBeGreaterThanOrEqual(16)
      expect(history.length).toBeLessThanOrEqual(32)
    }
  })
})

describe('dynamodb driver failures', () => {
  it('retries throttling with back-off and then succeeds', async () => {
    const { client, original, sleeps, store, pk } = setup()
    const spy = failFirst(client, original, [
      failure('ProvisionedThroughputExceededException'),
      failure('ThrottlingException'),
      failure('InternalServerError'),
    ])
    await store.put({ pk, sk: 'a', data: { n: 1 } })
    expect(spy).toHaveBeenCalledTimes(4)
    expect(sleeps).toHaveLength(3)
    for (const [index, value] of sleeps.entries()) expect(value).toBeLessThan(25 * 2 ** (index + 1))
    expect((await store.get(pk, 'a'))?.version).toBe(1)
  })

  it('retries network failures and server errors', async () => {
    const { client, original, store, pk } = setup()
    failFirst(client, original, [
      failure('Error', { code: 'ECONNRESET' }),
      failure('UnknownError', { $metadata: { httpStatusCode: 503 } }),
    ])
    expect(await store.get(pk, 'missing')).toBeNull()
  })

  it('gives up after a bounded number of attempts with TransientStoreError', async () => {
    const { client, original, sleeps, store, pk } = setup()
    const spy = failFirst(
      client,
      original,
      Array.from({ length: 20 }, () => failure('ThrottlingException')),
    )
    const error = await store.get(pk, 'a').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(TransientStoreError)
    expect(spy).toHaveBeenCalledTimes(5)
    expect(sleeps).toHaveLength(4)
  })

  it('does not retry a failure that cannot heal and reports it as transient without its message', async () => {
    const { client, original, sleeps, store, pk } = setup()
    const spy = failFirst(client, original, [failure('AccessDeniedException')])
    const error = await store.get(pk, 'a').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(TransientStoreError)
    expect((error as Error).message).not.toContain('AccessDenied')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(sleeps).toHaveLength(0)
  })

  it('maps an item-size rejection to data_too_large', async () => {
    const { client, original, store, pk } = setup()
    failFirst(
      client,
      original,
      [failure('ValidationException', { message: 'Item size has exceeded the maximum allowed size' })],
      PutItemCommand,
    )
    const error = await store
      .put({ pk, sk: 'a', data: { n: 1 } }, { ifAbsent: true })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(StoreArgumentError)
    expect((error as StoreArgumentError).reason).toBe('data_too_large')
  })

  it('maps a failed condition to ConditionFailedError without retrying', async () => {
    const { client, store, pk } = setup()
    await store.put({ pk, sk: 'a', data: { n: 1 } })
    const spy = vi.spyOn(client, 'send')
    await expect(store.put({ pk, sk: 'a', data: { n: 2 } }, { ifVersion: 7 })).rejects.toBeInstanceOf(
      ConditionFailedError,
    )
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  it('splits batches into chunks of 25 and retries unprocessed items until every one is written', async () => {
    const { client, original, sleeps, store, pk } = setup()
    const sizes: number[] = []
    let withheld = 0
    vi.spyOn(client, 'send').mockImplementation((async (command: unknown) => {
      if (!(command instanceof BatchWriteItemCommand)) return original(command)
      const requests = command.input.RequestItems?.[TABLE] ?? []
      sizes.push(requests.length)
      if (withheld < 3 && requests.length > 1) {
        withheld += 1
        const keep = requests.slice(0, 2)
        await original(new BatchWriteItemCommand({ RequestItems: { [TABLE]: keep } }))
        return { UnprocessedItems: { [TABLE]: requests.slice(2) } }
      }
      return original(command)
    }) as never)
    const docs = Array.from({ length: 60 }, (_, index) => ({
      pk,
      sk: `k${String(index).padStart(2, '0')}`,
      data: { index },
    }))
    await store.batchPut(docs)
    expect(Math.max(...sizes)).toBe(DYNAMODB_BATCH_SIZE)
    expect(sizes.length).toBeGreaterThan(3)
    expect(sleeps.length).toBeGreaterThanOrEqual(3)
    const stored = await store.query(pk, { limit: 1000 })
    expect(stored.items).toHaveLength(60)
    await store.batchDelete(docs.map(({ sk }) => ({ pk, sk })))
    expect((await store.query(pk)).items).toHaveLength(0)
  })

  it('fails with TransientStoreError when unprocessed items never drain', async () => {
    const { client, original, store, pk } = setup()
    vi.spyOn(client, 'send').mockImplementation(((command: unknown) => {
      if (!(command instanceof BatchWriteItemCommand)) return original(command)
      return Promise.resolve({ UnprocessedItems: command.input.RequestItems })
    }) as never)
    await expect(store.batchPut([{ pk, sk: 'a', data: {} }])).rejects.toBeInstanceOf(TransientStoreError)
  })

  it('stores the expiry as a number attribute for the table time-to-live and data as a string', async () => {
    const { original, store, pk } = setup()
    await store.put({ pk, sk: 'a', data: { n: 1 }, expiresAt: 4_000_000_000 })
    const output = (await original(
      new GetItemCommand({ TableName: TABLE, Key: { pk: { S: pk }, sk: { S: 'a' } }, ConsistentRead: true }),
    )) as { Item: Record<string, unknown> }
    expect(output.Item.expiresAt).toEqual({ N: '4000000000' })
    expect(output.Item.data).toEqual({ S: '{"n":1}' })
  })

  it('increments up to 20 fields in place and more fields with a conditional rewrite', async () => {
    const { client, store, pk } = setup()
    await store.put({ pk, sk: 'a', data: { first: 1, label: 'kept' } })
    const spy = vi.spyOn(client, 'send')
    await store.increment(pk, 'a', { first: 1, second: 2 })
    await store.increment(pk, 'a', { first: 1, second: 2 })
    const wide = Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`w${String(index)}`, 1]))
    await store.increment(pk, 'a', wide)
    await store.increment(pk, 'a', { first: 1 })
    spy.mockRestore()
    const stored = await store.get<Record<string, unknown>>(pk, 'a')
    expect(stored?.version).toBe(5)
    expect(stored?.data).toMatchObject({ first: 4, second: 4, label: 'kept', w0: 1, w20: 1 })
    expect(JSON.stringify(stored?.data).startsWith('{"first":4,"label":"kept"')).toBe(true)
  })

  it('refuses an increment that would overflow the number type', async () => {
    const { client, original, store, pk } = setup()
    await store.increment(pk, 'a', { n: 1 })
    await store.increment(pk, 'a', { n: 1 })
    failFirst(
      client,
      original,
      [failure('ValidationException', { message: 'Number overflow' })],
      UpdateItemCommand,
    )
    const error = await store.increment(pk, 'a', { n: 1 }).catch((caught: unknown) => caught)
    expect((error as StoreArgumentError).reason).toBe('delta')
  })

  it('refuses every operation after close', async () => {
    const { store, pk } = setup()
    await store.close()
    const error = await store.get(pk, 'a').catch((caught: unknown) => caught)
    expect((error as StoreArgumentError).reason).toBe('closed')
  })
})
