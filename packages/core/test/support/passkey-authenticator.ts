import { base64UrlDecode, base64UrlEncode, concatBytes, utf8Encode } from '../../src/conventions/index.js'
import { sha256, sha256Hex } from '../../src/crypto/index.js'

export type FakeCbor =
  number | string | Uint8Array | boolean | null | FakeCbor[] | Map<number | string, FakeCbor>

function head(major: number, value: number): Uint8Array {
  if (value < 24) return Uint8Array.of((major << 5) | value)
  if (value < 0x100) return Uint8Array.of((major << 5) | 24, value)
  if (value < 0x10000) return Uint8Array.of((major << 5) | 25, value >> 8, value & 0xff)
  const bytes = new Uint8Array(5)
  bytes[0] = (major << 5) | 26
  new DataView(bytes.buffer).setUint32(1, value)
  return bytes
}

export function encodeCbor(value: FakeCbor): Uint8Array {
  if (value === false) return Uint8Array.of(0xf4)
  if (value === true) return Uint8Array.of(0xf5)
  if (value === null) return Uint8Array.of(0xf6)
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value)
  if (typeof value === 'string') {
    const bytes = utf8Encode(value)
    return concatBytes(head(3, bytes.length), bytes)
  }
  if (value instanceof Uint8Array) return concatBytes(head(2, value.length), value)
  if (Array.isArray(value)) return concatBytes(head(4, value.length), ...value.map(encodeCbor))
  const parts: Uint8Array[] = [head(5, value.size)]
  for (const [key, item] of value) parts.push(encodeCbor(key), encodeCbor(item))
  return concatBytes(...parts)
}

export type FakeAlgorithm = -7 | -8 | -257

export interface FakePasskey {
  readonly alg: FakeAlgorithm
  readonly credentialId: Uint8Array
  readonly coseKey: Map<number, FakeCbor>
  readonly sign: (data: Uint8Array) => Promise<Uint8Array>
}

function derInteger(scalar: Uint8Array): Uint8Array {
  let start = 0
  while (start < scalar.length - 1 && scalar[start] === 0) start += 1
  const trimmed = scalar.slice(start)
  const padded = (trimmed[0] ?? 0) >= 0x80 ? concatBytes(Uint8Array.of(0), trimmed) : trimmed
  return concatBytes(Uint8Array.of(0x02, padded.length), padded)
}

export function rawToDer(raw: Uint8Array): Uint8Array {
  const body = concatBytes(derInteger(raw.slice(0, 32)), derInteger(raw.slice(32)))
  return concatBytes(Uint8Array.of(0x30, body.length), body)
}

function decoded(text: string | undefined): Uint8Array {
  const bytes = base64UrlDecode(text ?? '')
  if (bytes === null) throw new TypeError('the key could not be exported')
  return bytes
}

async function ecKey(): Promise<Pick<FakePasskey, 'coseKey' | 'sign'>> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const coseKey = new Map<number, FakeCbor>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, decoded(jwk.x)],
    [-3, decoded(jwk.y)],
  ])
  const sign = async (data: Uint8Array): Promise<Uint8Array> =>
    rawToDer(
      new Uint8Array(
        await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new Uint8Array(data)),
      ),
    )
  return { coseKey, sign }
}

async function edKey(): Promise<Pick<FakePasskey, 'coseKey' | 'sign'>> {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  const coseKey = new Map<number, FakeCbor>([
    [1, 1],
    [3, -8],
    [-1, 6],
    [-2, raw],
  ])
  const sign = async (data: Uint8Array): Promise<Uint8Array> =>
    new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new Uint8Array(data)))
  return { coseKey, sign }
}

async function rsaKey(bits: number): Promise<Pick<FakePasskey, 'coseKey' | 'sign'>> {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: bits,
      publicExponent: Uint8Array.of(1, 0, 1),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const coseKey = new Map<number, FakeCbor>([
    [1, 3],
    [3, -257],
    [-1, decoded(jwk.n)],
    [-2, decoded(jwk.e)],
  ])
  const sign = async (data: Uint8Array): Promise<Uint8Array> =>
    new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new Uint8Array(data)))
  return { coseKey, sign }
}

export async function createFakePasskey(alg: FakeAlgorithm = -7, rsaBits = 2048): Promise<FakePasskey> {
  const credentialId = crypto.getRandomValues(new Uint8Array(32))
  const key = alg === -7 ? await ecKey() : alg === -8 ? await edKey() : await rsaKey(rsaBits)
  return { alg, credentialId, ...key }
}

export const RP_ID = 'console.example.com'
export const ORIGIN = 'https://console.example.com'

export interface ClientDataOptions {
  readonly type?: string
  readonly challenge?: Uint8Array
  readonly origin?: string
  readonly extra?: Record<string, unknown>
}

export function clientData(challenge: Uint8Array, type: string, options: ClientDataOptions = {}): Uint8Array {
  return utf8Encode(
    JSON.stringify({
      type: options.type ?? type,
      challenge: base64UrlEncode(options.challenge ?? challenge),
      origin: options.origin ?? ORIGIN,
      crossOrigin: false,
      ...options.extra,
    }),
  )
}

export interface AuthenticatorDataOptions {
  readonly rpId?: string
  readonly flags?: number
  readonly signCount?: number
  readonly attested?: { readonly credentialId: Uint8Array; readonly coseKey: FakeCbor } | null
  readonly extensions?: Uint8Array
  readonly trailing?: Uint8Array
}

export const FLAGS = { up: 0x01, uv: 0x04, be: 0x08, bs: 0x10, at: 0x40, ed: 0x80 } as const

export async function authenticatorData(options: AuthenticatorDataOptions = {}): Promise<Uint8Array> {
  const count = new Uint8Array(4)
  new DataView(count.buffer).setUint32(0, options.signCount ?? 0)
  const flags = options.flags ?? FLAGS.up
  const parts: Uint8Array[] = [await sha256(utf8Encode(options.rpId ?? RP_ID)), Uint8Array.of(flags), count]
  const attested = options.attested
  if (attested) {
    const length = attested.credentialId.length
    parts.push(new Uint8Array(16), Uint8Array.of(length >> 8, length & 0xff), attested.credentialId)
    parts.push(encodeCbor(attested.coseKey))
  }
  if (options.extensions) parts.push(options.extensions)
  if (options.trailing) parts.push(options.trailing)
  return concatBytes(...parts)
}

export function attestationObject(authData: Uint8Array, fmt = 'none'): Uint8Array {
  return encodeCbor(
    new Map<string, FakeCbor>([
      ['fmt', fmt],
      ['attStmt', new Map()],
      ['authData', authData],
    ]),
  )
}

export interface Challenge {
  readonly bytes: Uint8Array
  readonly hash: string
}

export async function newChallenge(): Promise<Challenge> {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return { bytes, hash: await sha256Hex(bytes) }
}

export async function signAssertion(
  passkey: FakePasskey,
  authData: Uint8Array,
  clientDataJSON: Uint8Array,
): Promise<Uint8Array> {
  return passkey.sign(concatBytes(authData, await sha256(clientDataJSON)))
}
