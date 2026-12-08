import { TransientStoreError } from '../../src/kernel/ports/document-store.js'
import type {
  DeleteCondition,
  DocumentInput,
  DocumentKey,
  DocumentStore,
  IncrementOptions,
  PutCondition,
  QueryOptions,
  QueryResult,
  StoredDocument,
} from '../../src/kernel/ports/document-store.js'

export const STORE_OPERATIONS = [
  'get',
  'put',
  'delete',
  'query',
  'increment',
  'batchPut',
  'batchDelete',
] as const
export type StoreOperation = (typeof STORE_OPERATIONS)[number]

export const READ_OPERATIONS: readonly StoreOperation[] = ['get', 'query']
export const WRITE_OPERATIONS: readonly StoreOperation[] = [
  'put',
  'delete',
  'increment',
  'batchPut',
  'batchDelete',
]

export interface StoreCall {
  readonly operation: StoreOperation
  readonly pk: string | null
  readonly sk: string | null
  readonly items: number
  readonly failed: boolean
}

export interface FailureOptions {
  error?: Error
  times?: number
  skip?: number
  timing?: 'before' | 'after'
  when?: (call: Omit<StoreCall, 'failed'>) => boolean
}

interface Failure {
  operation: StoreOperation | 'any'
  error: Error
  remaining: number
  skip: number
  timing: 'before' | 'after'
  when: (call: Omit<StoreCall, 'failed'>) => boolean
}

export interface InstrumentedStore extends DocumentStore {
  readonly inner: DocumentStore
  readonly calls: readonly StoreCall[]
  counts(): Record<StoreOperation, number>
  count(operation: StoreOperation): number
  reads(): number
  writes(): number
  resetCalls(): void
  failNext(operation: StoreOperation | 'any', options?: FailureOptions): void
  clearFailures(): void
}

export function createInstrumentedStore(inner: DocumentStore): InstrumentedStore {
  const calls: StoreCall[] = []
  let failures: Failure[] = []

  function failureFor(call: Omit<StoreCall, 'failed'>): Failure | null {
    for (const failure of failures) {
      if (failure.operation !== 'any' && failure.operation !== call.operation) continue
      if (!failure.when(call)) continue
      if (failure.skip > 0) {
        failure.skip -= 1
        continue
      }
      failure.remaining -= 1
      failures = failures.filter((entry) => entry.remaining > 0)
      return failure
    }
    return null
  }

  async function run<R>(call: Omit<StoreCall, 'failed'>, work: () => Promise<R>): Promise<R> {
    const failure = failureFor(call)
    if (failure?.timing === 'before') {
      calls.push({ ...call, failed: true })
      throw failure.error
    }
    try {
      const result = await work()
      if (failure !== null) throw failure.error
      calls.push({ ...call, failed: false })
      return result
    } catch (error) {
      calls.push({ ...call, failed: true })
      throw error
    }
  }

  function countOf(operations: readonly StoreOperation[]): number {
    return calls.filter((call) => operations.includes(call.operation)).length
  }

  return {
    inner,
    get calls(): readonly StoreCall[] {
      return calls
    },
    counts(): Record<StoreOperation, number> {
      const totals = Object.fromEntries(STORE_OPERATIONS.map((operation) => [operation, 0])) as Record<
        StoreOperation,
        number
      >
      for (const call of calls) totals[call.operation] += 1
      return totals
    },
    count: (operation) => countOf([operation]),
    reads: () => countOf(READ_OPERATIONS),
    writes: () => countOf(WRITE_OPERATIONS),
    resetCalls(): void {
      calls.length = 0
    },
    failNext(operation, options = {}): void {
      failures.push({
        operation,
        error: options.error ?? new TransientStoreError(),
        remaining: options.times ?? 1,
        skip: options.skip ?? 0,
        timing: options.timing ?? 'before',
        when: options.when ?? (() => true),
      })
    },
    clearFailures(): void {
      failures = []
    },
    get<T>(pk: string, sk: string): Promise<StoredDocument<T> | null> {
      return run({ operation: 'get', pk, sk, items: 1 }, () => inner.get<T>(pk, sk))
    },
    put<T>(doc: DocumentInput<T>, condition?: PutCondition): Promise<StoredDocument<T>> {
      return run({ operation: 'put', pk: doc.pk, sk: doc.sk, items: 1 }, () => inner.put(doc, condition))
    },
    delete(pk: string, sk: string, condition?: DeleteCondition): Promise<void> {
      return run({ operation: 'delete', pk, sk, items: 1 }, () => inner.delete(pk, sk, condition))
    },
    query<T>(pk: string, options?: QueryOptions): Promise<QueryResult<T>> {
      return run({ operation: 'query', pk, sk: null, items: 1 }, () => inner.query<T>(pk, options))
    },
    increment(
      pk: string,
      sk: string,
      deltas: Record<string, number>,
      options?: IncrementOptions,
    ): Promise<void> {
      return run({ operation: 'increment', pk, sk, items: 1 }, () => inner.increment(pk, sk, deltas, options))
    },
    batchPut(docs: DocumentInput<unknown>[]): Promise<void> {
      return run({ operation: 'batchPut', pk: null, sk: null, items: docs.length }, () =>
        inner.batchPut(docs),
      )
    },
    batchDelete(keys: DocumentKey[]): Promise<void> {
      return run({ operation: 'batchDelete', pk: null, sk: null, items: keys.length }, () =>
        inner.batchDelete(keys),
      )
    },
    close: () => inner.close(),
  }
}
