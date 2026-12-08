export interface HttpApiEvent {
  readonly version?: string
  readonly rawPath?: string
  readonly rawQueryString?: string
  readonly cookies?: readonly string[]
  readonly headers?: Readonly<Record<string, string | undefined>>
  readonly body?: string
  readonly isBase64Encoded?: boolean
  readonly requestContext?: {
    readonly http?: { readonly method?: string; readonly sourceIp?: string }
  }
}

export interface HttpApiResult {
  statusCode: number
  headers: Record<string, string>
  cookies?: string[]
  body: string
  isBase64Encoded: boolean
}

export type LambdaFetch = (request: Request, socketAddress: string | null) => Promise<Response>

export const MAX_EVENT_BODY_BYTES = 6 * 1024 * 1024
const METHODS: readonly string[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
const MAX_PATH_UNITS = 4096
const MAX_QUERY_UNITS = 8192
const TEXT_TYPES: readonly string[] = [
  'application/json',
  'text/plain',
  'text/html',
  'text/css',
  'text/javascript',
]

class EventError extends Error {
  override readonly name = 'EventError'
}

function failure(statusCode: number, code: string, message: string): HttpApiResult {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
    body: JSON.stringify({ error: { code, message, requestId: '' } }),
    isBase64Encoded: false,
  }
}

function methodOf(event: HttpApiEvent): string {
  const method = event.requestContext?.http?.method?.toUpperCase()
  if (method === undefined || !METHODS.includes(method)) throw new EventError('method')
  return method
}

function pathOf(event: HttpApiEvent): string {
  const path = event.rawPath
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.length > MAX_PATH_UNITS
  )
    throw new EventError('path')
  const query = event.rawQueryString ?? ''
  if (typeof query !== 'string' || query.length > MAX_QUERY_UNITS) throw new EventError('query')
  return query === '' ? path : `${path}?${query}`
}

function headersOf(event: HttpApiEvent): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(event.headers ?? {})) {
    if (typeof value === 'string') headers.set(name, value)
  }
  const cookies = (event.cookies ?? []).filter((cookie) => typeof cookie === 'string')
  if (cookies.length > 0) headers.set('cookie', cookies.join('; '))
  return headers
}

function bodyOf(event: HttpApiEvent, method: string): Uint8Array<ArrayBuffer> | null {
  if (method === 'GET' || method === 'HEAD' || event.body === undefined || event.body === '') return null
  if (typeof event.body !== 'string' || event.body.length > MAX_EVENT_BODY_BYTES * 2)
    throw new EventError('body')
  const buffer =
    event.isBase64Encoded === true ? Buffer.from(event.body, 'base64') : Buffer.from(event.body, 'utf8')
  return new Uint8Array(buffer)
}

export function eventToRequest(event: HttpApiEvent, origin: string): Request {
  const method = methodOf(event)
  const body = bodyOf(event, method)
  const init: RequestInit = { method, headers: headersOf(event) }
  if (body !== null) init.body = body
  return new Request(new URL(pathOf(event), origin), init)
}

function isText(headers: Headers): boolean {
  if (headers.has('content-encoding')) return false
  const type = (headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  return TEXT_TYPES.includes(type)
}

export async function responseToResult(response: Response, method: string): Promise<HttpApiResult> {
  const headers: Record<string, string> = {}
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') headers[name] = value
  })
  const cookies = response.headers.getSetCookie()
  const bytes = method === 'HEAD' ? new Uint8Array() : new Uint8Array(await response.arrayBuffer())
  const text = isText(response.headers)
  const result: HttpApiResult = {
    statusCode: response.status,
    headers,
    body: text ? Buffer.from(bytes).toString('utf8') : Buffer.from(bytes).toString('base64'),
    isBase64Encoded: !text,
  }
  if (cookies.length > 0) result.cookies = cookies
  return result
}

export function createLambdaHandler(
  fetch: LambdaFetch,
  origin: string,
): (event: HttpApiEvent) => Promise<HttpApiResult> {
  return async (event) => {
    let request: Request
    try {
      request = eventToRequest(event, origin)
    } catch (error) {
      if (error instanceof EventError) return failure(400, 'validation_failed', 'The request is not valid.')
      throw error
    }
    const response = await fetch(request, event.requestContext?.http?.sourceIp ?? null)
    return responseToResult(response, request.method)
  }
}
