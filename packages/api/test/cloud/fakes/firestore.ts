import type {
  FirestoreClient,
  FirestoreCollection,
  FirestoreDocumentReference,
  FirestoreFields,
  FirestoreQuery,
  FirestoreSnapshot,
  FirestoreTimestamps,
  FirestoreTransaction,
  FirestoreWriteBatch,
} from '../../../src/drivers/firestore.js'

export const FAKE_FIRESTORE_MAX_BATCH = 500

export class FakeTimestamp {
  constructor(
    readonly seconds: number,
    readonly nanoseconds: number,
  ) {
    if (!Number.isInteger(seconds) || seconds < -62_135_596_800 || seconds > 253_402_300_799)
      throw new FakeFirestoreError(3, 'timestamp out of range')
  }
}

export const fakeTimestamps: FirestoreTimestamps = {
  fromSeconds: (seconds) => new FakeTimestamp(seconds, 0),
  toSeconds: (value) => (value instanceof FakeTimestamp && value.nanoseconds === 0 ? value.seconds : null),
}

export class FakeFirestoreError extends Error {
  override readonly name = 'FakeFirestoreError'

  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

function copyFields(fields: FirestoreFields): FirestoreFields {
  const copy: FirestoreFields = {}
  for (const [name, value] of Object.entries(fields)) {
    if (value instanceof FakeTimestamp) copy[name] = new FakeTimestamp(value.seconds, value.nanoseconds)
    else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
      copy[name] = value
    else if (Array.isArray(value) && value.every((entry) => typeof entry === 'string'))
      copy[name] = [...value]
    else throw new FakeFirestoreError(3, `unsupported field value for ${name}`)
  }
  return copy
}

function compareBytes(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'))
}

function snapshotOf(fields: FirestoreFields | undefined): FirestoreSnapshot {
  const stored = fields === undefined ? undefined : copyFields(fields)
  return { exists: stored !== undefined, data: () => (stored === undefined ? undefined : copyFields(stored)) }
}

type Write = { kind: 'set'; id: string; fields: FirestoreFields } | { kind: 'delete'; id: string }

interface Filter {
  field: string
  operator: '==' | '>=' | '<'
  value: string
}

class FakeReference implements FirestoreDocumentReference {
  constructor(
    readonly database: FakeFirestore,
    readonly path: string,
    readonly id: string,
  ) {}

  get(): Promise<FirestoreSnapshot> {
    return this.database.operation(() => snapshotOf(this.database.read(this.path, this.id)))
  }

  delete(): Promise<unknown> {
    return this.database.operation(() => {
      this.database.apply(this.path, [{ kind: 'delete', id: this.id }])
    })
  }
}

class FakeQuery implements FirestoreQuery {
  constructor(
    readonly database: FakeFirestore,
    readonly path: string,
    readonly filters: readonly Filter[],
    readonly order: 'asc' | 'desc' | null,
    readonly cursor: string | null,
    readonly count: number | null,
  ) {}

  where(field: string, operator: '==' | '>=' | '<', value: string): FirestoreQuery {
    return new FakeQuery(
      this.database,
      this.path,
      [...this.filters, { field, operator, value }],
      this.order,
      this.cursor,
      this.count,
    )
  }

  orderBy(field: string, direction: 'asc' | 'desc'): FirestoreQuery {
    if (field !== 'sk') throw new FakeFirestoreError(9, 'no index for this order')
    return new FakeQuery(this.database, this.path, this.filters, direction, this.cursor, this.count)
  }

  startAfter(value: string): FirestoreQuery {
    if (this.order === null) throw new FakeFirestoreError(3, 'startAfter needs orderBy')
    return new FakeQuery(this.database, this.path, this.filters, this.order, value, this.count)
  }

  limit(count: number): FirestoreQuery {
    if (!Number.isInteger(count) || count < 1) throw new FakeFirestoreError(3, 'invalid limit')
    return new FakeQuery(this.database, this.path, this.filters, this.order, this.cursor, count)
  }

