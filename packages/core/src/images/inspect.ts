import { MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE } from '../model/limits.js'
import type { ImageType } from '../model/admin.js'
import { startsWith } from './bytes.js'
import { GIF_SIGNATURES, parseGif } from './gif.js'
import { JPEG_SIGNATURE, parseJpeg } from './jpeg.js'
import type { ParsedImage, Size } from './parsed.js'
import { PNG_SIGNATURE, parsePng } from './png.js'
import { RIFF_SIGNATURE, WEBP_SIGNATURE, parseWebp } from './webp.js'

export type ImageProblem = 'too_large' | 'unsupported_type' | 'malformed' | 'dimensions' | 'location'

export type ImageInspection =
  | { readonly ok: true; readonly type: ImageType; readonly width: number; readonly height: number }
  | { readonly ok: false; readonly problem: ImageProblem }

function detectType(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, 0, PNG_SIGNATURE)) return 'png'
  if (startsWith(bytes, 0, JPEG_SIGNATURE)) return 'jpeg'
  if (GIF_SIGNATURES.some((signature) => startsWith(bytes, 0, signature))) return 'gif'
  if (startsWith(bytes, 0, RIFF_SIGNATURE) && startsWith(bytes, 8, WEBP_SIGNATURE)) return 'webp'
  return null
}

const PARSERS: Readonly<Record<ImageType, (bytes: Uint8Array) => ParsedImage | null>> = {
  png: parsePng,
  jpeg: parseJpeg,
  gif: parseGif,
  webp: parseWebp,
}

function isEmpty(size: Size): boolean {
  return size.width === 0 || size.height === 0
}

function exceedsLimits(size: Size): boolean {
  return (
    size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE || size.width * size.height > MAX_IMAGE_PIXELS
  )
}

export function inspectImage(bytes: Uint8Array): ImageInspection {
  if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, problem: 'too_large' }
  const type = detectType(bytes)
  if (type === null) return { ok: false, problem: 'unsupported_type' }
  const parsed = PARSERS[type](bytes)
  const sizes = parsed === null ? [] : [parsed, ...parsed.frames]
  if (parsed === null || sizes.some(isEmpty)) return { ok: false, problem: 'malformed' }
  if (sizes.some(exceedsLimits)) return { ok: false, problem: 'dimensions' }
  if (parsed.location) return { ok: false, problem: 'location' }
  return { ok: true, type, width: parsed.width, height: parsed.height }
}
