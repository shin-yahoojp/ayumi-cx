import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ConditionFailedError,
  InvalidCursorError,
  MAX_DATA_BYTES,
  StoreArgumentError,
} from '../../src/kernel/ports/document-store.js'
import type { DocumentStore, StoredDocument } from '../../src/kernel/ports/document-store.js'
import { createFakeClock } from './fake-clock.js'
import type { FakeClock } from './fake-clock.js'

export interface StoreFactoryContext {
  clock: FakeClock
}

export type StoreFactory = (context: StoreFactoryContext) => DocumentStore | Promise<DocumentStore>

interface Counter {
  n: number
  label?: string
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected the call to be rejected')
}

async function expectArgumentError(promise: Promise<unknown>, reason: string): Promise<void> {
  const error = await rejection(promise)
  expect(error).toBeInstanceOf(StoreArgumentError)
  expect((error as StoreArgumentError).reason).toBe(reason)
}

async function expectConditionFailed(promise: Promise<unknown>): Promise<void> {
  expect(await rejection(promise)).toBeInstanceOf(ConditionFailedError)
}

async function readAll(
  store: DocumentStore,
  pk: string,
  options: { skFrom?: string; skTo?: string; reverse?: boolean; limit: number },
): Promise<{ keys: string[]; pages: number[] }> {
  const keys: string[] = []
  const pages: number[] = []
  let cursor: string | null = null
  for (let page = 0; page < 1000; page += 1) {
    const result: { items: StoredDocument<Counter>[]; cursor: string | null } = await store.query<Counter>(
      pk,
      cursor === null ? options : { ...options, cursor },
    )
    pages.push(result.items.length)
    keys.push(...result.items.map((item) => item.sk))
    cursor = result.cursor
    if (cursor === null) return { keys, pages }
  }
  throw new Error('the query never ended')
}

