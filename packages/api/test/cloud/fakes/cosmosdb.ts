import type {
  CosmosContainerHandle,
  CosmosDocument,
  CosmosItemHandle,
  CosmosItemResponse,
  CosmosItemsHandle,
  CosmosQuerySpec,
  CosmosRequestOptions,
} from '../../../src/drivers/cosmosdb.js'

export const FAKE_COSMOS_MAX_ITEM_BYTES = 2 * 1024 * 1024
const FORBIDDEN_ID_CHARACTERS = ['/', '\\', '?', '#']

export class FakeCosmosError extends Error {
  override readonly name = 'FakeCosmosError'

  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

type Stored = Record<string, unknown>

function compareBytes(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'))
}

function clone(value: Stored): Stored {
  return JSON.parse(JSON.stringify(value)) as Stored
}

function checkBody(body: CosmosDocument): void {
  if (typeof body.id !== 'string' || body.id.length === 0 || body.id.length > 255)
    throw new FakeCosmosError(400, 'invalid id')
  if (FORBIDDEN_ID_CHARACTERS.some((character) => body.id.includes(character)))
    throw new FakeCosmosError(400, 'invalid id')
  if (typeof body.pk !== 'string') throw new FakeCosmosError(400, 'missing partition key')
  if (!Number.isInteger(body.ttl) || (body.ttl !== -1 && body.ttl < 1))
    throw new FakeCosmosError(400, 'invalid ttl')
  if (Buffer.byteLength(JSON.stringify(body)) > FAKE_COSMOS_MAX_ITEM_BYTES)
    throw new FakeCosmosError(413, 'too large')
}

interface Clause {
  field: 'pk' | 'sk'
  operator: '=' | '>=' | '<' | '>'
  parameter: string
}

function parseQuery(spec: CosmosQuerySpec): { clauses: Clause[]; descending: boolean } {
  const match = /^SELECT \* FROM c WHERE (.+) ORDER BY c\.sk (ASC|DESC)$/.exec(spec.query)
  if (match?.[1] === undefined) throw new FakeCosmosError(400, 'unsupported query')
  const clauses = match[1].split(' AND ').map((text) => {
    const clause = /^c\.(pk|sk) (=|>=|<|>) (@[a-z]+)$/.exec(text)
    if (clause === null) throw new FakeCosmosError(400, 'unsupported clause')
    return { field: clause[1], operator: clause[2], parameter: clause[3] } as Clause
  })
  return { clauses, descending: match[2] === 'DESC' }
}

function matches(item: Stored, clause: Clause, value: string): boolean {
  const order = compareBytes(String(item[clause.field]), value)
  if (clause.operator === '=') return order === 0
  if (clause.operator === '>=') return order >= 0
  if (clause.operator === '>') return order > 0
  return order < 0
}

export class FakeCosmosContainer implements CosmosContainerHandle {
  readonly #partitions = new Map<string, Map<string, Stored>>()
  #etag = 0
  #failures: { code: number; times: number }[] = []
  operations = 0
  patchCalls = 0
  #lostReplaces = 0
  #lostResponse: 'create' | 'replace' | null = null
  #beforeLoss: () => Promise<void> = () => Promise.resolve()
  readonly items: CosmosItemsHandle

  constructor() {
    this.items = {
      create: (body) =>
        this.#lose(
          'create',
          this.#operation(() => this.#write(body, 'create')),
        ),
      upsert: (body) => this.#operation(() => this.#write(body, 'upsert')),
      query: (spec, options) => this.#query(spec, options),
    }
  }

  failNext(code: number, times = 1): void {
    this.#failures.push({ code, times })
  }

  loseNextResponse(kind: 'create' | 'replace', between: () => Promise<void> = () => Promise.resolve()): void {
    this.#lostResponse = kind
    this.#beforeLoss = between
  }

  failNextReplace(times = 1): void {
    this.#lostReplaces = times
  }

  stored(pk: string, id: string): Stored | undefined {
    const item = this.#partitions.get(pk)?.get(id)
    return item === undefined ? undefined : clone(item)
  }

