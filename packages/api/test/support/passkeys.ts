import {
  base64UrlDecode,
  base64UrlEncode,
  concatBytes,
  passkeyCreationOptionsResponseSchema,
  passkeyRequestOptionsResponseSchema,
  sha256,
  utf8Encode,
} from '@ayumi-cx/core'
import type {
  AuthenticationResponseJSON,
  PasskeyCreationOptions,
  PasskeyRequestOptions,
  RegistrationResponseJSON,
} from '@ayumi-cx/core'
import { TEST_PUBLIC_URL } from './config.js'

type FakeCbor = number | string | Uint8Array | boolean | null | FakeCbor[] | Map<number | string, FakeCbor>

function head(major: number, value: number): Uint8Array {
  if (value < 24) return Uint8Array.of((major << 5) | value)
  if (value < 0x100) return Uint8Array.of((major << 5) | 24, value)
  return Uint8Array.of((major << 5) | 25, value >> 8, value & 0xff)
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

function derInteger(scalar: Uint8Array): Uint8Array {
  let start = 0
  while (start < scalar.length - 1 && scalar[start] === 0) start += 1
  const trimmed = scalar.slice(start)
  const padded = (trimmed[0] ?? 0) >= 0x80 ? concatBytes(Uint8Array.of(0), trimmed) : trimmed
  return concatBytes(Uint8Array.of(0x02, padded.length), padded)
}

function rawToDer(raw: Uint8Array): Uint8Array {
  const body = concatBytes(derInteger(raw.slice(0, 32)), derInteger(raw.slice(32)))
  return concatBytes(Uint8Array.of(0x30, body.length), body)
}

function decoded(text: string | undefined): Uint8Array {
  const bytes = base64UrlDecode(text ?? '')
  if (bytes === null) throw new TypeError('the key could not be exported')
  return bytes
}

export type FakeAlgorithm = -7 | -8 | -257

export interface FakeAuthenticator {
  readonly alg: FakeAlgorithm
  readonly credentialId: Uint8Array
  readonly coseKey: Map<number, FakeCbor>
  readonly sign: (data: Uint8Array) => Promise<Uint8Array>
  signCount: number
}

async function keyPair(alg: FakeAlgorithm): Promise<Pick<FakeAuthenticator, 'coseKey' | 'sign'>> {
  if (alg === -8) {
    const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
    return {
      coseKey: new Map<number, FakeCbor>([
        [1, 1],
        [3, -8],
        [-1, 6],
        [-2, raw],
      ]),
      sign: async (data) =>
        new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new Uint8Array(data))),
    }
  }
  if (alg === -257) {
    const pair = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: Uint8Array.of(1, 0, 1),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    )
    const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
    return {
      coseKey: new Map<number, FakeCbor>([
        [1, 3],
        [3, -257],
        [-1, decoded(jwk.n)],
        [-2, decoded(jwk.e)],
      ]),
      sign: async (data) =>
        new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new Uint8Array(data))),
    }
  }
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  return {
    coseKey: new Map<number, FakeCbor>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, decoded(jwk.x)],
      [-3, decoded(jwk.y)],
    ]),
    sign: async (data) =>
      rawToDer(
        new Uint8Array(
          await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new Uint8Array(data)),
        ),
      ),
  }
}

export async function createFakeAuthenticator(alg: FakeAlgorithm = -7): Promise<FakeAuthenticator> {
  return {
    alg,
    credentialId: crypto.getRandomValues(new Uint8Array(32)),
    ...(await keyPair(alg)),
    signCount: 0,
  }
}

const FLAG_UP = 0x01
const FLAG_UV = 0x04
const FLAG_AT = 0x40

export interface CeremonyOverrides {
  readonly origin?: string
  readonly type?: string
  readonly challenge?: string
  readonly rpId?: string
  readonly flags?: number
  readonly signCount?: number
  readonly userHandle?: string | null
  readonly rawId?: string
  readonly corruptSignature?: boolean
}

