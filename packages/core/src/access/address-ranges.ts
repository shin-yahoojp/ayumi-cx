import { z } from 'zod'

export const MAX_ADDRESS_RANGES = 50
export const MAX_ADDRESS_RANGE_UNITS = 43

const IPV4_PATTERN = /^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/
const IPV6_PATTERN = /^[0-9A-Fa-f:]{2,39}$/
const GROUP_PATTERN = /^[0-9A-Fa-f]{1,4}$/
const PREFIX_PATTERN = /^(?:0|[1-9][0-9]{0,2})$/
const IPV6_GROUPS = 8
const MAPPED_IPV4_PREFIX = 0xffffn
const IPV4_MASK = 0xffffffffn

export type AddressFamily = 4 | 6

export interface IpAddress {
  readonly family: AddressFamily
  readonly value: bigint
}

export interface AddressRange {
  readonly family: AddressFamily
  readonly network: bigint
  readonly prefix: number
}

const WIDTH: Readonly<Record<AddressFamily, number>> = { 4: 32, 6: 128 }

function parseIpv4(text: string): bigint | null {
  if (!IPV4_PATTERN.test(text)) return null
  let value = 0n
  for (const part of text.split('.')) {
    const octet = Number(part)
    if (octet > 255) return null
    value = (value << 8n) | BigInt(octet)
  }
  return value
}

function parseGroups(text: string): number[] | null {
  if (text === '') return []
  const groups = text.split(':')
  if (!groups.every((group) => GROUP_PATTERN.test(group))) return null
  return groups.map((group) => Number.parseInt(group, 16))
}

function parseIpv6(text: string): bigint | null {
  if (!IPV6_PATTERN.test(text)) return null
  const halves = text.split('::')
  if (halves.length > 2) return null
  const head = parseGroups(halves[0] ?? '')
  const tail = halves.length === 2 ? parseGroups(halves[1] ?? '') : []
  if (head === null || tail === null) return null
  const missing = IPV6_GROUPS - head.length - tail.length
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null
  const groups = [...head, ...new Array<number>(halves.length === 2 ? missing : 0).fill(0), ...tail]
  return groups.reduce((value, group) => (value << 16n) | BigInt(group), 0n)
}

export function parseIpAddress(text: string): IpAddress | null {
  if (text.includes('.')) {
    const value = parseIpv4(text)
    return value === null ? null : { family: 4, value }
  }
  const value = parseIpv6(text)
  return value === null ? null : { family: 6, value }
}

function hostBits(width: number, prefix: number): bigint {
  return (1n << BigInt(width - prefix)) - 1n
}

export function parseAddressRange(text: string): AddressRange | null {
  if (text.length > MAX_ADDRESS_RANGE_UNITS) return null
  const slash = text.indexOf('/')
  if (slash < 0) return null
  const prefixText = text.slice(slash + 1)
  if (!PREFIX_PATTERN.test(prefixText)) return null
  const address = parseIpAddress(text.slice(0, slash))
  if (address === null) return null
  const prefix = Number(prefixText)
  const width = WIDTH[address.family]
  if (prefix > width || (address.value & hostBits(width, prefix)) !== 0n) return null
  return { family: address.family, network: address.value, prefix }
}

export function isAddressRange(text: string): boolean {
  return parseAddressRange(text) !== null
}

export const addressRangeSchema = z.string().max(MAX_ADDRESS_RANGE_UNITS).refine(isAddressRange)

function withoutMapping(address: IpAddress): IpAddress {
  if (address.family === 6 && address.value >> 32n === MAPPED_IPV4_PREFIX) {
    return { family: 4, value: address.value & IPV4_MASK }
  }
  return address
}

export function addressInRanges(address: string, ranges: readonly AddressRange[]): boolean {
  const parsed = parseIpAddress(address)
  if (parsed === null) return false
  const candidate = withoutMapping(parsed)
  const width = WIDTH[candidate.family]
  return ranges.some((range) => {
    if (range.family !== candidate.family) return false
    const shift = BigInt(width - range.prefix)
    return candidate.value >> shift === range.network >> shift
  })
}
