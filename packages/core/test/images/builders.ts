import { concatBytes } from '../../src/conventions/bytes.js'

export function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (character) => character.charCodeAt(0))
}

function be16(value: number): number[] {
  return [(value >>> 8) & 0xff, value & 0xff]
}

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

function le16(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff]
}

function le24(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff]
}

function le32(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]
}

export function exifBlock(
  options: { gps?: boolean; entries?: number; nextDirectory?: boolean } = {},
): Uint8Array {
  const tags = [0x0112, ...(options.gps === true ? [0x8825] : [])]
  const count = options.entries ?? tags.length
  const entries = tags.slice(0, count).flatMap((tag) => [...le16(tag), ...le16(4), ...le32(1), ...le32(0)])
  const next = options.nextDirectory === true ? le32(8 + 2 + entries.length + 4) : le32(0)
  return Uint8Array.from([0x49, 0x49, 0x2a, 0x00, ...le32(8), ...le16(count), ...entries, ...next])
}

export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.from(be32(data.length)), ascii(type), data, Uint8Array.from([0, 0, 0, 0]))
}

export function png(
  options: { width?: number; height?: number; chunks?: Uint8Array[]; trailing?: Uint8Array } = {},
): Uint8Array {
  const header = Uint8Array.from([...be32(options.width ?? 2), ...be32(options.height ?? 2), 8, 6, 0, 0, 0])
  return concatBytes(
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    ...(options.chunks ?? []),
    pngChunk('IDAT', Uint8Array.from([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01])),
    pngChunk('IEND', new Uint8Array(0)),
    options.trailing ?? new Uint8Array(0),
  )
}

export function jpegSegment(marker: number, data: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.from([0xff, marker, ...be16(data.length + 2)]), data)
}

export function jpeg(
  options: {
    width?: number
    height?: number
    segments?: Uint8Array[]
    frameMarker?: number
    afterScan?: Uint8Array
  } = {},
): Uint8Array {
  const frame = Uint8Array.from([8, ...be16(options.height ?? 2), ...be16(options.width ?? 2), 1, 1, 0x11, 0])
  return concatBytes(
    Uint8Array.from([0xff, 0xd8]),
    ...(options.segments ?? []),
    jpegSegment(options.frameMarker ?? 0xc0, frame),
    jpegSegment(0xda, Uint8Array.from([1, 1, 0, 0, 0x3f, 0])),
    Uint8Array.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]),
    options.afterScan ?? new Uint8Array(0),
    Uint8Array.from([0xff, 0xd9]),
  )
}

export function exifSegment(options: Parameters<typeof exifBlock>[0] = {}): Uint8Array {
  return jpegSegment(0xe1, concatBytes(ascii('Exif\0\0'), exifBlock(options)))
}

function gifImage(width: number, height: number): number[] {
  return [0x2c, ...le16(0), ...le16(0), ...le16(width), ...le16(height), 0, 2, 2, 0x4c, 0x01, 0]
}

export function gifApplication(identifier: string, payload: Uint8Array): Uint8Array {
  return concatBytes(
    Uint8Array.from([0x21, 0xff, 11]),
    ascii(identifier),
    Uint8Array.from([payload.length]),
    payload,
    Uint8Array.from([0]),
  )
}

export function gif(
  options: {
    width?: number
    height?: number
    frames?: [number, number][]
    blocks?: Uint8Array[]
    trailing?: Uint8Array
  } = {},
): Uint8Array {
  const frames = options.frames ?? [[options.width ?? 2, options.height ?? 2]]
  return concatBytes(
    ascii('GIF89a'),
    Uint8Array.from([
      ...le16(options.width ?? 2),
      ...le16(options.height ?? 2),
      0x80,
      0,
      0,
      0,
      0,
      0,
      255,
      255,
      255,
    ]),
    ...(options.blocks ?? []),
    ...frames.map(([width, height]) => Uint8Array.from(gifImage(width, height))),
    Uint8Array.from([0x3b]),
    options.trailing ?? new Uint8Array(0),
  )
}

export function riffChunk(type: string, data: Uint8Array): Uint8Array {
  const padding = data.length % 2 === 1 ? Uint8Array.from([0]) : new Uint8Array(0)
  return concatBytes(ascii(type), Uint8Array.from(le32(data.length)), data, padding)
}

export function vp8l(width: number, height: number): Uint8Array {
  const bits = (width - 1) | ((height - 1) << 14)
  return riffChunk('VP8L', Uint8Array.from([0x2f, ...le32(bits >>> 0), 0, 0, 0]))
}

export function vp8(width: number, height: number): Uint8Array {
  return riffChunk(
    'VP8 ',
    Uint8Array.from([0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(width), ...le16(height), 0, 0]),
  )
}

export function vp8x(width: number, height: number): Uint8Array {
  return riffChunk('VP8X', Uint8Array.from([0x08, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)]))
}

export function webp(chunks: Uint8Array[] = [vp8l(2, 2)], declaredExtra = 0): Uint8Array {
  const body = concatBytes(ascii('WEBP'), ...chunks)
  return concatBytes(ascii('RIFF'), Uint8Array.from(le32(body.length + declaredExtra)), body)
}