function clientDataJson(challenge: string, type: string, overrides: CeremonyOverrides): Uint8Array {
  return utf8Encode(
    JSON.stringify({
      type: overrides.type ?? type,
      challenge: overrides.challenge ?? challenge,
      origin: overrides.origin ?? TEST_PUBLIC_URL,
      crossOrigin: false,
    }),
  )
}

async function authData(
  rpId: string,
  flags: number,
  signCount: number,
  attested?: Uint8Array,
): Promise<Uint8Array> {
  const count = new Uint8Array(4)
  new DataView(count.buffer).setUint32(0, signCount)
  return concatBytes(
    await sha256(utf8Encode(rpId)),
    Uint8Array.of(flags),
    count,
    attested ?? new Uint8Array(0),
  )
}

export async function createCredential(
  authenticator: FakeAuthenticator,
  options: PasskeyCreationOptions,
  overrides: CeremonyOverrides = {},
): Promise<RegistrationResponseJSON> {
  const id = authenticator.credentialId
  const attested = concatBytes(
    new Uint8Array(16),
    Uint8Array.of(id.length >> 8, id.length & 0xff),
    id,
    encodeCbor(authenticator.coseKey),
  )
  const data = await authData(
    overrides.rpId ?? options.rp.id,
    overrides.flags ?? FLAG_UP | FLAG_UV | FLAG_AT,
    overrides.signCount ?? authenticator.signCount,
    attested,
  )
  const attestationObject = encodeCbor(
    new Map<string, FakeCbor>([
      ['fmt', 'none'],
      ['attStmt', new Map()],
      ['authData', data],
    ]),
  )
  const rawId = overrides.rawId ?? base64UrlEncode(id)
  return {
    id: rawId,
    rawId,
    type: 'public-key',
    response: {
      clientDataJSON: base64UrlEncode(clientDataJson(options.challenge, 'webauthn.create', overrides)),
      attestationObject: base64UrlEncode(attestationObject),
      transports: ['internal', 'hybrid', 'unknown-transport'],
    },
    clientExtensionResults: {},
  }
}

export async function getAssertion(
  authenticator: FakeAuthenticator,
  options: Pick<PasskeyRequestOptions, 'challenge' | 'rpId'>,
  userHandle: string | null,
  overrides: CeremonyOverrides = {},
): Promise<AuthenticationResponseJSON> {
  authenticator.signCount += 1
  const data = await authData(
    overrides.rpId ?? options.rpId,
    overrides.flags ?? FLAG_UP | FLAG_UV,
    overrides.signCount ?? authenticator.signCount,
  )
  const clientDataJSON = clientDataJson(options.challenge, 'webauthn.get', overrides)
  const signature = await authenticator.sign(concatBytes(data, await sha256(clientDataJSON)))
  if (overrides.corruptSignature === true) signature[signature.length - 3] = (signature.at(-3) ?? 0) ^ 1
  const handle = overrides.userHandle === undefined ? userHandle : overrides.userHandle
  const rawId = overrides.rawId ?? base64UrlEncode(authenticator.credentialId)
  return {
    id: rawId,
    rawId,
    type: 'public-key',
    response: {
      clientDataJSON: base64UrlEncode(clientDataJSON),
      authenticatorData: base64UrlEncode(data),
      signature: base64UrlEncode(signature),
      ...(handle === null ? {} : { userHandle: handle }),
    },
    authenticatorAttachment: 'platform',
    clientExtensionResults: {},
  }
}

export async function creationOptions(response: Response): Promise<PasskeyCreationOptions> {
  return passkeyCreationOptionsResponseSchema.parse(await response.json()).publicKey
}

export async function requestOptions(response: Response): Promise<PasskeyRequestOptions> {
  return passkeyRequestOptionsResponseSchema.parse(await response.json()).publicKey
}
