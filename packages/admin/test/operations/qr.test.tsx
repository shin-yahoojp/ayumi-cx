import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  MAX_VERSION,
  alignmentPositions,
  byteCapacity,
  encodeQr,
  formatBits,
  versionBits,
} from '../../src/features/operations/qr/encoder.js'
import { QrCode, qrPath } from '../../src/features/operations/qr/qr-code.js'
import { ALIGNMENT_CENTERS, BLOCKS_LEVEL_M, decodeQr, hasFinderAt, rowsOf } from './qr-decoder.js'
import { QR_REFERENCES } from './qr-reference.js'

const OTPAUTH =
  'otpauth://totp/Ayumi%20(prod):operator%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Ayumi%20(prod)&algorithm=SHA1&digits=6&period=30'

describe('QR encoder', () => {
  it.each(QR_REFERENCES)('reproduces the reference matrix for "$input"', (reference) => {
    const matrix = encodeQr(reference.input, { mask: reference.mask })
    expect(rowsOf(matrix.modules)).toEqual(reference.rows)
  })

  it('covers versions 1, 2, 7, 9 and 15 with the reference matrices', () => {
    const versions = QR_REFERENCES.map((reference) => (reference.rows.length - 17) / 4)
    expect(versions).toEqual([1, 2, 7, 9, 15])
  })

  it('chooses the smallest version that holds the text at level M', () => {
    expect(byteCapacity(1)).toBe(14)
    expect(byteCapacity(10)).toBe(213)
    expect(byteCapacity(40)).toBe(2331)
    expect(encodeQr('a'.repeat(14)).version).toBe(1)
    expect(encodeQr('a'.repeat(15)).version).toBe(2)
    expect(encodeQr('a'.repeat(213)).version).toBe(10)
    expect(encodeQr('a'.repeat(214)).version).toBe(11)
  })

  it('refuses text that does not fit or is not well-formed', () => {
    expect(() => encodeQr('a'.repeat(byteCapacity(MAX_VERSION) + 1))).toThrow(RangeError)
    expect(() => encodeQr('\ud800')).toThrow(RangeError)
  })

  it('places finder, timing, format and version patterns where the specification puts them', () => {
    const matrix = encodeQr(OTPAUTH)
    const { modules, size, version, mask } = matrix
    expect(hasFinderAt(modules, 0, 0)).toBe(true)
    expect(hasFinderAt(modules, 0, size - 7)).toBe(true)
    expect(hasFinderAt(modules, size - 7, 0)).toBe(true)
    for (let i = 8; i < size - 8; i++) {
      expect(modules[6]?.[i]).toBe(i % 2 === 0)
      expect(modules[i]?.[6]).toBe(i % 2 === 0)
    }
    expect(modules[size - 8]?.[8]).toBe(true)
    const decoded = decodeQr(modules)
    expect(decoded).toMatchObject({ level: 'M', version, mask })
  })

  it('agrees with the specification tables for alignment centers and block structure', () => {
    for (let version = 1; version <= 20; version++) {
      expect(alignmentPositions(version)).toEqual(ALIGNMENT_CENTERS[version])
      const groups = BLOCKS_LEVEL_M[version] ?? []
      const data = groups.reduce((sum, [count, , dataLength]) => sum + count * dataLength, 0)
      const lengthBits = version <= 9 ? 8 : 16
      expect(byteCapacity(version)).toBe(Math.floor((data * 8 - 4 - lengthBits) / 8))
    }
  })

  it('computes the known format and version code words', () => {
    expect(formatBits(0)).toBe(0b101010000010010)
    expect(formatBits(5)).toBe(0b100000011001110)
    expect(versionBits(7)).toBe(0x07c94)
    expect(versionBits(40)).toBe(0x28c69)
  })

  it.each([
    ['hello'],
    [OTPAUTH],
    ['Ayumi 歩み ✓ — mixed width text'],
    ['x'.repeat(300)],
    ['otpauth://totp/' + '%41'.repeat(160)],
  ])('round-trips "%s" through the independent decoder under every mask', (text) => {
    for (let mask = 0; mask < 8; mask++) {
      const matrix = encodeQr(text, { mask })
      expect(decodeQr(matrix.modules).text).toBe(text)
    }
    expect(decodeQr(encodeQr(text).modules).text).toBe(text)
  })

  it('renders an SVG image with a quiet zone and no style attribute', () => {
    const { container } = render(<QrCode text="hello" label="Code for the authenticator app" />)
    const svg = container.querySelector('svg')
    expect(svg).toHaveAttribute('role', 'img')
    expect(svg).toHaveAttribute('aria-label', 'Code for the authenticator app')
    expect(svg).toHaveAttribute('viewBox', '0 0 29 29')
    expect(container.innerHTML).not.toContain('style=')
    const path = qrPath(encodeQr('hello'))
    expect(path.startsWith('M4 4h7v1h-7z')).toBe(true)
  })
})
