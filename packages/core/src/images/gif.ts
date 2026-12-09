import { concatBytes } from '../conventions/bytes.js'
import { u16le } from './bytes.js'
import { textNamesGps } from './metadata.js'
import type { ParsedImage, Size } from './parsed.js'

export const GIF_SIGNATURES = [
  [0x47, 0x49, 0x46, 0x38, 0x37, 0x61],
  [0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
] as const

const IMAGE_DESCRIPTOR = 0x2c
const EXTENSION = 0x21
const TRAILER = 0x3b
const APPLICATION = 0xff

function colorTableBytes(packed: number): number {
  return packed & 0x80 ? 3 * 2 ** ((packed & 0x07) + 1) : 0
}

interface Blocks {
  readonly end: number
  readonly payload: Uint8Array
}

function readSubBlocks(bytes: Uint8Array, start: number): Blocks | null {
  const parts: Uint8Array[] = []
  let offset = start
  while (offset < bytes.length) {
    const size = bytes[offset] ?? 0
    offset += 1
    if (size === 0) return { end: offset, payload: concatBytes(...parts) }
    if (offset + size > bytes.length) return null
    parts.push(bytes.subarray(offset, offset + size))
    offset += size
  }
  return null
}

function readImage(bytes: Uint8Array, offset: number, frames: Size[]): number | null {
  if (offset + 11 > bytes.length) return null
  frames.push({ width: u16le(bytes, offset + 5), height: u16le(bytes, offset + 7) })
  const data = offset + 10 + colorTableBytes(bytes[offset + 9] ?? 0) + 1
  if (data > bytes.length) return null
  return readSubBlocks(bytes, data)?.end ?? null
}

function readExtension(bytes: Uint8Array, offset: number, found: { location: boolean }): number | null {
  const label = bytes[offset + 1]
  if (label === undefined) return null
  const blocks = readSubBlocks(bytes, offset + 2)
  if (blocks === null) return null
  if (label === APPLICATION) {
    const raw = bytes.subarray(offset + 2, blocks.end)
    if (textNamesGps(raw) || textNamesGps(blocks.payload)) found.location = true
  }
  return blocks.end
}

export function parseGif(bytes: Uint8Array): ParsedImage | null {
  if (bytes.length < 14) return null
  const screen = { width: u16le(bytes, 6), height: u16le(bytes, 8) }
  const frames: Size[] = []
  const found = { location: false }
  let offset = 13 + colorTableBytes(bytes[10] ?? 0)
  while (offset < bytes.length) {
    const introducer = bytes[offset]
    if (introducer === TRAILER) {
      if (offset !== bytes.length - 1 || frames.length === 0) return null
      return { ...screen, frames, location: found.location }
    }
    let next: number | null = null
    if (introducer === IMAGE_DESCRIPTOR) next = readImage(bytes, offset, frames)
    else if (introducer === EXTENSION) next = readExtension(bytes, offset, found)
    if (next === null) return null
    offset = next
  }
  return null
}
