import { ascii, fourCc, startsWith, u16le, u24le, u32le } from './bytes.js'
import { inspectExif, textNamesGps, withoutExifPrefix } from './metadata.js'
import { Metadata, type ParsedImage, type Size } from './parsed.js'

export const RIFF_SIGNATURE = ascii('RIFF')
export const WEBP_SIGNATURE = ascii('WEBP')

const VP8_START = [0x9d, 0x01, 0x2a]
const VP8L_SIGNATURE = 0x2f

function lossySize(data: Uint8Array): Size | null {
  if (data.length < 10 || !startsWith(data, 3, VP8_START)) return null
  return { width: u16le(data, 6) & 0x3fff, height: u16le(data, 8) & 0x3fff }
}

function losslessSize(data: Uint8Array): Size | null {
  if (data.length < 5 || data[0] !== VP8L_SIGNATURE) return null
  const bits = u32le(data, 1)
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
}

function canvasSize(data: Uint8Array): Size | null {
  if (data.length < 10) return null
  return { width: u24le(data, 4) + 1, height: u24le(data, 7) + 1 }
}

interface Sizes {
  canvas: Size | null
  bitstream: Size | null
}

function readChunk(type: string, data: Uint8Array, sizes: Sizes, metadata: Metadata): boolean {
  if (type === 'VP8X') {
    sizes.canvas = canvasSize(data)
    return sizes.canvas !== null
  }
  if (type === 'VP8 ' || type === 'VP8L') {
    const size = type === 'VP8 ' ? lossySize(data) : losslessSize(data)
    if (size === null) return false
    sizes.bitstream ??= size
  } else if (type === 'EXIF') metadata.exif(inspectExif(withoutExifPrefix(data)))
  else if (type === 'XMP ') metadata.text(textNamesGps(data))
  return true
}

export function parseWebp(bytes: Uint8Array): ParsedImage | null {
  if (bytes.length < 20 || u32le(bytes, 4) + 8 !== bytes.length) return null
  const sizes: Sizes = { canvas: null, bitstream: null }
  const metadata = new Metadata()
  let offset = 12
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return null
    const type = fourCc(bytes, offset)
    const length = u32le(bytes, offset + 4)
    const start = offset + 8
    const end = start + length + (length % 2)
    if (end > bytes.length) return null
    if (!readChunk(type, bytes.subarray(start, start + length), sizes, metadata)) return null
    offset = end
  }
  const size = sizes.canvas ?? sizes.bitstream
  if (size === null || metadata.broken) return null
  return { ...size, frames: [], location: metadata.location }
}
