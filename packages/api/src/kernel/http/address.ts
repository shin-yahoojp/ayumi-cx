import { createHmac } from 'node:crypto'
import { isIPv4, isIPv6 } from 'node:net'
import { addressInRanges } from '@ayumi-cx/core'
import type { AddressRange } from '@ayumi-cx/core'
import type { Config } from '../config/config.js'

const MAX_ADDRESS_UNITS = 64
const MAX_FORWARDED_UNITS = 2048
const INSPECT = Symbol.for('nodejs.util.inspect.custom')
const PRINTABLE_FORM = '[client-address]'
export const UNKNOWN_ADDRESS_KEY = 'address:unknown'

function stripPort(text: string): string {
  if (text.startsWith('[')) {
    const end = text.indexOf(']')
    return end < 0 ? text : text.slice(1, end)
  }
  const first = text.indexOf(':')
  if (first >= 0 && first === text.lastIndexOf(':')) return text.slice(0, first)
  return text
}

function expandIpv6(address: string): number[] | null {
  const [head = '', tail, ...rest] = address.split('::')
  if (rest.length > 0) return null
  const parse = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((group) => Number.parseInt(group, 16))
  const left = parse(head)
  const right = tail === undefined ? [] : parse(tail)
  const missing = 8 - left.length - right.length
  if (tail === undefined ? missing !== 0 : missing < 1) return null
  const groups = [...left, ...new Array<number>(Math.max(0, missing)).fill(0), ...right]
  return groups.length === 8 &&
    groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff)
    ? groups
    : null
}

function mappedIpv4(address: string): string | null {
  const lower = address.toLowerCase()
  if (!lower.startsWith('::ffff:')) return null
  const candidate = lower.slice('::ffff:'.length)
  return isIPv4(candidate) ? candidate : null
}

function canonicalIpv6(address: string): string | null {
  const mapped = mappedIpv4(address)
  if (mapped !== null) return mapped
  if (address.includes('.')) return null
  const groups = expandIpv6(address)
  return groups === null ? null : groups.map((group) => group.toString(16)).join(':')
}

export function canonicalAddress(input: string | null | undefined): string | null {
  if (input === null || input === undefined) return null
  const trimmed = input.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_ADDRESS_UNITS) return null
  const bare = stripPort(trimmed)
  const zone = bare.indexOf('%')
  const address = zone < 0 ? bare : bare.slice(0, zone)
  if (isIPv4(address)) return address
  return isIPv6(address) ? canonicalIpv6(address) : null
}

// An IPv6 address is reduced to its /64 prefix, the unit an access network hands to one subscriber.
function reduceAddress(canonical: string): string {
  if (!canonical.includes(':')) return canonical
  return `${canonical.split(':').slice(0, 4).join(':')}::/64`
}

export function normalizeAddress(input: string | null | undefined): string | null {
  const canonical = canonicalAddress(input)
  return canonical === null ? null : reduceAddress(canonical)
}

export class ClientAddress {
  readonly #full: string | null
  readonly #value: string | null
  readonly limiterKey: string

  constructor(address: string | null, processKey: Uint8Array) {
    const full = canonicalAddress(address)
    const value = full === null ? null : reduceAddress(full)
    this.#full = full
    this.#value = value
    this.limiterKey =
      value === null
        ? UNKNOWN_ADDRESS_KEY
        : `address:${createHmac('sha256', processKey).update(value).digest('base64url')}`
  }

  get known(): boolean {
    return this.#value !== null
  }

  reveal(): string | null {
    return this.#value
  }

  within(ranges: readonly AddressRange[]): boolean {
    return this.#full !== null && addressInRanges(this.#full, ranges)
  }

  toJSON(): string {
    return PRINTABLE_FORM
  }

  toString(): string {
    return PRINTABLE_FORM
  }

  [INSPECT](): string {
    return PRINTABLE_FORM
  }
}

export interface AddressInput {
  readonly headers: Headers
  readonly socketAddress: string | null
  readonly edgeVerified: boolean
}

function forwardedEntry(header: string | null, hops: number): string | null {
  if (header === null || header.length > MAX_FORWARDED_UNITS) return null
  const entries = header.split(',')
  return entries[entries.length - hops] ?? null
}

export function resolveClientAddress(config: Config, input: AddressInput): string | null {
  if (config.edge === 'required') {
    if (!input.edgeVerified || config.clientAddressHeader === null) return null
    const value = input.headers.get(config.clientAddressHeader)
    return value === null || value.includes(',') ? null : canonicalAddress(value)
  }
  if (config.trustedProxyHops === 0) return canonicalAddress(input.socketAddress)
  return canonicalAddress(forwardedEntry(input.headers.get('x-forwarded-for'), config.trustedProxyHops))
}
