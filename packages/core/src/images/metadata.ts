import { ascii, indexOfBytes, startsWith, u16be, u16le, u32be, u32le } from './bytes.js'

export type ExifResult = 'gps' | 'clean' | 'broken'

const LITTLE_ENDIAN = ascii('II*\0')
const BIG_ENDIAN = ascii('MM\0*')
const EXIF_PREFIX = ascii('Exif\0\0')
const GPS_POINTER_TAG = 0x8825
const ENTRY_BYTES = 12
const GPS_NAMES = [ascii('GPSLatitude'), ascii('GPSLongitude')]

export function withoutExifPrefix(block: Uint8Array): Uint8Array {
  return startsWith(block, 0, EXIF_PREFIX) ? block.subarray(EXIF_PREFIX.length) : block
}

export function hasExifPrefix(block: Uint8Array): boolean {
  return startsWith(block, 0, EXIF_PREFIX)
}

export function inspectExif(tiff: Uint8Array): ExifResult {
  const little = startsWith(tiff, 0, LITTLE_ENDIAN)
  if (!little && !startsWith(tiff, 0, BIG_ENDIAN)) return 'broken'
  const read16 = little ? u16le : u16be
  const read32 = little ? u32le : u32be
  const directory = read32(tiff, 4)
  if (directory < 8 || directory + 2 > tiff.length) return 'broken'
  const count = read16(tiff, directory)
  const first = directory + 2
  if (first + count * ENTRY_BYTES > tiff.length) return 'broken'
  for (let entry = 0; entry < count; entry += 1) {
    if (read16(tiff, first + entry * ENTRY_BYTES) === GPS_POINTER_TAG) return 'gps'
  }
  return 'clean'
}

export function textNamesGps(text: Uint8Array): boolean {
  return GPS_NAMES.some((name) => indexOfBytes(text, name) !== -1)
}
