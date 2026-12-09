import type { ImageType } from '../model/admin.js'

const EXTENSIONS: Readonly<Record<ImageType, string>> = { png: 'png', jpeg: 'jpg', gif: 'gif', webp: 'webp' }
const TYPES_BY_EXTENSION: ReadonlyMap<string, ImageType> = new Map([
  ['png', 'png'],
  ['jpg', 'jpeg'],
  ['gif', 'gif'],
  ['webp', 'webp'],
])

export const IMAGE_PATH_PATTERN = /^\/images\/([0-9a-f]{64})\.(png|jpg|gif|webp)$/
const NAMED_IMAGE = /\/images\/([0-9a-f]{64})\.(?:png|jpg|gif|webp)/g
const PERCENT_ESCAPE = /%([0-9A-Fa-f]{2})/g
const PATH_CHARACTER = /^[0-9A-Za-z./_-]$/

export function imageExtension(type: ImageType): string {
  return EXTENSIONS[type]
}

export function imageFileName(id: string, type: ImageType): string {
  return `${id}.${EXTENSIONS[type]}`
}

export function imagePath(id: string, type: ImageType): string {
  return `/images/${imageFileName(id, type)}`
}

export function parseImagePath(path: string): { id: string; type: ImageType } | null {
  const match = IMAGE_PATH_PATTERN.exec(path)
  const type = TYPES_BY_EXTENSION.get(match?.[2] ?? '')
  if (match?.[1] === undefined || type === undefined) return null
  return { id: match[1], type }
}

function unescapePath(text: string): string {
  return text.replace(PERCENT_ESCAPE, (escape, hex: string) => {
    const character = String.fromCharCode(Number.parseInt(hex, 16))
    return PATH_CHARACTER.test(character) ? character : escape
  })
}

export function imageIdsIn(html: string, css: string): string[] {
  const ids = new Set<string>()
  for (const text of [html, css]) {
    for (const match of unescapePath(text).matchAll(NAMED_IMAGE)) ids.add(match[1] ?? '')
  }
  return [...ids].sort()
}