export function describeDocumentStore(name: string, factory: StoreFactory): void {
  describe(`document store contract: ${name}`, () => {
    let clock: FakeClock
    let store: DocumentStore
    let pk: string

    beforeEach(async () => {
      clock = createFakeClock()
      store = await factory({ clock })
      pk = `contract#${randomUUID()}`
    })

    afterEach(async () => {
      await store.close()
    })

    function nowSeconds(): number {
      return Math.floor(clock.now() / 1000)
    }

    async function seed(keys: readonly string[]): Promise<void> {
      await store.batchPut(keys.map((sk, n) => ({ pk, sk, data: { n } })))
    }

    describe('keys and data', () => {
      it('accepts keys of 1 and 512 printable ASCII bytes', async () => {
        const long = 'k'.repeat(512)
        await store.put({ pk, sk: ' ', data: { n: 1 } })
        await store.put({ pk, sk: long, data: { n: 2 } })
        await store.put({ pk, sk: '~', data: { n: 3 } })
        expect((await store.get<Counter>(pk, ' '))?.data).toEqual({ n: 1 })
        expect((await store.get<Counter>(pk, long))?.data).toEqual({ n: 2 })
        expect((await store.get<Counter>(pk, '~'))?.data).toEqual({ n: 3 })
      })

      it.each([
        ['an empty key', ''],
        ['a key of 513 bytes', 'k'.repeat(513)],
        ['a control character', 'a\u0000b'],
        ['a line break', 'a\nb'],
        ['the delete character', 'a\u007fb'],
        ['a character outside ASCII', 'café'],
      ])('rejects %s in every operation', async (_label, bad) => {
        await expectArgumentError(store.get(pk, bad), 'key')
        await expectArgumentError(store.get(bad, 'sk'), 'key')
        await expectArgumentError(store.put({ pk, sk: bad, data: {} }), 'key')
        await expectArgumentError(store.put({ pk: bad, sk: 'sk', data: {} }), 'key')
        await expectArgumentError(store.delete(pk, bad), 'key')
        await expectArgumentError(store.increment(pk, bad, { n: 1 }), 'key')
        await expectArgumentError(store.query(bad), 'key')
        await expectArgumentError(store.batchPut([{ pk, sk: bad, data: {} }]), 'key')
        await expectArgumentError(store.batchDelete([{ pk, sk: bad }]), 'key')
      })

      it.each([
        ['null', null],
        ['an array', [1, 2]],
        ['a string', 'text'],
        ['a number', 7],
        ['a class instance', new Date(0)],
      ])('rejects data that is %s', async (_label, data) => {
        await expectArgumentError(store.put({ pk, sk: 'a', data }), 'data')
        await expectArgumentError(store.batchPut([{ pk, sk: 'a', data }]), 'data')
        expect(await store.get(pk, 'a')).toBeNull()
      })

      it('stores data of exactly 350 KiB and rejects one byte more', async () => {
        const overhead = JSON.stringify({ text: '' }).length
        const fits = { text: 'x'.repeat(MAX_DATA_BYTES - overhead) }
        const tooLarge = { text: 'x'.repeat(MAX_DATA_BYTES - overhead + 1) }
        await store.put({ pk, sk: 'fits', data: fits })
        expect((await store.get<{ text: string }>(pk, 'fits'))?.data.text.length).toBe(fits.text.length)
        await expectArgumentError(store.put({ pk, sk: 'large', data: tooLarge }), 'data_too_large')
        await expectArgumentError(store.batchPut([{ pk, sk: 'large', data: tooLarge }]), 'data_too_large')
        expect(await store.get(pk, 'large')).toBeNull()
      })

      it('measures the size in UTF-8 bytes', async () => {
        const overhead = JSON.stringify({ text: '' }).length
        const units = Math.floor((MAX_DATA_BYTES - overhead) / 3)
        await store.put({ pk, sk: 'fits', data: { text: 'あ'.repeat(units) } })
        await expectArgumentError(
          store.put({ pk, sk: 'large', data: { text: 'あ'.repeat(units + 1) } }),
          'data_too_large',
        )
      })

      it('returns nested JSON unchanged, including keys that look like prototype members', async () => {
        const data = JSON.parse(
          '{"text":"a\\u0000\\ud83d\\ude00","list":[1,2.5,-3,true,null,{"deep":["x"]}],"__proto__":{"polluted":1},"constructor":"c"}',
        ) as Record<string, unknown>
        await store.put({ pk, sk: 'a', data })
        const stored = await store.get<Record<string, unknown>>(pk, 'a')
        expect(JSON.stringify(stored?.data)).toBe(JSON.stringify(data))
        expect(({} as Record<string, unknown>).polluted).toBeUndefined()
      })

      it('keeps a copy: later changes to the input or to a result do not reach the store', async () => {
        const data = { n: 1, list: [1] }
        const written = await store.put({ pk, sk: 'a', data })
        data.n = 2
        data.list.push(2)
        written.data.n = 3
        const first = await store.get<typeof data>(pk, 'a')
        expect(first?.data).toEqual({ n: 1, list: [1] })
        if (first !== null) first.data.n = 4
        expect((await store.get<typeof data>(pk, 'a'))?.data).toEqual({ n: 1, list: [1] })
      })
    })

    describe('get and put', () => {
      it('returns null for a document that does not exist', async () => {
        expect(await store.get(pk, 'missing')).toBeNull()
      })

      it('reads its own write immediately', async () => {
        const written = await store.put({ pk, sk: 'a', data: { n: 1 } })
        expect(written).toEqual({ pk, sk: 'a', data: { n: 1 }, version: 1 })
        expect(await store.get(pk, 'a')).toEqual({ pk, sk: 'a', data: { n: 1 }, version: 1 })
      })

      it('counts the version up from 1 on unconditional writes and replaces the whole document', async () => {
        expect(
          (await store.put({ pk, sk: 'a', data: { n: 1, label: 'first' }, expiresAt: nowSeconds() + 60 }))
            .version,
        ).toBe(1)
        expect((await store.put({ pk, sk: 'a', data: { n: 2 } })).version).toBe(2)
        const third = await store.put({ pk, sk: 'a', data: { n: 3 } })
        expect(third).toEqual({ pk, sk: 'a', data: { n: 3 }, version: 3 })
        expect(await store.get(pk, 'a')).toEqual({ pk, sk: 'a', data: { n: 3 }, version: 3 })
      })

      it('keeps documents with the same sort key in different partitions apart', async () => {
        const other = `${pk}#other`
        await store.put({ pk, sk: 'a', data: { n: 1 } })
        await store.put({ pk: other, sk: 'a', data: { n: 2 } })
        await store.put({ pk: other, sk: 'a', data: { n: 3 } })
        expect(await store.get(pk, 'a')).toEqual({ pk, sk: 'a', data: { n: 1 }, version: 1 })
        expect(await store.get(other, 'a')).toEqual({ pk: other, sk: 'a', data: { n: 3 }, version: 2 })
      })

      it('ifAbsent creates a new document with version 1', async () => {
        expect(await store.put({ pk, sk: 'a', data: { n: 1 } }, { ifAbsent: true })).toEqual({
          pk,
          sk: 'a',
          data: { n: 1 },
          version: 1,
        })
      })

      it('ifAbsent fails when the document exists and leaves it unchanged', async () => {
        await store.put({ pk, sk: 'a', data: { n: 1 } })
        await expectConditionFailed(store.put({ pk, sk: 'a', data: { n: 2 } }, { ifAbsent: true }))
        expect(await store.get(pk, 'a')).toEqual({ pk, sk: 'a', data: { n: 1 }, version: 1 })
      })

      it('ifVersion replaces the document when the version matches', async () => {
        await store.put({ pk, sk: 'a', data: { n: 1 } })
        expect(await store.put({ pk, sk: 'a', data: { n: 2 } }, { ifVersion: 1 })).toEqual({
          pk,
          sk: 'a',
          data: { n: 2 },
          version: 2,
        })
        expect((await store.put({ pk, sk: 'a', data: { n: 3 } }, { ifVersion: 2 })).version).toBe(3)
      })

      it('ifVersion fails for another version and for a missing document', async () => {
        await store.put({ pk, sk: 'a', data: { n: 1 } })
        await expectConditionFailed(store.put({ pk, sk: 'a', data: { n: 2 } }, { ifVersion: 2 }))
        await expectConditionFailed(store.put({ pk, sk: 'missing', data: { n: 2 } }, { ifVersion: 1 }))
        expect(await store.get(pk, 'a')).toEqual({ pk, sk: 'a', data: { n: 1 }, version: 1 })
        expect(await store.get(pk, 'missing')).toBeNull()
      })

      it.each([
        ['zero', { ifVersion: 0 }],
        ['a negative number', { ifVersion: -1 }],
        ['a fraction', { ifVersion: 1.5 }],
        ['a false ifAbsent', { ifAbsent: false }],
      ])('rejects a condition with %s', async (_label, condition) => {
        await expectArgumentError(store.put({ pk, sk: 'a', data: {} }, condition as never), 'condition')
        expect(await store.get(pk, 'a')).toBeNull()
      })
    })

    describe('delete', () => {
      it('removes a document and ignores one that does not exist', async () => {
        await store.put({ pk, sk: 'a', data: { n: 1 } })
        await store.delete(pk, 'a')
        expect(await store.get(pk, 'a')).toBeNull()
        await expect(store.delete(pk, 'a')).resolves.toBeUndefined()
      })

      it('starts again at version 1 after a delete', async () => {
        await store.put({ pk, sk: 'a', data: { n: 1 } })
        await store.put({ pk, sk: 'a', data: { n: 2 } })
        await store.delete(pk, 'a')
        expect((await store.put({ pk, sk: 'a', data: { n: 3 } })).version).toBe(1)
      })

      it('ifVersion deletes only the matching version', async () => {
        await store.put({ pk, sk: 'a', data: { n: 1 } })
        await expectConditionFailed(store.delete(pk, 'a', { ifVersion: 2 }))
        expect(await store.get(pk, 'a')).not.toBeNull()
        await store.delete(pk, 'a', { ifVersion: 1 })
        expect(await store.get(pk, 'a')).toBeNull()
      })

      it('ifVersion fails for a missing document', async () => {
        await expectConditionFailed(store.delete(pk, 'missing', { ifVersion: 1 }))
      })

      it('rejects an invalid version', async () => {
        await expectArgumentError(store.delete(pk, 'a', { ifVersion: 0 }), 'condition')
      })
    })

    describe('query', () => {
      const unordered = ['b', 'B', 'a', '10', '9', 'a b', 'a-b', 'a_b', 'a~', 'a#1', 'Z', '~', ' ', 'aa', 'a']

      function byteOrder(keys: readonly string[]): string[] {
        return [...new Set(keys)].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)))
      }

      it('returns an empty page for an empty partition', async () => {
        expect(await store.query(pk)).toEqual({ items: [], cursor: null })
      })

      it('orders by sort key in byte order', async () => {
        await seed(unordered)
        const result = await store.query<Counter>(pk)
        expect(result.items.map((item) => item.sk)).toEqual(byteOrder(unordered))
        expect(result.items.map((item) => item.sk)).toEqual([
          ' ',
          '10',
          '9',
          'B',
          'Z',
          'a',
          'a b',
          'a#1',
          'a-b',
          'a_b',
          'aa',
          'a~',
          'b',
          '~',
        ])
        expect(result.cursor).toBeNull()
      })

      it('returns whole documents', async () => {
        await store.put({ pk, sk: 'a', data: { n: 1 } })
        await store.put({ pk, sk: 'a', data: { n: 2 }, expiresAt: nowSeconds() + 60 })
        expect((await store.query(pk)).items).toEqual([
          { pk, sk: 'a', data: { n: 2 }, version: 2, expiresAt: nowSeconds() + 60 },
        ])
      })

      it('reads one partition only', async () => {
        await seed(['a', 'b'])
        await store.put({ pk: `${pk}#other`, sk: 'c', data: { n: 9 } })
        await store.put({ pk: pk.slice(0, -1), sk: 'd', data: { n: 9 } })
        expect((await store.query(pk)).items.map((item) => item.sk)).toEqual(['a', 'b'])
      })

      it('includes skFrom and excludes skTo', async () => {
        await seed(['a', 'b', 'c', 'd', 'e'])
        const keys = async (options: {
          skFrom?: string
          skTo?: string
          reverse?: boolean
        }): Promise<string[]> => (await store.query(pk, options)).items.map((item) => item.sk)
        expect(await keys({ skFrom: 'b', skTo: 'd' })).toEqual(['b', 'c'])
        expect(await keys({ skFrom: 'b' })).toEqual(['b', 'c', 'd', 'e'])
        expect(await keys({ skTo: 'c' })).toEqual(['a', 'b'])
        expect(await keys({ skFrom: 'bb', skTo: 'dd' })).toEqual(['c', 'd'])
        expect(await keys({ skFrom: 'c', skTo: 'c' })).toEqual([])
        expect(await keys({ skFrom: 'd', skTo: 'b' })).toEqual([])
        expect(await keys({ skFrom: 'b', skTo: 'd', reverse: true })).toEqual(['c', 'b'])
      })

      it('finds a prefix with the range [prefix, prefix + "~")', async () => {
        await seed(['evt#1', 'evt#2', 'evt$', 'ev', 'evt', 'evu#1'])
        const result = await store.query(pk, { skFrom: 'evt#', skTo: 'evt#~' })
        expect(result.items.map((item) => item.sk)).toEqual(['evt#1', 'evt#2'])
      })

      it('returns descending order when reverse is set', async () => {
        await seed(unordered)
        const result = await store.query(pk, { reverse: true })
        expect(result.items.map((item) => item.sk)).toEqual(byteOrder(unordered).reverse())
      })

      it('uses a default limit of 100', async () => {
        await seed(Array.from({ length: 101 }, (_, index) => `k${String(index).padStart(4, '0')}`))
        const first = await store.query(pk)
        expect(first.items).toHaveLength(100)
        expect(first.cursor).not.toBeNull()
        const second = await store.query(pk, { cursor: first.cursor ?? '' })
        expect(second.items.map((item) => item.sk)).toEqual(['k0100'])
        expect(second.cursor).toBeNull()
      })

      it('accepts limits from 1 to 1000', async () => {
        await seed(Array.from({ length: 1001 }, (_, index) => `k${String(index).padStart(4, '0')}`))
        const one = await store.query(pk, { limit: 1 })
        expect(one.items.map((item) => item.sk)).toEqual(['k0000'])
        expect(one.cursor).not.toBeNull()
        const most = await store.query(pk, { limit: 1000 })
        expect(most.items).toHaveLength(1000)
        expect(most.cursor).not.toBeNull()
        expect(
          (await store.query(pk, { limit: 1000, cursor: most.cursor ?? '' })).items.map((item) => item.sk),
        ).toEqual(['k1000'])
      })

      it.each([0, -1, 1001, 1.5, Number.NaN])('rejects the limit %s', async (limit) => {
        await expectArgumentError(store.query(pk, { limit }), 'limit')
      })

      it.each(['', 'a\u0000', 'café', 'k'.repeat(513)])('rejects the range bound %j', async (bound) => {
        await expectArgumentError(store.query(pk, { skFrom: bound }), 'range')
        await expectArgumentError(store.query(pk, { skTo: bound }), 'range')
      })

      it.each([1, 2, 3, 7, 10, 11])(
        'pages through 10 documents with limit %i without gap or repeat',
        async (limit) => {
          const keys = Array.from({ length: 10 }, (_, index) => `k${index}`)
          await seed(keys)
          const forward = await readAll(store, pk, { limit })
          expect(forward.keys).toEqual(keys)
          expect(forward.pages.every((size) => size >= 1)).toBe(true)
          expect(forward.pages).toHaveLength(Math.ceil(10 / limit))
          const backward = await readAll(store, pk, { limit, reverse: true })
          expect(backward.keys).toEqual([...keys].reverse())
          expect(backward.pages).toHaveLength(Math.ceil(10 / limit))
        },
      )

      it('answers a null cursor exactly when the range is exhausted', async () => {
        await seed(['a', 'b', 'c', 'd'])
        expect((await store.query(pk, { limit: 4 })).cursor).toBeNull()
        expect((await store.query(pk, { limit: 5 })).cursor).toBeNull()
        expect((await store.query(pk, { limit: 3 })).cursor).not.toBeNull()
        expect((await store.query(pk, { limit: 2, skFrom: 'b', skTo: 'd' })).cursor).toBeNull()
        expect((await store.query(pk, { limit: 2, skFrom: 'c', reverse: true })).cursor).toBeNull()
      })

      it('keeps the range while paging', async () => {
        await seed(['a', 'b', 'c', 'd', 'e', 'f', 'g'])
        expect((await readAll(store, pk, { limit: 2, skFrom: 'b', skTo: 'g' })).keys).toEqual([
          'b',
          'c',
          'd',
          'e',
          'f',
        ])
        expect((await readAll(store, pk, { limit: 2, skFrom: 'b', skTo: 'g', reverse: true })).keys).toEqual([
          'f',
          'e',
          'd',
          'c',
          'b',
        ])
      })

      it('resumes after the last returned document even when it was deleted or others were added', async () => {
        await seed(['b', 'd', 'f', 'h'])
        const first = await store.query(pk, { limit: 2 })
        expect(first.items.map((item) => item.sk)).toEqual(['b', 'd'])
        await store.delete(pk, 'd')
        await store.put({ pk, sk: 'a', data: { n: 0 } })
        await store.put({ pk, sk: 'e', data: { n: 0 } })
        const second = await store.query(pk, { limit: 10, cursor: first.cursor ?? '' })
        expect(second.items.map((item) => item.sk)).toEqual(['e', 'f', 'h'])
        expect(second.cursor).toBeNull()
      })

      it.each(['', 'not-a-cursor', 'c1.', 'c1.!!!', 'c1.AA', `c1.${'A'.repeat(2000)}`])(
        'rejects the cursor %j',
        async (cursor) => {
          const error = await rejection(store.query(pk, { cursor }))
          expect(error).toBeInstanceOf(InvalidCursorError)
          expect(error).toBeInstanceOf(StoreArgumentError)
        },
      )
    })

    describe('increment', () => {
      it('creates the document with version 1', async () => {
        await store.increment(pk, 'a', { views: 2, 'custom:Sign-Up.v2': 1 })
        expect(await store.get(pk, 'a')).toEqual({
          pk,
          sk: 'a',
          data: { views: 2, 'custom:Sign-Up.v2': 1 },
          version: 1,
        })
      })

      it('adds to existing fields, creates missing ones and keeps the others', async () => {
        await store.put({ pk, sk: 'a', data: { views: 5, label: 'kept', nested: { views: 1 } } })
        await store.increment(pk, 'a', { views: 3, clicks: 1 })
        await store.increment(pk, 'a', { views: -10, ratio: 0.5 })
        expect(await store.get(pk, 'a')).toEqual({
          pk,
          sk: 'a',
          data: { views: -2, clicks: 1, ratio: 0.5, label: 'kept', nested: { views: 1 } },
          version: 3,
        })
      })

      it('applies expiresAt only when it creates the document', async () => {
        const expiry = nowSeconds() + 100
        await store.increment(pk, 'new', { n: 1 }, { expiresAt: expiry })
        await store.increment(pk, 'new', { n: 1 }, { expiresAt: expiry + 500 })
        expect((await store.get(pk, 'new'))?.expiresAt).toBe(expiry)
        await store.put({ pk, sk: 'old', data: { n: 1 } })
        await store.increment(pk, 'old', { n: 1 }, { expiresAt: expiry })
        const old = await store.get(pk, 'old')
        expect(old?.expiresAt).toBeUndefined()
        expect(old?.data).toEqual({ n: 2 })
      })

      it('accepts field names of 1 to 80 allowed characters', async () => {
        const longest = 'f'.repeat(80)
        await store.increment(pk, 'a', { [longest]: 1, x: 1, 'A0_.:-': 1 })
        expect((await store.get(pk, 'a'))?.data).toEqual({ [longest]: 1, x: 1, 'A0_.:-': 1 })
      })

      it.each([
        ['empty', ''],
        ['81 characters long', 'f'.repeat(81)],
        ['with a space', 'a b'],
        ['with a slash', 'a/b'],
        ['with a dollar sign', '$a'],
        ['outside ASCII', 'café'],
        ['__proto__', '__proto__'],
        ['prototype', 'prototype'],
        ['constructor', 'constructor'],
      ])('rejects a field name that is %s', async (_label, field) => {
        const deltas = Object.create(null) as Record<string, number>
        deltas[field] = 1
        deltas.valid = 1
        await expectArgumentError(store.increment(pk, 'a', deltas), 'field_name')
        expect(await store.get(pk, 'a')).toBeNull()
        expect(({} as Record<string, unknown>).valid).toBeUndefined()
      })

      it.each([
        ['no field', {}],
        ['NaN', { n: Number.NaN }],
        ['infinity', { n: Number.POSITIVE_INFINITY }],
        ['a string', { n: '1' }],
      ])('rejects deltas with %s', async (_label, deltas) => {
        await expectArgumentError(store.increment(pk, 'a', deltas as never), 'delta')
        expect(await store.get(pk, 'a')).toBeNull()
      })

      it('refuses to add to a field that is not a number and changes nothing', async () => {
        await store.put({ pk, sk: 'a', data: { label: 'text', n: 1 } })
        await expectArgumentError(store.increment(pk, 'a', { n: 1, label: 1 }), 'field_not_numeric')
        expect(await store.get(pk, 'a')).toEqual({ pk, sk: 'a', data: { label: 'text', n: 1 }, version: 1 })
      })

      it('loses no update when 50 increments run at the same time', async () => {
        await Promise.all(
          Array.from({ length: 50 }, (_, index) =>
            store.increment(pk, 'a', { total: 1, [`slot${index % 5}`]: 2 }),
          ),
        )
        expect(await store.get(pk, 'a')).toEqual({
          pk,
          sk: 'a',
          data: { total: 50, slot0: 20, slot1: 20, slot2: 20, slot3: 20, slot4: 20 },
          version: 50,
        })
      })
    })

    describe('expiry', () => {
      it('returns expiresAt and hides the document from the second it names', async () => {
        const expiry = nowSeconds() + 10
        expect(await store.put({ pk, sk: 'a', data: { n: 1 }, expiresAt: expiry })).toEqual({
          pk,
          sk: 'a',
          data: { n: 1 },
          version: 1,
          expiresAt: expiry,
        })
        clock.advance(9_999)
        expect((await store.get(pk, 'a'))?.expiresAt).toBe(expiry)
        expect((await store.query(pk)).items).toHaveLength(1)
        clock.advance(1)
        expect(await store.get(pk, 'a')).toBeNull()
        expect(await store.query(pk)).toEqual({ items: [], cursor: null })
      })

      it('never returns a document written with an expiry in the past', async () => {
        await store.put({ pk, sk: 'a', data: { n: 1 }, expiresAt: nowSeconds() - 1 })
        await store.batchPut([{ pk, sk: 'b', data: { n: 1 }, expiresAt: 0 }])
        expect(await store.get(pk, 'a')).toBeNull()
        expect(await store.get(pk, 'b')).toBeNull()
        expect((await store.query(pk)).items).toEqual([])
      })

      it('skips expired documents inside a page without shortening it', async () => {
        await store.put({ pk, sk: 'a', data: { n: 1 } })
        await store.put({ pk, sk: 'b', data: { n: 2 }, expiresAt: nowSeconds() + 5 })
        await store.put({ pk, sk: 'c', data: { n: 3 } })
        await store.put({ pk, sk: 'd', data: { n: 4 } })
        clock.advance(6_000)
        const first = await store.query(pk, { limit: 2 })
        expect(first.items.map((item) => item.sk)).toEqual(['a', 'c'])
        expect((await readAll(store, pk, { limit: 2 })).keys).toEqual(['a', 'c', 'd'])
        expect((await readAll(store, pk, { limit: 1, reverse: true })).keys).toEqual(['d', 'c', 'a'])
      })

      it('treats an expired document as absent for every write', async () => {
        const expiry = nowSeconds() + 5
        for (const sk of ['plain', 'absent', 'version', 'delete', 'increment']) {
          await store.put({ pk, sk, data: { n: 1 }, expiresAt: expiry })
          await store.put({ pk, sk, data: { n: 2 }, expiresAt: expiry })
        }
        clock.advance(5_000)
        expect((await store.put({ pk, sk: 'plain', data: { n: 3 } })).version).toBe(1)
        expect((await store.put({ pk, sk: 'absent', data: { n: 3 } }, { ifAbsent: true })).version).toBe(1)
        await expectConditionFailed(store.put({ pk, sk: 'version', data: { n: 3 } }, { ifVersion: 2 }))
        await expectConditionFailed(store.delete(pk, 'delete', { ifVersion: 2 }))
        await store.increment(pk, 'increment', { m: 4 }, { expiresAt: expiry + 100 })
        expect(await store.get(pk, 'plain')).toEqual({ pk, sk: 'plain', data: { n: 3 }, version: 1 })
        expect(await store.get(pk, 'version')).toBeNull()
        expect(await store.get(pk, 'delete')).toBeNull()
        expect(await store.get(pk, 'increment')).toEqual({
          pk,
          sk: 'increment',
          data: { m: 4 },
          version: 1,
          expiresAt: expiry + 100,
        })
      })

      it('removes the expiry when a later write carries none', async () => {
        await store.put({ pk, sk: 'a', data: { n: 1 }, expiresAt: nowSeconds() + 5 })
        await store.put({ pk, sk: 'a', data: { n: 2 } })
        clock.advance(60_000)
        expect(await store.get(pk, 'a')).toEqual({ pk, sk: 'a', data: { n: 2 }, version: 2 })
      })

      it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects the expiry %s', async (expiresAt) => {
        await expectArgumentError(store.put({ pk, sk: 'a', data: {}, expiresAt }), 'expires_at')
        await expectArgumentError(store.increment(pk, 'a', { n: 1 }, { expiresAt }), 'expires_at')
        await expectArgumentError(store.batchPut([{ pk, sk: 'a', data: {}, expiresAt }]), 'expires_at')
      })
    })

    describe('batches', () => {
      const many = Array.from({ length: 250 }, (_, index) => `k${String(index).padStart(3, '0')}`)

      it('batchPut writes every document, across the chunk size of any backend', async () => {
        await seed(many)
        const stored = await readAll(store, pk, { limit: 1000 })
        expect(stored.keys).toEqual(many)
        expect(await store.get(pk, 'k249')).toEqual({ pk, sk: 'k249', data: { n: 249 }, version: 1 })
      })

      it('batchPut overwrites without condition and sets version 1', async () => {
        await store.put({ pk, sk: 'a', data: { n: 1, label: 'old' } })
        await store.put({ pk, sk: 'a', data: { n: 2, label: 'old' } })
        await store.batchPut([
          { pk, sk: 'a', data: { n: 3 } },
          { pk, sk: 'b', data: { n: 4 }, expiresAt: nowSeconds() + 30 },
        ])
        expect(await store.get(pk, 'a')).toEqual({ pk, sk: 'a', data: { n: 3 }, version: 1 })
        expect(await store.get(pk, 'b')).toEqual({
          pk,
          sk: 'b',
          data: { n: 4 },
          version: 1,
          expiresAt: nowSeconds() + 30,
        })
      })

      it('batchPut keeps the last document when a key is listed twice', async () => {
        await store.batchPut([
          { pk, sk: 'a', data: { n: 1 } },
          { pk, sk: 'b', data: { n: 2 } },
          { pk, sk: 'a', data: { n: 3 } },
        ])
        expect(await store.get(pk, 'a')).toEqual({ pk, sk: 'a', data: { n: 3 }, version: 1 })
        expect((await store.query(pk)).items).toHaveLength(2)
      })

      it('batchPut writes to several partitions', async () => {
        const other = `${pk}#other`
        await store.batchPut([
          { pk, sk: 'a', data: { n: 1 } },
          { pk: other, sk: 'a', data: { n: 2 } },
        ])
        expect((await store.get<Counter>(pk, 'a'))?.data.n).toBe(1)
        expect((await store.get<Counter>(other, 'a'))?.data.n).toBe(2)
      })

      it('batchDelete removes every listed document and ignores the rest', async () => {
        await seed(many)
        await store.put({ pk: `${pk}#other`, sk: 'k000', data: { n: 1 } })
        const doomed = many.filter((_, index) => index % 2 === 0)
        await store.batchDelete([
          ...doomed.map((sk) => ({ pk, sk })),
          { pk, sk: 'missing' },
          { pk, sk: 'k000' },
        ])
        expect((await readAll(store, pk, { limit: 1000 })).keys).toEqual(
          many.filter((_, index) => index % 2 === 1),
        )
        expect(await store.get(`${pk}#other`, 'k000')).not.toBeNull()
      })

      it('accepts empty batches', async () => {
        await expect(store.batchPut([])).resolves.toBeUndefined()
        await expect(store.batchDelete([])).resolves.toBeUndefined()
      })

      it('rejects a batch of more than 10,000 items and writes none of them', async () => {
        const docs = Array.from({ length: 10_001 }, (_, index) => ({ pk, sk: `k${String(index)}`, data: {} }))
        await expectArgumentError(store.batchPut(docs), 'batch')
        await expectArgumentError(store.batchDelete(docs.map(({ sk }) => ({ pk, sk }))), 'batch')
        expect((await store.query(pk)).items).toEqual([])
      })

      it('adds to 1000 fields at once and rejects one more', async () => {
        const deltas = Object.fromEntries(
          Array.from({ length: 1000 }, (_, index) => [`f${String(index)}`, 1]),
        )
        await store.increment(pk, 'wide', deltas)
        expect(Object.keys((await store.get<Record<string, number>>(pk, 'wide'))?.data ?? {})).toHaveLength(
          1000,
        )
        await expectArgumentError(store.increment(pk, 'wider', { ...deltas, extra: 1 }), 'delta')
        expect(await store.get(pk, 'wider')).toBeNull()
      })
    })

    describe('concurrent conditional writes', () => {
      async function outcomes(writes: Promise<unknown>[]): Promise<{ won: number; lost: number }> {
        const settled = await Promise.allSettled(writes)
        const won = settled.filter((result) => result.status === 'fulfilled').length
        const lost = settled.filter(
          (result) => result.status === 'rejected' && result.reason instanceof ConditionFailedError,
        ).length
        expect(won + lost).toBe(writes.length)
        return { won, lost }
      }

      it('lets exactly one of 20 ifAbsent writes win', async () => {
        const result = await outcomes(
          Array.from({ length: 20 }, (_, n) => store.put({ pk, sk: 'a', data: { n } }, { ifAbsent: true })),
        )
        expect(result).toEqual({ won: 1, lost: 19 })
        expect((await store.get(pk, 'a'))?.version).toBe(1)
      })

      it('lets exactly one of 20 ifVersion writes win', async () => {
        await store.put({ pk, sk: 'a', data: { n: -1 } })
        const result = await outcomes(
          Array.from({ length: 20 }, (_, n) => store.put({ pk, sk: 'a', data: { n } }, { ifVersion: 1 })),
        )
        expect(result).toEqual({ won: 1, lost: 19 })
        expect((await store.get(pk, 'a'))?.version).toBe(2)
      })

      it('lets exactly one of 20 conditional deletes win', async () => {
        await store.put({ pk, sk: 'a', data: { n: 1 } })
        const result = await outcomes(
          Array.from({ length: 20 }, () => store.delete(pk, 'a', { ifVersion: 1 })),
        )
        expect(result).toEqual({ won: 1, lost: 19 })
        expect(await store.get(pk, 'a')).toBeNull()
      })
    })

    describe('close', () => {
      it('can be called more than once', async () => {
        await store.close()
        await expect(store.close()).resolves.toBeUndefined()
      })
    })
  })
}
