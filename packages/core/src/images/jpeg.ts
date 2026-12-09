import { u16be } from './bytes.js'
import { hasExifPrefix, inspectExif, textNamesGps, withoutExifPrefix } from './metadata.js'
import { Metadata, type ParsedImage, type Size } from './parsed.js'

export const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const

const START_OF_SCAN = 0xda
const END_OF_IMAGE = 0xd9
const APP1 = 0xe1
const BASELINE_FRAMES: ReadonlySet<number> = new Set([0xc0, 0xc1, 0xc2])
const OTHER_FRAMES: ReadonlySet<number> = new Set([
  0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
])

function isStandalone(marker: number): boolean {
  return marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)
}

function readFrame(data: Uint8Array): Size | null {
  if (data.length < 6) return null
  return { height: u16be(data, 1), width: u16be(data, 3) }
}

function readApp1(metadata: Metadata, data: Uint8Array): void {
  if (hasExifPrefix(data)) metadata.exif(inspectExif(withoutExifPrefix(data)))
  else metadata.text(textNamesGps(data))
}

export function parseJpeg(bytes: Uint8Array): ParsedImage | null {
  const length = bytes.length
  if (bytes[length - 2] !== 0xff || bytes[length - 1] !== END_OF_IMAGE) return null
  const metadata = new Metadata()
  let frame: Size | null = null
  let offset = 2
  while (offset < length) {
    if (bytes[offset] !== 0xff) return null
    while (bytes[offset] === 0xff) offset += 1
    const marker = bytes[offset] ?? 0
    offset += 1
    if (marker === START_OF_SCAN) {
      if (frame === null || metadata.broken) return null
      return { ...frame, frames: [], location: metadata.location }
    }
    if (marker === END_OF_IMAGE || marker === 0x00 || isStandalone(marker)) return null
    const size = u16be(bytes, offset)
    if (size < 2 || offset + size > length) return null
    const data = bytes.subarray(offset + 2, offset + size)
    offset += size
    if (OTHER_FRAMES.has(marker)) return null
    if (BASELINE_FRAMES.has(marker)) {
      if (frame !== null) return null
      frame = readFrame(data)
      if (frame === null) return null
    } else if (marker === APP1) readApp1(metadata, data)
  }
  return null
}
