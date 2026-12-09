import { utf8Decode } from '../conventions/index.js'

export const CBOR_MAX_DEPTH = 8
export const CBOR_MAX_ITEMS = 1024

export type CborKey = number | string
export type CborValue = number | string | Uint8Array | boolean | null | CborValue[] | CborMap
export type CborMap = ReadonlyMap<CborKey, CborValue>

export type CborFailure =
  | 'truncated'
  | 'indefinite_length'
  | 'tag'
  | 'float'
  | 'simple_value'
  | 'reserved'
  | 'integer_range'
  | 'invalid_text'
  | 'map_key'
  | 'duplicate_key'
  | 'too_deep'
  | 'too_many_items'
  | 'trailing_bytes'

export class CborError extends Error {
  override readonly name = 'CborError'

  constructor(readonly reason: CborFailure) {
    super(`the CBOR input was refused: ${reason}`)
  }
}

export interface CborItem {
  readonly value: CborValue
  readonly end: number
}

const SIMPLE_FALSE = 20
const SIMPLE_TRUE = 21
const SIMPLE_NULL = 22

class Reader {
  private items = 0

  constructor(
    private readonly bytes: Uint8Array,
    public offset: number,
  ) {}

  private byte(): number {
    const value = this.bytes[this.offset]
    if (value === undefined) throw new CborError('truncated')
    this.offset += 1
    return value
  }

  private take(length: number): Uint8Array {
    if (length > this.bytes.length - this.offset) throw new CborError('truncated')
    const slice = this.bytes.slice(this.offset, this.offset + length)
    this.offset += length
    return slice
  }

  private argument(info: number): number {
    if (info < 24) return info
    if (info === 31) throw new CborError('indefinite_length')
    if (info > 27) throw new CborError('reserved')
    const size = 1 << (info - 24)
    let value = 0
    for (let index = 0; index < size; index += 1) value = value * 256 + this.byte()
    if (value > Number.MAX_SAFE_INTEGER) throw new CborError('integer_range')
    return value
  }

  private count(): void {
    this.items += 1
    if (this.items > CBOR_MAX_ITEMS) throw new CborError('too_many_items')
  }

  item(depth: number): CborValue {
    if (depth > CBOR_MAX_DEPTH) throw new CborError('too_deep')
    this.count()
    const initial = this.byte()
    const major = initial >> 5
    const info = initial & 31
    if (major === 7) return this.simple(info)
    if (major === 6) throw new CborError('tag')
    const argument = this.argument(info)
    switch (major) {
      case 0:
        return argument
      case 1:
        return -1 - argument
      case 2:
        return this.take(argument)
      case 3: {
        const text = utf8Decode(this.take(argument))
        if (text === null) throw new CborError('invalid_text')
        return text
      }
      case 4:
        return this.array(argument, depth)
      default:
        return this.map(argument, depth)
    }
  }

  private simple(info: number): CborValue {
    if (info >= 25 && info <= 27) throw new CborError('float')
    if (info === 31) throw new CborError('indefinite_length')
    if (info === SIMPLE_FALSE) return false
    if (info === SIMPLE_TRUE) return true
    if (info === SIMPLE_NULL) return null
    throw new CborError('simple_value')
  }

  private array(length: number, depth: number): CborValue[] {
    if (length > CBOR_MAX_ITEMS) throw new CborError('too_many_items')
    const result: CborValue[] = []
    for (let index = 0; index < length; index += 1) result.push(this.item(depth + 1))
    return result
  }

  private map(length: number, depth: number): CborMap {
    if (length > CBOR_MAX_ITEMS) throw new CborError('too_many_items')
    const result = new Map<CborKey, CborValue>()
    for (let index = 0; index < length; index += 1) {
      const key = this.item(depth + 1)
      if (typeof key !== 'number' && typeof key !== 'string') throw new CborError('map_key')
      if (result.has(key)) throw new CborError('duplicate_key')
      result.set(key, this.item(depth + 1))
    }
    return result
  }
}

export function decodeCborItem(bytes: Uint8Array, offset = 0): CborItem {
  const reader = new Reader(bytes, offset)
  const value = reader.item(1)
  return { value, end: reader.offset }
}

export function decodeCbor(bytes: Uint8Array): CborValue {
  const { value, end } = decodeCborItem(bytes)
  if (end !== bytes.length) throw new CborError('trailing_bytes')
  return value
}

export function isCborMap(value: CborValue | undefined): value is CborMap {
  return value instanceof Map
}
