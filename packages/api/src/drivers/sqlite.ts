import { closeSync, existsSync, openSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { SQLInputValue, StatementSync } from 'node:sqlite'
import type { Clock } from '../kernel/ports/clock.js'
import {
  ConditionFailedError,
  StoreArgumentError,
  TransientStoreError,
  applyDeltas,
  checkBatch,
  checkExpiresAt,
  checkKey,
  checkPartition,
  encodeCursor,
  normalizeDeleteCondition,
  normalizeDeltas,
  normalizePutCondition,
  normalizeQuery,
  parseData,
  serializeData,
} from '../kernel/ports/document-store.js'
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
} from '../kernel/ports/document-store.js'

export const SQLITE_MEMORY_PATH = ':memory:'
const BUSY_TIMEOUT_MS = 5000
const FILE_MODE = 0o600

const SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (
  pk TEXT NOT NULL,
  sk TEXT NOT NULL,
  data TEXT NOT NULL,
  version INTEGER NOT NULL,
  expires_at INTEGER,
  PRIMARY KEY (pk, sk)
);
CREATE INDEX IF NOT EXISTS documents_expiry ON documents (pk, expires_at) WHERE expires_at IS NOT NULL;
`

const LIVE = '(expires_at IS NULL OR expires_at > ?)'
const COLUMNS = 'sk, data, version, expires_at'

const SQL = {
  begin: 'BEGIN IMMEDIATE',
  commit: 'COMMIT',
  rollback: 'ROLLBACK',
  select: `SELECT ${COLUMNS} FROM documents WHERE pk = ? AND sk = ? AND ${LIVE}`,
  purgeOne: 'DELETE FROM documents WHERE pk = ? AND sk = ? AND expires_at IS NOT NULL AND expires_at <= ?',
  hasExpired:
    'SELECT 1 AS found FROM documents WHERE pk = ? AND expires_at IS NOT NULL AND expires_at <= ? LIMIT 1',
  purgePartition: 'DELETE FROM documents WHERE pk = ? AND expires_at IS NOT NULL AND expires_at <= ?',
  insert:
    'INSERT INTO documents (pk, sk, data, version, expires_at) VALUES (?, ?, ?, 1, ?) ON CONFLICT (pk, sk) DO NOTHING',
  upsert:
    'INSERT INTO documents (pk, sk, data, version, expires_at) VALUES (?, ?, ?, 1, ?) ' +
    'ON CONFLICT (pk, sk) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at, version = documents.version + 1 ' +
    'RETURNING version',
  replace:
    'INSERT INTO documents (pk, sk, data, version, expires_at) VALUES (?, ?, ?, 1, ?) ' +
    'ON CONFLICT (pk, sk) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at, version = 1',
  updateIfVersion:
    'UPDATE documents SET data = ?, expires_at = ?, version = version + 1 WHERE pk = ? AND sk = ? AND version = ?',
  updateData: 'UPDATE documents SET data = ?, version = version + 1 WHERE pk = ? AND sk = ?',
  delete: 'DELETE FROM documents WHERE pk = ? AND sk = ?',
  deleteIfVersion: 'DELETE FROM documents WHERE pk = ? AND sk = ? AND version = ?',
  queryAscending:
    `SELECT ${COLUMNS} FROM documents WHERE pk = ? AND sk >= ? AND sk < ? AND sk > ? AND ${LIVE} ` +
    'ORDER BY sk ASC LIMIT ?',
  queryDescending:
    `SELECT ${COLUMNS} FROM documents WHERE pk = ? AND sk >= ? AND sk < ? AND sk < ? AND ${LIVE} ` +
    'ORDER BY sk DESC LIMIT ?',
} as const

type StatementName = keyof typeof SQL

interface Row {
  sk: string
  data: string
  version: number
  expiresAt: number | undefined
}

export interface SqliteStoreOptions {
  path: string
  clock: Clock
}

function readRow(value: unknown): Row {
  const row = value as Record<string, unknown>
  const { sk, data, version, expires_at: expiresAt } = row
  if (typeof sk !== 'string' || typeof data !== 'string' || typeof version !== 'number') {
    throw new TransientStoreError()
  }
  return { sk, data, version, expiresAt: typeof expiresAt === 'number' ? expiresAt : undefined }
}

function toDocument<T>(pk: string, row: Row): StoredDocument<T> {
  const document: StoredDocument<T> = { pk, sk: row.sk, data: parseData(row.data) as T, version: row.version }
  if (row.expiresAt !== undefined) document.expiresAt = row.expiresAt
  return document
}

function isOwnError(error: unknown): error is Error {
  return (
    error instanceof ConditionFailedError ||
    error instanceof StoreArgumentError ||
    error instanceof TransientStoreError
  )
}

function createFile(path: string): void {
  if (path === SQLITE_MEMORY_PATH || existsSync(path)) return
  closeSync(openSync(path, 'a', FILE_MODE))
}

export class SqliteStore implements DocumentStore {
  readonly #clock: Clock
  readonly #database: DatabaseSync
  readonly #statements = new Map<StatementName, StatementSync>()
  #closed = false

  constructor(options: SqliteStoreOptions) {
    this.#clock = options.clock
    try {
      createFile(options.path)
      this.#database = new DatabaseSync(options.path, {
        allowExtension: false,
        enableDoubleQuotedStringLiterals: false,
        timeout: BUSY_TIMEOUT_MS,
      })
      if (options.path !== SQLITE_MEMORY_PATH) this.#database.exec('PRAGMA journal_mode = WAL')
      this.#database.exec('PRAGMA synchronous = FULL')
      this.#database.exec('PRAGMA trusted_schema = OFF')
      this.#database.exec(SCHEMA)
    } catch (error) {
      throw new TransientStoreError({ cause: error })
    }
  }

  #statement(name: StatementName): StatementSync {
    let statement = this.#statements.get(name)
    if (statement === undefined) {
      statement = this.#database.prepare(SQL[name])
      this.#statements.set(name, statement)
    }
    return statement
  }

  #run(name: StatementName, ...parameters: SQLInputValue[]): number {
    return Number(this.#statement(name).run(...parameters).changes)
  }

  #nowSeconds(): number {
    return Math.floor(this.#clock.now() / 1000)
  }

  #select(pk: string, sk: string): Row | undefined {
    const row = this.#statement('select').get(pk, sk, this.#nowSeconds())
    return row === undefined ? undefined : readRow(row)
  }

  #transaction<R>(work: () => R): R {
    this.#run('begin')
    try {
      const result = work()
      this.#run('commit')
      return result
    } catch (error) {
      this.#rollback()
      throw error
    }
  }

  #rollback(): void {
    try {
      this.#run('rollback')
    } catch {
      return
    }
  }

  #execute<R>(validate: () => void, work: () => R): Promise<R> {
    try {
      if (this.#closed) throw new StoreArgumentError('closed')
      validate()
      return Promise.resolve(work())
    } catch (error) {
      return Promise.reject(isOwnError(error) ? error : new TransientStoreError({ cause: error }))
    }
  }

  get<T>(pk: string, sk: string): Promise<StoredDocument<T> | null> {
    return this.#execute(
      () => checkKey(pk, sk),
      () => {
        const row = this.#select(pk, sk)
        return row === undefined ? null : toDocument<T>(pk, row)
      },
    )
  }

  put<T>(doc: DocumentInput<T>, condition?: PutCondition): Promise<StoredDocument<T>> {
    return this.#execute(
      () => checkKey(doc.pk, doc.sk),
      () => {
        const json = serializeData(doc.data)
        const expiresAt = checkExpiresAt(doc.expiresAt)
        const expected = normalizePutCondition(condition)
        const version = this.#transaction(() => {
          this.#run('purgeOne', doc.pk, doc.sk, this.#nowSeconds())
          if (expected.kind === 'absent') return this.#insert(doc.pk, doc.sk, json, expiresAt)
          if (expected.kind === 'version') {
            return this.#update(doc.pk, doc.sk, json, expiresAt, expected.version)
          }
          return this.#upsert(doc.pk, doc.sk, json, expiresAt)
        })
        return toDocument<T>(doc.pk, { sk: doc.sk, data: json, version, expiresAt })
      },
    )
  }

  #insert(pk: string, sk: string, json: string, expiresAt: number | undefined): number {
    if (this.#run('insert', pk, sk, json, expiresAt ?? null) !== 1) throw new ConditionFailedError()
    return 1
  }

  #update(pk: string, sk: string, json: string, expiresAt: number | undefined, version: number): number {
    if (this.#run('updateIfVersion', json, expiresAt ?? null, pk, sk, version) !== 1) {
      throw new ConditionFailedError()
    }
    return version + 1
  }

  #upsert(pk: string, sk: string, json: string, expiresAt: number | undefined): number {
    const row = this.#statement('upsert').get(pk, sk, json, expiresAt ?? null) as
      Record<string, unknown> | undefined
    const version = row?.version
    if (typeof version !== 'number') throw new TransientStoreError()
    return version
  }

  delete(pk: string, sk: string, condition?: DeleteCondition): Promise<void> {
    return this.#execute(
      () => checkKey(pk, sk),
      () => {
        const expected = normalizeDeleteCondition(condition)
        this.#transaction(() => {
          this.#run('purgeOne', pk, sk, this.#nowSeconds())
          if (expected === null) {
            this.#run('delete', pk, sk)
            return
          }
          if (this.#run('deleteIfVersion', pk, sk, expected) !== 1) throw new ConditionFailedError()
        })
      },
    )
  }

  query<T>(pk: string, options?: QueryOptions): Promise<QueryResult<T>> {
    return this.#execute(
      () => checkPartition(pk),
      () => {
        const query = normalizeQuery(options)
        const now = this.#nowSeconds()
        this.#purgePartition(pk, now)
        const rows = query.reverse
          ? this.#statement('queryDescending').all(
              pk,
              query.from,
              query.to,
              query.after ?? query.to,
              now,
              query.limit + 1,
            )
          : this.#statement('queryAscending').all(
              pk,
              query.from,
              query.to,
              query.after ?? '',
              now,
              query.limit + 1,
            )
        const items = rows.slice(0, query.limit).map((row) => toDocument<T>(pk, readRow(row)))
        const last = items.at(-1)
        return {
          items,
          cursor: rows.length > query.limit && last !== undefined ? encodeCursor(last.sk) : null,
        }
      },
    )
  }

  #purgePartition(pk: string, now: number): void {
    if (this.#statement('hasExpired').get(pk, now) === undefined) return
    this.#run('purgePartition', pk, now)
  }

  increment(
    pk: string,
    sk: string,
    deltas: Record<string, number>,
    options?: IncrementOptions,
  ): Promise<void> {
    return this.#execute(
      () => checkKey(pk, sk),
      () => {
        const changes = normalizeDeltas(deltas)
        const expiresAt = checkExpiresAt(options?.expiresAt)
        this.#transaction(() => {
          this.#run('purgeOne', pk, sk, this.#nowSeconds())
          const current = this.#select(pk, sk)
          const data = current === undefined ? {} : parseData(current.data)
          applyDeltas(data, changes)
          const json = serializeData(data)
          if (current === undefined) this.#insert(pk, sk, json, expiresAt)
          else this.#run('updateData', json, pk, sk)
        })
      },
    )
  }

  batchPut(docs: DocumentInput<unknown>[]): Promise<void> {
    return this.#execute(
      () => checkBatch(docs),
      () => {
        const rows = docs.map((doc) => {
          checkKey(doc.pk, doc.sk)
          return { doc, json: serializeData(doc.data), expiresAt: checkExpiresAt(doc.expiresAt) }
        })
        this.#transaction(() => {
          for (const { doc, json, expiresAt } of rows)
            this.#run('replace', doc.pk, doc.sk, json, expiresAt ?? null)
        })
      },
    )
  }

  batchDelete(keys: DocumentKey[]): Promise<void> {
    return this.#execute(
      () => checkBatch(keys),
      () => {
        for (const key of keys) checkKey(key.pk, key.sk)
        this.#transaction(() => {
          for (const key of keys) this.#run('delete', key.pk, key.sk)
        })
      },
    )
  }

  close(): Promise<void> {
    if (this.#closed) return Promise.resolve()
    this.#closed = true
    this.#statements.clear()
    try {
      this.#database.close()
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(new TransientStoreError({ cause: error }))
    }
  }
}

export function createSqliteStore(options: SqliteStoreOptions): DocumentStore {
  return new SqliteStore(options)
}