  // The data role of the deployment grants create, read, replace, upsert, delete and query only.
  item(id: string, partitionKey: string): CosmosItemHandle & { patch(): Promise<never> } {
    return {
      read: () => this.#operation(() => this.#read(partitionKey, id)),
      replace: (body, options) =>
        this.#lose(
          'replace',
          this.#operation(() => this.#replace(partitionKey, id, body, options)),
        ),
      delete: (options) => this.#operation(() => this.#delete(partitionKey, id, options)),
      patch: () => {
        this.patchCalls += 1
        return Promise.reject(new FakeCosmosError(403, 'the data role does not allow patch'))
      },
    }
  }

  async #lose<T>(kind: 'create' | 'replace', applied: Promise<T>): Promise<T> {
    const result = await applied
    if (this.#lostResponse !== kind) return result
    this.#lostResponse = null
    await this.#beforeLoss()
    throw new FakeCosmosError(408, 'response lost')
  }

  #operation<T>(body: () => T): Promise<T> {
    this.operations += 1
    const failure = this.#failures[0]
    if (failure !== undefined) {
      this.#failures =
        failure.times > 1
          ? [{ ...failure, times: failure.times - 1 }, ...this.#failures.slice(1)]
          : this.#failures.slice(1)
      return Promise.reject(new FakeCosmosError(failure.code, 'injected failure'))
    }
    try {
      return Promise.resolve(body())
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('fake failure'))
    }
  }

  #partition(pk: string): Map<string, Stored> {
    let partition = this.#partitions.get(pk)
    if (partition === undefined) {
      partition = new Map()
      this.#partitions.set(pk, partition)
    }
    return partition
  }

  #stamp(item: Stored): Stored {
    this.#etag += 1
    item._etag = `"etag-${String(this.#etag)}"`
    return item
  }

  #existing(pk: string, id: string): Stored {
    const item = this.#partitions.get(pk)?.get(id)
    if (item === undefined) throw new FakeCosmosError(404, 'not found')
    return item
  }

  #checkMatch(item: Stored, options: CosmosRequestOptions | undefined): void {
    const condition = options?.accessCondition
    if (condition !== undefined && condition.condition !== item._etag)
      throw new FakeCosmosError(412, 'precondition failed')
  }

  #read(pk: string, id: string): CosmosItemResponse {
    const item = this.#partitions.get(pk)?.get(id)
    return item === undefined ? {} : { resource: clone(item) }
  }

  #write(body: CosmosDocument, mode: 'create' | 'upsert'): CosmosItemResponse {
    checkBody(body)
    const partition = this.#partition(body.pk)
    if (mode === 'create' && partition.has(body.id)) throw new FakeCosmosError(409, 'conflict')
    const item = this.#stamp(clone(body as unknown as Stored))
    partition.set(body.id, item)
    return { resource: clone(item) }
  }

  #replace(pk: string, id: string, body: CosmosDocument, options?: CosmosRequestOptions): CosmosItemResponse {
    checkBody(body)
    if (body.id !== id || body.pk !== pk) throw new FakeCosmosError(400, 'id or partition key changed')
    const current = this.#existing(pk, id)
    if (this.#lostReplaces > 0 && options?.accessCondition !== undefined) {
      this.#lostReplaces -= 1
      this.#stamp(current)
    }
    this.#checkMatch(current, options)
    const item = this.#stamp(clone(body as unknown as Stored))
    this.#partition(pk).set(id, item)
    return { resource: clone(item) }
  }

  #delete(pk: string, id: string, options?: CosmosRequestOptions): CosmosItemResponse {
    const current = this.#existing(pk, id)
    this.#checkMatch(current, options)
    this.#partition(pk).delete(id)
    return {}
  }

  #query(
    spec: CosmosQuerySpec,
    options: { partitionKey: string; maxItemCount: number },
  ): { fetchNext(): Promise<{ readonly resources: readonly unknown[]; readonly hasMoreResults: boolean }> } {
    let results: Stored[] | null = null
    let offset = 0
    const evaluate = (): Stored[] => {
      const { clauses, descending } = parseQuery(spec)
      const values = new Map(spec.parameters.map((parameter) => [parameter.name, parameter.value]))
      const partitionClause = clauses.find((clause) => clause.field === 'pk' && clause.operator === '=')
      if (partitionClause === undefined || values.get(partitionClause.parameter) !== options.partitionKey)
        throw new FakeCosmosError(400, 'cross-partition query')
      const direction = descending ? -1 : 1
      return [...(this.#partitions.get(options.partitionKey)?.values() ?? [])]
        .filter((item) =>
          clauses.every((clause) => {
            const value = values.get(clause.parameter)
            if (value === undefined) throw new FakeCosmosError(400, 'missing parameter')
            return matches(item, clause, value)
          }),
        )
        .sort((left, right) => direction * compareBytes(String(left.sk), String(right.sk)))
        .map(clone)
    }
    return {
      fetchNext: () =>
        this.#operation(() => {
          results ??= evaluate()
          const page = results.slice(offset, offset + options.maxItemCount)
          offset += page.length
          return { resources: page, hasMoreResults: offset < results.length }
        }),
    }
  }
}
