export type QueryValue = string | number | boolean | null | undefined
export type QueryParams = Readonly<Record<string, QueryValue>>

export function apiPath(strings: TemplateStringsArray, ...values: readonly (string | number)[]): string {
  let path = strings[0] ?? ''
  values.forEach((value, index) => {
    const segment = String(value)
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new TypeError('A path segment must not be empty or a dot segment')
    }
    path += encodeURIComponent(segment) + (strings[index + 1] ?? '')
  })
  return path
}

export function buildQuery(params: QueryParams | undefined): string {
  if (!params) return ''
  const search = new URLSearchParams()
  for (const key of Object.keys(params)) {
    const value = params[key]
    if (value === undefined || value === null || value === '') continue
    search.append(key, String(value))
  }
  const text = search.toString()
  return text.length > 0 ? `?${text}` : ''
}
