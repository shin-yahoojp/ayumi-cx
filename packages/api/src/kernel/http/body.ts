import { utf8Decode } from '@ayumi-cx/core'
import { ApiError, validationFailed } from './errors.js'

export const MAX_JSON_DEPTH = 16
const DIGITS_PATTERN = /^[0-9]{1,15}$/

export function declaredLength(header: string | null | undefined): number | null {
  if (header === null || header === undefined) return null
  return DIGITS_PATTERN.test(header) ? Number(header) : Number.NaN
}

export async function readLimitedBody(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = declaredLength(request.headers.get('content-length'))
  if (declared !== null && Number.isNaN(declared))
    throw validationFailed('', 'has a content length that is not a number')
  if (declared !== null && declared > limit) throw new ApiError('payload_too_large')
  if (request.body === null) return new Uint8Array(0)

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel().catch(() => undefined)
      throw new ApiError('payload_too_large')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export function exceedsJsonDepth(text: string, maxDepth: number = MAX_JSON_DEPTH): boolean {
  let depth = 0
  let inString = false
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index)
    if (inString) {
      if (unit === 0x5c) index += 1
      else if (unit === 0x22) inString = false
      continue
    }
    if (unit === 0x22) inString = true
    else if (unit === 0x7b || unit === 0x5b) {
      depth += 1
      if (depth > maxDepth) return true
    } else if (unit === 0x7d || unit === 0x5d) depth -= 1
  }
  return false
}

export function parseJsonBytes(bytes: Uint8Array<ArrayBuffer>): unknown {
  const text = utf8Decode(bytes)
  if (text === null || text.length === 0) throw new ApiError('invalid_json')
  if (exceedsJsonDepth(text)) throw validationFailed('', 'is nested deeper than 16 levels')
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new ApiError('invalid_json')
  }
}
