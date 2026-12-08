const MAX_HEADER_UNITS = 256

export interface MediaType {
  readonly type: string
  readonly utf8: boolean
}

function unquote(value: string): string {
  return value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value
}

export function parseMediaType(header: string | null | undefined): MediaType | null {
  if (header === null || header === undefined || header.length === 0 || header.length > MAX_HEADER_UNITS)
    return null
  const [first = '', ...parameters] = header.split(';')
  const type = first.trim().toLowerCase()
  if (type === '') return null
  let utf8 = true
  for (const parameter of parameters) {
    const separator = parameter.indexOf('=')
    if (separator < 0) continue
    if (parameter.slice(0, separator).trim().toLowerCase() !== 'charset') continue
    utf8 = unquote(parameter.slice(separator + 1).trim()).toLowerCase() === 'utf-8'
  }
  return { type, utf8 }
}

export function isJsonMedia(header: string | null | undefined): boolean {
  const media = parseMediaType(header)
  return media !== null && media.utf8 && media.type === 'application/json'
}

export function isPublicBodyMedia(header: string | null | undefined): boolean {
  const media = parseMediaType(header)
  return media !== null && media.utf8 && (media.type === 'application/json' || media.type === 'text/plain')
}

export function hasContentEncoding(header: string | null | undefined): boolean {
  if (header === null || header === undefined) return false
  const value = header.trim().toLowerCase()
  return value !== '' && value !== 'identity'
}
