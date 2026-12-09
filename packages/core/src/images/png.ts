import { fourCc, u32be } from './bytes.js'
import { inspectExif, textNamesGps } from './metadata.js'
import { Metadata, type ParsedImage } from './parsed.js'

export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

const MAX_CHUNK_LENGTH = 0x7fffffff
const KEYWORD_LIMIT = 80

function itxtIsCompressed(data: Uint8Array): boolean | null {
  const end = data.subarray(0, KEYWORD_LIMIT + 1).indexOf(0)
  if (end < 1 || end + 2 > data.length) return null
  return data[end + 1] !== 0
}

function readChunk(metadata: Metadata, type: string, data: Uint8Array): boolean {
  if (type === 'eXIf') metadata.exif(inspectExif(data))
  else if (type === 'tEXt') metadata.text(textNamesGps(data))
  else if (type === 'iTXt') {
    const compressed = itxtIsCompressed(data)
    if (compressed === null) return false
    if (!compressed) metadata.text(textNamesGps(data))
  }
  return true
}

export function parsePng(bytes: Uint8Array): ParsedImage | null {
  const metadata = new Metadata()
  let offset = PNG_SIGNATURE.length
  let width = 0
  let height = 0
  for (let index = 0; offset + 12 <= bytes.length; index += 1) {
    const length = u32be(bytes, offset)
    const type = fourCc(bytes, offset + 4)
    const start = offset + 8
    if (length > MAX_CHUNK_LENGTH || start + length + 4 > bytes.length) return null
    const data = bytes.subarray(start, start + length)
    offset = start + length + 4
    if (index === 0) {
      if (type !== 'IHDR' || length !== 13) return null
      width = u32be(data, 0)
      height = u32be(data, 4)
    } else if (type === 'IHDR') return null
    if (type === 'IEND') {
      if (offset !== bytes.length || metadata.broken) return null
      return { width, height, frames: [], location: metadata.location }
    }
    if (!readChunk(metadata, type, data)) return null
  }
  return null
}
