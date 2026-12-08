import type { CallCandidate, PropertyOccurrence } from './model.js'
import {
  lowerCamel,
  normalizeEventName,
  normalizePropertyKey,
  uniqueIdentifier,
  uniqueName,
  upperCamel,
} from './names.js'

const MAX_NAME_UNITS = 64
const MAX_EVENT_PROPERTIES = 32

export type PropertyFlag = 'mixed_types' | 'not_literal' | 'nested'

export interface CatalogProperty {
  readonly key: string
  readonly legacyKey: string
  readonly parameter: string
  readonly type: 'string' | 'number' | 'boolean' | 'union'
  readonly integer: boolean
  readonly optional: boolean
  readonly flags: readonly PropertyFlag[]
}

export interface Occurrence {
  readonly file: string
  readonly line: number
  readonly column: number
}

export interface CatalogEvent {
  readonly name: string
  readonly legacyName: string
  readonly functionName: string
  readonly typeName: string
  readonly properties: readonly CatalogProperty[]
  readonly occurrences: readonly Occurrence[]
}

export interface Catalog {
  readonly events: readonly CatalogEvent[]
  readonly tooManyProperties: readonly string[]
  byLegacyName(legacy: string): CatalogEvent | undefined
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

interface KeyStats {
  types: Set<PropertyOccurrence['type']>
  integer: boolean
  count: number
}

function keyStats(calls: readonly CallCandidate[]): Map<string, KeyStats> {
  const stats = new Map<string, KeyStats>()
  for (const call of calls) {
    for (const property of call.properties ?? []) {
      const entry = stats.get(property.key) ?? { types: new Set(), integer: true, count: 0 }
      entry.types.add(property.type)
      entry.integer &&= property.type !== 'number' || property.integer
      entry.count += 1
      stats.set(property.key, entry)
    }
  }
  return stats
}

function propertyOf(
  legacyKey: string,
  stats: KeyStats,
  total: number,
  taken: Set<string>,
  parameters: Set<string>,
) {
  const flags: PropertyFlag[] = []
  if (stats.types.has('nested')) flags.push('nested')
  if (stats.types.has('unknown')) flags.push('not_literal')
  const literalTypes = [...stats.types].filter((type) => type !== 'nested' && type !== 'unknown')
  if (literalTypes.length > 1) flags.push('mixed_types')
  const only = literalTypes[0]
  const type: CatalogProperty['type'] =
    flags.length === 0 && (only === 'string' || only === 'number' || only === 'boolean') ? only : 'union'
  const key = uniqueName(normalizePropertyKey(legacyKey), taken, MAX_NAME_UNITS)
  return {
    key,
    legacyKey,
    parameter: uniqueIdentifier(lowerCamel(key, 'value'), parameters),
    type,
    integer: type === 'number' && stats.integer,
    optional: stats.count < total,
    flags,
  }
}

function eventOf(
  legacyName: string,
  calls: readonly CallCandidate[],
  eventNames: Set<string>,
  identifiers: Set<string>,
): CatalogEvent {
  const name = uniqueName(normalizeEventName(legacyName), eventNames, MAX_NAME_UNITS)
  const stats = keyStats(calls)
  const takenKeys = new Set<string>()
  const parameters = new Set<string>()
  const properties = [...stats.keys()].sort(compareText).map((legacyKey) => {
    const entry = stats.get(legacyKey)
    if (entry === undefined) throw new RangeError('missing key statistics')
    return propertyOf(legacyKey, entry, calls.length, takenKeys, parameters)
  })
  const functionName = uniqueIdentifier(lowerCamel(name, 'event'), identifiers)
  return {
    name,
    legacyName,
    functionName,
    typeName: `${upperCamel(functionName)}Event`,
    properties,
    occurrences: calls.map((call) => ({ file: call.file, line: call.line, column: call.column })),
  }
}

export function isCatalogCandidate(call: CallCandidate): boolean {
  return call.kind === 'event' && call.problem === null && call.nameText !== null && call.properties !== null
}

export function buildCatalog(calls: readonly CallCandidate[]): Catalog {
  const byName = new Map<string, CallCandidate[]>()
  for (const call of calls) {
    if (!isCatalogCandidate(call) || call.nameText === null) continue
    const list = byName.get(call.nameText) ?? []
    list.push(call)
    byName.set(call.nameText, list)
  }
  const eventNames = new Set<string>()
  const identifiers = new Set<string>()
  const events: CatalogEvent[] = []
  const tooManyProperties: string[] = []
  for (const legacyName of [...byName.keys()].sort(compareText)) {
    const list = byName.get(legacyName) ?? []
    if (keyStats(list).size > MAX_EVENT_PROPERTIES) {
      tooManyProperties.push(legacyName)
      continue
    }
    events.push(eventOf(legacyName, list, eventNames, identifiers))
  }
  const index = new Map(events.map((event) => [event.legacyName, event]))
  return { events, tooManyProperties, byLegacyName: (legacy) => index.get(legacy) }
}
