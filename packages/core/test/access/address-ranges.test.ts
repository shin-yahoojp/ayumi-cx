import { describe, expect, it } from 'vitest'
import {
  MAX_ADDRESS_RANGE_UNITS,
  addressInRanges,
  addressRangeSchema,
  isAddressRange,
  parseAddressRange,
  parseIpAddress,
} from '../../src/access/index.js'
import type { AddressRange } from '../../src/access/index.js'

function ranges(...texts: string[]): AddressRange[] {
  return texts.map((text) => {
    const range = parseAddressRange(text)
    if (range === null) throw new Error(`not a range: ${text}`)
    return range
  })
}

describe('parseIpAddress', () => {
  it('reads IPv4 in dotted decimal', () => {
    expect(parseIpAddress('0.0.0.0')).toEqual({ family: 4, value: 0n })
    expect(parseIpAddress('255.255.255.255')).toEqual({ family: 4, value: 0xffffffffn })
    expect(parseIpAddress('203.0.113.7')).toEqual({ family: 4, value: 0xcb007107n })
  })

  it('reads IPv6 with and without a compressed run', () => {
    expect(parseIpAddress('::')).toEqual({ family: 6, value: 0n })
    expect(parseIpAddress('::1')).toEqual({ family: 6, value: 1n })
    expect(parseIpAddress('2001:DB8::1')).toEqual(parseIpAddress('2001:db8:0:0:0:0:0:1'))
    expect(parseIpAddress('ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')?.value).toBe((1n << 128n) - 1n)
    expect(parseIpAddress('1::')).toEqual({ family: 6, value: 1n << 112n })
  })

  it.each([
    '',
    '1.2.3',
    '1.2.3.4.5',
    '256.0.0.1',
    '01.2.3.4',
    '1.2.3.04',
    '1.2.3.-4',
    ' 1.2.3.4',
    '1.2.3.4 ',
    '1:2:3:4:5:6:7',
    '1:2:3:4:5:6:7:8:9',
    '1:2:3:4::5:6:7:8',
    '1::2::3',
    ':::',
    ':1::',
    '1:::2',
    '12345::',
    'g::1',
    '::ffff:192.0.2.1',
    'fe80::1%eth0',
    '[::1]',
    '1.2.3.4:443',
  ])('refuses %j', (text) => {
    expect(parseIpAddress(text)).toBeNull()
  })
})

describe('parseAddressRange', () => {
  it('accepts network addresses with their prefix length at both ends', () => {
    expect(parseAddressRange('0.0.0.0/0')).toEqual({ family: 4, network: 0n, prefix: 0 })
    expect(parseAddressRange('203.0.113.7/32')).toEqual({ family: 4, network: 0xcb007107n, prefix: 32 })
    expect(parseAddressRange('203.0.113.0/24')).toEqual({ family: 4, network: 0xcb007100n, prefix: 24 })
    expect(parseAddressRange('::/0')).toEqual({ family: 6, network: 0n, prefix: 0 })
    expect(parseAddressRange('2001:db8::/32')?.prefix).toBe(32)
    expect(parseAddressRange('2001:db8::1/128')?.prefix).toBe(128)
    expect(isAddressRange('ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff/128')).toBe(true)
  })

  it.each([
    '203.0.113.0',
    '203.0.113.0/',
    '203.0.113.0/33',
    '203.0.113.0/024',
    '203.0.113.0/-1',
    '203.0.113.0/24/1',
    '203.0.113.7/24',
    '0.0.0.1/0',
    '2001:db8::/129',
    '2001:db8::1/64',
    '::1/0',
    '::ffff:192.0.2.0/120',
    '/24',
    '*',
    'example.com/24',
    '1.2.3.4 /32',
  ])('refuses %j', (text) => {
    expect(parseAddressRange(text)).toBeNull()
    expect(addressRangeSchema.safeParse(text).success).toBe(false)
  })

  it('refuses text longer than the longest range', () => {
    const longest = 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff/128'
    expect(longest).toHaveLength(MAX_ADDRESS_RANGE_UNITS)
    expect(isAddressRange(`0${longest}`)).toBe(false)
  })
})

describe('addressInRanges', () => {
  it('matches the first and last address of a range and nothing next to it', () => {
    const list = ranges('203.0.113.0/24')
    expect(addressInRanges('203.0.113.0', list)).toBe(true)
    expect(addressInRanges('203.0.113.255', list)).toBe(true)
    expect(addressInRanges('203.0.112.255', list)).toBe(false)
    expect(addressInRanges('203.0.114.0', list)).toBe(false)
  })

  it('matches a single address and every address of a /0', () => {
    expect(addressInRanges('192.0.2.1', ranges('192.0.2.1/32'))).toBe(true)
    expect(addressInRanges('192.0.2.2', ranges('192.0.2.1/32'))).toBe(false)
    expect(addressInRanges('255.255.255.255', ranges('0.0.0.0/0'))).toBe(true)
    expect(addressInRanges('ffff::1', ranges('::/0'))).toBe(true)
  })

  it('matches IPv6 ranges at both ends', () => {
    const list = ranges('2001:db8:1::/48')
    expect(addressInRanges('2001:db8:1::', list)).toBe(true)
    expect(addressInRanges('2001:db8:1:ffff:ffff:ffff:ffff:ffff', list)).toBe(true)
    expect(addressInRanges('2001:db8:2::', list)).toBe(false)
    expect(addressInRanges('2001:db8:0:ffff:ffff:ffff:ffff:ffff', list)).toBe(false)
    expect(addressInRanges('2001:db8::5', ranges('2001:db8::5/128'))).toBe(true)
    expect(addressInRanges('2001:db8::6', ranges('2001:db8::5/128'))).toBe(false)
  })

  it('never crosses address families', () => {
    expect(addressInRanges('2001:db8::1', ranges('0.0.0.0/0'))).toBe(false)
    expect(addressInRanges('192.0.2.1', ranges('::/0'))).toBe(false)
    expect(addressInRanges('192.0.2.1', ranges('0.0.0.0/0', '::/0'))).toBe(true)
  })

  it('treats an IPv4-mapped IPv6 address as its IPv4 address', () => {
    expect(addressInRanges('::ffff:c000:201', ranges('192.0.2.0/24'))).toBe(true)
    expect(addressInRanges('::ffff:c000:201', ranges('::/0'))).toBe(false)
  })

  it('matches nothing with an empty list or an address it cannot read', () => {
    expect(addressInRanges('192.0.2.1', [])).toBe(false)
    expect(addressInRanges('', ranges('0.0.0.0/0', '::/0'))).toBe(false)
    expect(addressInRanges('not an address', ranges('0.0.0.0/0', '::/0'))).toBe(false)
  })
})