  get(): Promise<{ readonly docs: readonly FirestoreSnapshot[] }> {
    return this.database.operation(() => ({ docs: this.#run().map((fields) => snapshotOf(fields)) }))
  }

  #run(): FirestoreFields[] {
    const [first, ...ranges] = this.filters
    if (first?.field !== 'pk' || first.operator !== '==')
      throw new FakeFirestoreError(9, 'the query needs an index')
    if (ranges.some((filter) => filter.field !== 'sk' || filter.operator === '=='))
      throw new FakeFirestoreError(9, 'the query needs an index')
    const direction = this.order === 'desc' ? -1 : 1
    const matches = this.database
      .all(this.path)
      .filter((fields) => fields.pk === first.value)
      .filter((fields) => ranges.every((filter) => matchesRange(String(fields.sk), filter)))
      .sort((left, right) => direction * compareBytes(String(left.sk), String(right.sk)))
    const { cursor } = this
    const resumed =
      cursor === null
        ? matches
        : matches.filter((fields) => direction * compareBytes(String(fields.sk), cursor) > 0)
    return this.count === null ? resumed : resumed.slice(0, this.count)
  }
}

function matchesRange(sk: string, filter: Filter): boolean {
  const order = compareBytes(sk, filter.value)
  return filter.operator === '>=' ? order >= 0 : order < 0
}

class FakeCollection implements FirestoreCollection {
  constructor(
    readonly database: FakeFirestore,
    readonly path: string,
  ) {}

  doc(id: string): FirestoreDocumentReference {
    if (id === '' || id.includes('/') || Buffer.byteLength(id) > 1500)
      throw new FakeFirestoreError(3, 'invalid id')
    return new FakeReference(this.database, this.path, id)
  }

  where(field: string, operator: '==', value: string): FirestoreQuery {
    return new FakeQuery(this.database, this.path, [{ field, operator, value }], null, null, null)
  }
}

class FakeTransaction implements FirestoreTransaction {
  readonly writes: { path: string; write: Write }[] = []

  constructor(readonly database: FakeFirestore) {}

  async get(reference: FirestoreDocumentReference): Promise<FirestoreSnapshot> {
    if (this.writes.length > 0) throw new FakeFirestoreError(3, 'reads must come before writes')
    const target = asReference(reference)
    return Promise.resolve(snapshotOf(this.database.read(target.path, target.id)))
  }

  set(reference: FirestoreDocumentReference, fields: FirestoreFields): unknown {
    const target = asReference(reference)
    this.writes.push({ path: target.path, write: { kind: 'set', id: target.id, fields: copyFields(fields) } })
    return this
  }

  delete(reference: FirestoreDocumentReference): unknown {
    const target = asReference(reference)
    this.writes.push({ path: target.path, write: { kind: 'delete', id: target.id } })
    return this
  }
}

class FakeBatch implements FirestoreWriteBatch {
  readonly writes: { path: string; write: Write }[] = []

  constructor(readonly database: FakeFirestore) {}

  set(reference: FirestoreDocumentReference, fields: FirestoreFields): unknown {
    const target = asReference(reference)
    this.writes.push({ path: target.path, write: { kind: 'set', id: target.id, fields: copyFields(fields) } })
    return this
  }

  delete(reference: FirestoreDocumentReference): unknown {
    const target = asReference(reference)
    this.writes.push({ path: target.path, write: { kind: 'delete', id: target.id } })
    return this
  }

  commit(): Promise<unknown> {
    return this.database.operation(() => {
      if (this.writes.length > FAKE_FIRESTORE_MAX_BATCH) throw new FakeFirestoreError(3, 'too many writes')
      for (const { path, write } of this.writes) this.database.apply(path, [write])
    })
  }
}

function asReference(reference: FirestoreDocumentReference): FakeReference {
  if (!(reference instanceof FakeReference)) throw new FakeFirestoreError(3, 'foreign reference')
  return reference
}

export interface FakeFailure {
  readonly code: number
  readonly times: number
}

export class FakeFirestore implements FirestoreClient {
  readonly #collections = new Map<string, Map<string, FirestoreFields>>()
  #queue: Promise<unknown> = Promise.resolve()
  #terminated = false
  #failures: FakeFailure[] = []
  operations = 0
  #lostCommits = 0

  loseNextCommit(): void {
    this.#lostCommits += 1
  }

  failNext(code: number, times = 1): void {
    this.#failures.push({ code, times })
  }

  read(path: string, id: string): FirestoreFields | undefined {
    return this.#collections.get(path)?.get(id)
  }

  all(path: string): FirestoreFields[] {
    return [...(this.#collections.get(path)?.values() ?? [])]
  }

  apply(path: string, writes: readonly Write[]): void {
    let documents = this.#collections.get(path)
    if (documents === undefined) {
      documents = new Map()
      this.#collections.set(path, documents)
    }
    for (const write of writes) {
      if (write.kind === 'set') documents.set(write.id, copyFields(write.fields))
      else documents.delete(write.id)
    }
  }

  operation<T>(body: () => T): Promise<T> {
    this.operations += 1
    if (this.#terminated) return Promise.reject(new FakeFirestoreError(9, 'the client was terminated'))
    const failure = this.#failures[0]
    if (failure !== undefined) {
      this.#failures =
        failure.times > 1
          ? [{ ...failure, times: failure.times - 1 }, ...this.#failures.slice(1)]
          : this.#failures.slice(1)
      return Promise.reject(new FakeFirestoreError(failure.code, 'injected failure'))
    }
    try {
      return Promise.resolve(body())
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('fake failure'))
    }
  }

  collection(path: string): FirestoreCollection {
    return new FakeCollection(this, path)
  }

  runTransaction<T>(
    update: (transaction: FirestoreTransaction) => Promise<T>,
    options?: { maxAttempts?: number },
  ): Promise<T> {
    if (options?.maxAttempts !== undefined && options.maxAttempts < 1)
      return Promise.reject(new FakeFirestoreError(3, 'invalid attempts'))
    const run = this.#queue.then(() =>
      this.operation(async () => {
        const transaction = new FakeTransaction(this)
        const result = await update(transaction)
        for (const { path, write } of transaction.writes) this.apply(path, [write])
        if (this.#lostCommits > 0) {
          this.#lostCommits -= 1
          throw new FakeFirestoreError(4, 'deadline exceeded after the commit')
        }
        return result
      }).then((pending) => pending),
    )
    this.#queue = run.catch(() => undefined)
    return run
  }

  batch(): FirestoreWriteBatch {
    return new FakeBatch(this)
  }

  terminate(): Promise<void> {
    this.#terminated = true
    return Promise.resolve()
  }
}
