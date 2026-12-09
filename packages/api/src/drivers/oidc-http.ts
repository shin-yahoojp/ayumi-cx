import { base64Encode, utf8Decode, utf8Encode } from '@ayumi-cx/core'
import type { Clock } from '../kernel/ports/clock.js'
import { IssuerRefusedError, IssuerUnavailableError } from '../kernel/ports/identity-issuer.js'
import type {
  IdentityIssuer,
  IssuerMetadata,
  PublishedKey,
  TokenAuthMethod,
} from '../kernel/ports/identity-issuer.js'

export type IssuerFetch = (url: string, init: RequestInit) => Promise<Response>

export interface HttpIdentityIssuerOptions {
  readonly issuer: string
  readonly clientId: string
  readonly clientSecret: string
  readonly allowLoopbackHttp: boolean
  readonly clock: Clock
  readonly fetch?: IssuerFetch
  readonly timeoutMs?: number
}

export const ISSUER_TIMEOUT_MS = 5000
export const MAX_ISSUER_RESPONSE_BYTES = 65_536
export const ISSUER_CACHE_MS = 3_600_000
export const KEY_REFRESH_INTERVAL_MS = 60_000
export const MAX_PUBLISHED_KEYS = 50
export const MAX_ID_TOKEN_UNITS = 16_384
const MAX_ENDPOINT_UNITS = 2048
const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]']
const JSON_SUFFIX_PATTERN = /^application\/[a-z0-9.!#$&^_-]+\+json$/
const DISCOVERY_SUFFIX = '/.well-known/openid-configuration'

type JsonObject = Readonly<Record<string, unknown>>

export function discoveryUrl(issuer: string): string {
  return `${issuer.endsWith('/') ? issuer.slice(0, -1) : issuer}${DISCOVERY_SUFFIX}`
}

export function isAllowedEndpoint(text: string, allowLoopbackHttp: boolean): boolean {
  if (text.length > MAX_ENDPOINT_UNITS || text.includes('#') || !URL.canParse(text)) return false
  const url = new URL(text)
  if (url.username !== '' || url.password !== '') return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && allowLoopbackHttp && LOOPBACK_HOSTS.includes(url.hostname)
}

function isJsonMediaType(header: string | null): boolean {
  const type = (header ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  return type === 'application/json' || JSON_SUFFIX_PATTERN.test(type)
}

// The body is dropped without waiting: a stream that never settles must not hold the request open.
function discard(body: { cancel(): Promise<void> } | null | undefined): void {
  void body?.cancel().catch(() => undefined)
}

async function readLimited(response: Response): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (!Number.isFinite(declared) || declared > MAX_ISSUER_RESPONSE_BYTES) {
    discard(response.body)
    throw new IssuerUnavailableError('the answer is too large')
  }
  const reader = response.body?.getReader()
  if (reader === undefined) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_ISSUER_RESPONSE_BYTES) {
      discard(reader)
      throw new IssuerUnavailableError('the answer is too large')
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

function parseObject(bytes: Uint8Array): JsonObject {
  const text = utf8Decode(bytes)
  let value: unknown
  try {
    value = text === null ? null : JSON.parse(text)
  } catch {
    value = null
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new IssuerUnavailableError('the answer is not a JSON object')
  }
  return value as JsonObject
}

function field(object: JsonObject, name: string): unknown {
  return Object.hasOwn(object, name) ? object[name] : undefined
}

function lists(object: JsonObject, name: string, entry: string): boolean {
  const value = field(object, name)
  if (value === undefined) return true
  return Array.isArray(value) && value.includes(entry)
}

function tokenAuthMethod(document: JsonObject): TokenAuthMethod {
  const value = field(document, 'token_endpoint_auth_methods_supported')
  if (value === undefined) return 'client_secret_basic'
  if (Array.isArray(value) && value.includes('client_secret_basic')) return 'client_secret_basic'
  if (Array.isArray(value) && value.includes('client_secret_post')) return 'client_secret_post'
  throw new IssuerUnavailableError('the token endpoint accepts no client secret')
}

function formComponent(text: string): string {
  return new URLSearchParams({ v: text }).toString().slice(2)
}

interface Cached<T> {
  readonly value: T
  readonly fetchedAt: number
}

export function createHttpIdentityIssuer(options: HttpIdentityIssuerOptions): IdentityIssuer {
  const send = options.fetch ?? ((url, init) => fetch(url, init))
  const timeoutMs = options.timeoutMs ?? ISSUER_TIMEOUT_MS
  const { clock, issuer, allowLoopbackHttp } = options
  let metadataCache: Cached<IssuerMetadata> | null = null
  let metadataPending: Promise<IssuerMetadata> | null = null
  let keyCache: Cached<readonly PublishedKey[]> | null = null
  let keysPending: Promise<readonly PublishedKey[]> | null = null

  function endpoint(document: JsonObject, name: string): string {
    const value = field(document, name)
    if (typeof value !== 'string' || !isAllowedEndpoint(value, allowLoopbackHttp)) {
      throw new IssuerUnavailableError(`the discovery document has no usable ${name}`)
    }
    return value
  }

  // A request is given up when the deadline passes even if the transport ignores the signal.
  async function request(url: string, init: RequestInit): Promise<Uint8Array> {
    if (!isAllowedEndpoint(url, allowLoopbackHttp)) throw new IssuerUnavailableError('the address is refused')
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new IssuerUnavailableError('the issuer did not answer in time'))
      }, timeoutMs)
    })
    const attempt = async (): Promise<Uint8Array> => {
      const response = await send(url, {
        ...init,
        redirect: 'error',
        credentials: 'omit',
        signal: controller.signal,
      })
      if (response.status !== 200 || !isJsonMediaType(response.headers.get('content-type'))) {
        discard(response.body)
        throw response.status === 400 || response.status === 401
          ? new IssuerRefusedError()
          : new IssuerUnavailableError(`the issuer answered ${String(response.status)}`)
      }
      return readLimited(response)
    }
    try {
      return await Promise.race([attempt(), deadline])
    } catch (error) {
      if (error instanceof IssuerUnavailableError || error instanceof IssuerRefusedError) throw error
      throw new IssuerUnavailableError('the issuer could not be reached', { cause: error })
    } finally {
      clearTimeout(timer)
    }
  }

  async function getObject(url: string): Promise<JsonObject> {
    try {
      return parseObject(await request(url, { method: 'GET', headers: { accept: 'application/json' } }))
    } catch (error) {
      if (error instanceof IssuerRefusedError) throw new IssuerUnavailableError('the issuer refused a read')
      throw error
    }
  }

  async function loadMetadata(): Promise<IssuerMetadata> {
    const document = await getObject(discoveryUrl(issuer))
    if (field(document, 'issuer') !== issuer) {
      throw new IssuerUnavailableError('the discovery document names another issuer')
    }
    if (!lists(document, 'response_types_supported', 'code')) {
      throw new IssuerUnavailableError('the issuer does not offer the authorization code flow')
    }
    if (!lists(document, 'code_challenge_methods_supported', 'S256')) {
      throw new IssuerUnavailableError('the issuer does not offer S256 code challenges')
    }
    return Object.freeze({
      issuer,
      authorizationEndpoint: endpoint(document, 'authorization_endpoint'),
      tokenEndpoint: endpoint(document, 'token_endpoint'),
      jwksUri: endpoint(document, 'jwks_uri'),
      tokenAuthMethod: tokenAuthMethod(document),
    })
  }

  function metadata(): Promise<IssuerMetadata> {
    const now = clock.now()
    if (metadataCache !== null && now - metadataCache.fetchedAt < ISSUER_CACHE_MS) {
      return Promise.resolve(metadataCache.value)
    }
    metadataPending ??= loadMetadata()
      .then((value) => {
        metadataCache = { value, fetchedAt: clock.now() }
        return value
      })
      .finally(() => {
        metadataPending = null
      })
    return metadataPending
  }

  async function loadKeys(): Promise<readonly PublishedKey[]> {
    const { jwksUri } = await metadata()
    const keys = field(await getObject(jwksUri), 'keys')
    if (!Array.isArray(keys)) throw new IssuerUnavailableError('the key set has no keys')
    return Object.freeze(
      keys
        .slice(0, MAX_PUBLISHED_KEYS)
        .filter((key): key is PublishedKey => typeof key === 'object' && key !== null && !Array.isArray(key)),
    )
  }

  function keys(keyRequest: { readonly refresh: boolean }): Promise<readonly PublishedKey[]> {
    const now = clock.now()
    const fresh = keyCache !== null && now - keyCache.fetchedAt < ISSUER_CACHE_MS
    const throttled = keyCache !== null && now - keyCache.fetchedAt < KEY_REFRESH_INTERVAL_MS
    if (keyCache !== null && fresh && (!keyRequest.refresh || throttled)) {
      return Promise.resolve(keyCache.value)
    }
    keysPending ??= loadKeys()
      .then((value) => {
        keyCache = { value, fetchedAt: clock.now() }
        return value
      })
      .finally(() => {
        keysPending = null
      })
    return keysPending
  }

  function tokenRequest(meta: IssuerMetadata, redemption: Parameters<IdentityIssuer['redeem']>[0]) {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: redemption.code,
      redirect_uri: redemption.redirectUri,
      code_verifier: redemption.codeVerifier,
    })
    const headers: Record<string, string> = {
      accept: 'application/json',
      'content-type': 'application/x-www-form-urlencoded',
    }
    if (meta.tokenAuthMethod === 'client_secret_basic') {
      const pair = `${formComponent(options.clientId)}:${formComponent(options.clientSecret)}`
      headers.authorization = `Basic ${base64Encode(utf8Encode(pair))}`
    } else {
      body.set('client_id', options.clientId)
      body.set('client_secret', options.clientSecret)
    }
    return { method: 'POST', headers, body: body.toString() }
  }

  async function redeem(redemption: Parameters<IdentityIssuer['redeem']>[0]): Promise<string> {
    const meta = await metadata()
    const answer = parseObject(await request(meta.tokenEndpoint, tokenRequest(meta, redemption)))
    const idToken = field(answer, 'id_token')
    if (typeof idToken !== 'string' || idToken.length === 0 || idToken.length > MAX_ID_TOKEN_UNITS) {
      throw new IssuerRefusedError()
    }
    return idToken
  }

  return Object.freeze({ metadata, keys, redeem })
}
