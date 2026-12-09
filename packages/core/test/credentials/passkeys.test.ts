import { describe, expect, it } from 'vitest'
import { concatBytes, hexDecode, utf8Encode } from '../../src/conventions/index.js'
import {
  CBOR_MAX_DEPTH,
  CBOR_MAX_ITEMS,
  CborError,
  decodeCbor,
  decodeCborItem,
  ecdsaDerToRaw,
  importPasskeyKey,
  parseAuthenticatorData,
  parseCoseKey,
  signCountAdvances,
  verifyPasskeyAssertion,
  verifyPasskeyRegistration,
} from '../../src/credentials/index.js'
import type { CborValue, PasskeyPublicKey } from '../../src/credentials/index.js'
import {
  FLAGS,
  ORIGIN,
  RP_ID,
  attestationObject,
  authenticatorData,
  clientData,
  createFakePasskey,
  encodeCbor,
  newChallenge,
  rawToDer,
  signAssertion,
} from '../support/passkey-authenticator.js'
import type {
  ClientDataOptions,
  FakeAlgorithm,
  FakeCbor,
  FakePasskey,
} from '../support/passkey-authenticator.js'

const RELYING_PARTY = { id: RP_ID, origin: ORIGIN }

function hex(text: string): Uint8Array {
  const bytes = hexDecode(text.replaceAll(' ', ''))
  if (bytes === null) throw new TypeError('bad hex')
  return bytes
}

function refusal(bytes: Uint8Array): string {
  try {
    decodeCbor(bytes)
  } catch (error) {
    if (error instanceof CborError) return error.reason
    throw error
  }
  return 'accepted'
}

describe('decodeCbor', () => {
  it('reads the item kinds that attestation objects use', () => {
    expect(decodeCbor(hex('00'))).toBe(0)
    expect(decodeCbor(hex('17'))).toBe(23)
    expect(decodeCbor(hex('1818'))).toBe(24)
    expect(decodeCbor(hex('190100'))).toBe(256)
    expect(decodeCbor(hex('1a00010000'))).toBe(65_536)
    expect(decodeCbor(hex('1b001fffffffffffff'))).toBe(Number.MAX_SAFE_INTEGER)
    expect(decodeCbor(hex('20'))).toBe(-1)
    expect(decodeCbor(hex('3901ff'))).toBe(-512)
    expect(decodeCbor(hex('43010203'))).toEqual(Uint8Array.of(1, 2, 3))
    expect(decodeCbor(hex('6461626364'))).toBe('abcd')
    expect(decodeCbor(hex('f4'))).toBe(false)
    expect(decodeCbor(hex('f5'))).toBe(true)
    expect(decodeCbor(hex('f6'))).toBe(null)
    expect(decodeCbor(hex('820102'))).toEqual([1, 2])
    const map = decodeCbor(hex('a2016161 6162 02'))
    expect(map).toEqual(
      new Map<number | string, CborValue>([
        [1, 'a'],
        ['b', 2],
      ]),
    )
  })

  it('keeps the position after an item for data that follows it', () => {
    expect(decodeCborItem(hex('0102'), 0)).toEqual({ value: 1, end: 1 })
    expect(decodeCborItem(hex('0102'), 1)).toEqual({ value: 2, end: 2 })
  })

  it.each([
    ['', 'truncated'],
    ['18', 'truncated'],
    ['43 0102', 'truncated'],
    ['82 01', 'truncated'],
    ['5f 41 00 ff', 'indefinite_length'],
    ['9f ff', 'indefinite_length'],
    ['bf ff', 'indefinite_length'],
    ['1f', 'indefinite_length'],
    ['ff', 'indefinite_length'],
    ['c0 00', 'tag'],
    ['d8 18 41 00', 'tag'],
    ['f9 3c00', 'float'],
    ['fa 3f800000', 'float'],
    ['fb 3ff0000000000000', 'float'],
    ['f7', 'simple_value'],
    ['f0', 'simple_value'],
    ['f8 20', 'simple_value'],
    ['1c', 'reserved'],
    ['1b 0020000000000000', 'integer_range'],
    ['3b 0020000000000000', 'integer_range'],
    ['62 c328', 'invalid_text'],
    ['a1 41 00 00', 'map_key'],
    ['a1 f6 00', 'map_key'],
    ['a1 80 00', 'map_key'],
    ['a2 01 00 01 00', 'duplicate_key'],
    ['a2 6161 00 6161 00', 'duplicate_key'],
    ['00 00', 'trailing_bytes'],
  ])('refuses %s with %s', (input, reason) => {
    expect(refusal(hex(input))).toBe(reason)
  })

  it('limits nesting depth', () => {
    const nested = (depth: number): Uint8Array => concatBytes(new Uint8Array(depth - 1).fill(0x81), hex('00'))
    expect(refusal(nested(CBOR_MAX_DEPTH))).toBe('accepted')
    expect(refusal(nested(CBOR_MAX_DEPTH + 1))).toBe('too_deep')
  })

  it('limits the number of items', () => {
    const array = (length: number): Uint8Array =>
      concatBytes(hex('99'), Uint8Array.of(length >> 8, length & 0xff), new Uint8Array(length))
    expect(refusal(array(CBOR_MAX_ITEMS - 1))).toBe('accepted')
    expect(refusal(array(CBOR_MAX_ITEMS))).toBe('too_many_items')
    expect(refusal(hex('9a 7fffffff'))).toBe('too_many_items')
    expect(refusal(hex('ba 7fffffff'))).toBe('too_many_items')
  })

  it('creates maps without a prototype for text keys', () => {
    const map = decodeCbor(encodeCbor(new Map<string, FakeCbor>([['__proto__', 1]])))
    expect(map).toBeInstanceOf(Map)
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
  })
})

describe('parseCoseKey and importPasskeyKey', () => {
  it.each<FakeAlgorithm>([-7, -8, -257])('accepts the key of algorithm %i and imports it', async (alg) => {
    const passkey = await createFakePasskey(alg)
    const key = parseCoseKey(passkey.coseKey)
    expect(key?.alg).toBe(alg)
    expect(key && (await importPasskeyKey(key))).not.toBeNull()
  })

  it('refuses keys whose type, curve and algorithm disagree or that carry other labels', async () => {
    const ec = (await createFakePasskey(-7)).coseKey
    const ed = (await createFakePasskey(-8)).coseKey
    const rsa = (await createFakePasskey(-257)).coseKey
    const variant = (base: Map<number, FakeCbor>, label: number, value: FakeCbor | undefined): CborValue => {
      const copy = new Map(base)
      if (value === undefined) copy.delete(label)
      else copy.set(label, value)
      return decodeCbor(encodeCbor(copy))
    }
    expect(parseCoseKey(variant(ec, 3, -257))).toBeNull()
    expect(parseCoseKey(variant(ec, -1, 2))).toBeNull()
    expect(parseCoseKey(variant(ec, -2, new Uint8Array(31)))).toBeNull()
    expect(parseCoseKey(variant(ec, -3, undefined))).toBeNull()
    expect(parseCoseKey(variant(ec, 2, new Uint8Array(4)))).toBeNull()
    expect(parseCoseKey(variant(ed, 3, -7))).toBeNull()
    expect(parseCoseKey(variant(ed, -1, 1))).toBeNull()
    expect(parseCoseKey(variant(ed, -2, new Uint8Array(33)))).toBeNull()
    expect(parseCoseKey(variant(rsa, 3, -8))).toBeNull()
    expect(parseCoseKey(variant(rsa, -2, new Uint8Array(9).fill(1)))).toBeNull()
    expect(parseCoseKey(variant(rsa, -2, Uint8Array.of(0, 1)))).toBeNull()
    expect(parseCoseKey(variant(rsa, -1, new Uint8Array(256)))).toBeNull()
    expect(parseCoseKey(variant(ec, 1, 4))).toBeNull()
    expect(parseCoseKey(decodeCbor(encodeCbor([1, 2])))).toBeNull()
  })

  it('needs an RSA modulus of 2048 to 4096 bits', async () => {
    const small = new Uint8Array(255).fill(0xff)
    const large = concatBytes(Uint8Array.of(1), new Uint8Array(512))
    const rsa = (n: Uint8Array): CborValue =>
      decodeCbor(
        encodeCbor(
          new Map<number, FakeCbor>([
            [1, 3],
            [3, -257],
            [-1, n],
            [-2, Uint8Array.of(1, 0, 1)],
          ]),
        ),
      )
    expect(parseCoseKey(rsa(small))).toBeNull()
    expect(parseCoseKey(rsa(large))).toBeNull()
    expect(parseCoseKey(rsa(new Uint8Array(512).fill(0xff)))?.alg).toBe(-257)
  })

  it('refuses a point that is not on the curve', async () => {
    const key: PasskeyPublicKey = {
      alg: -7,
      jwk: { kty: 'EC', crv: 'P-256', x: 'A'.repeat(42) + 'A', y: 'A'.repeat(42) + 'E' },
    }
    expect(await importPasskeyKey(key)).toBeNull()
  })

  it('refuses a stored key whose algorithm does not fit its type', async () => {
    const passkey = await createFakePasskey(-8)
    const key = parseCoseKey(passkey.coseKey)
    if (key === null) throw new TypeError('no key')
    expect(await importPasskeyKey({ alg: -7, jwk: key.jwk })).toBeNull()
  })
})

describe('ecdsaDerToRaw', () => {
  it('turns a strict DER signature into the fixed-length form', () => {
    const raw = concatBytes(new Uint8Array(32).fill(0x80), Uint8Array.of(0, ...new Uint8Array(31).fill(1)))
    expect(ecdsaDerToRaw(rawToDer(raw))).toEqual(raw)
  })

  it.each([
    ['31 06 020101 020101', 'wrong sequence tag'],
    ['30 07 020101 020101', 'wrong length'],
    ['30 06 020101 020101 00', 'trailing byte'],
    ['30 06 020181 020101', 'negative integer'],
    ['30 07 02020001 020101', 'needless leading zero'],
    ['30 06 020100 020101', 'zero'],
    ['30 03 020101', 'missing s'],
    ['30 06 030101 020101', 'wrong integer tag'],
  ])('refuses %s (%s)', (input) => {
    expect(ecdsaDerToRaw(hex(input))).toBeNull()
  })

  it('refuses an integer longer than 33 bytes', () => {
    const long = concatBytes(Uint8Array.of(0x02, 34), Uint8Array.of(0, 0x80), new Uint8Array(32))
    const body = concatBytes(long, hex('020101'))
    expect(ecdsaDerToRaw(concatBytes(Uint8Array.of(0x30, body.length), body))).toBeNull()
  })
})

describe('parseAuthenticatorData', () => {
  it('reads the flags, the counter, the attested credential and the extensions', async () => {
    const passkey = await createFakePasskey()
    const data = await authenticatorData({
      flags: FLAGS.up | FLAGS.uv | FLAGS.be | FLAGS.at | FLAGS.ed,
      signCount: 7,
      attested: { credentialId: passkey.credentialId, coseKey: passkey.coseKey },
      extensions: encodeCbor(new Map([['credProtect', 1]])),
    })
    const parsed = parseAuthenticatorData(data)
    expect(parsed?.signCount).toBe(7)
    expect(parsed?.flags).toEqual({
      userPresent: true,
      userVerified: true,
      backupEligible: true,
      backedUp: false,
    })
    expect(parsed?.attested?.credentialId).toEqual(passkey.credentialId)
  })

  it('refuses short data, trailing bytes, broken extensions and bad credential id lengths', async () => {
    const passkey = await createFakePasskey()
    expect(parseAuthenticatorData(new Uint8Array(36))).toBeNull()
    expect(parseAuthenticatorData(await authenticatorData({ trailing: Uint8Array.of(0) }))).toBeNull()
    expect(
      parseAuthenticatorData(await authenticatorData({ flags: FLAGS.up | FLAGS.ed, extensions: hex('01') })),
    ).toBeNull()
    expect(
      parseAuthenticatorData(await authenticatorData({ flags: FLAGS.up | FLAGS.ed, extensions: hex('a1') })),
    ).toBeNull()
    expect(parseAuthenticatorData(await authenticatorData({ flags: FLAGS.up | FLAGS.ed }))).toBeNull()
    expect(parseAuthenticatorData(await authenticatorData({ flags: FLAGS.up | FLAGS.at }))).toBeNull()
    const shortId = { credentialId: new Uint8Array(15), coseKey: passkey.coseKey }
    expect(
      parseAuthenticatorData(await authenticatorData({ flags: FLAGS.up | FLAGS.at, attested: shortId })),
    ).toBeNull()
    const attested = await authenticatorData({
      flags: FLAGS.up | FLAGS.at,
      attested: { credentialId: passkey.credentialId, coseKey: passkey.coseKey },
    })
    expect(parseAuthenticatorData(attested.slice(0, attested.length - 1))).toBeNull()
    expect(parseAuthenticatorData(attested.slice(0, 60))).toBeNull()
  })
})

interface RegistrationParts {
  readonly flags?: number
  readonly rpId?: string
  readonly client?: ClientDataOptions
  readonly rawId?: Uint8Array
  readonly coseKey?: FakeCbor
  readonly attestation?: Uint8Array
  readonly clientDataJSON?: Uint8Array
}

async function register(passkey: FakePasskey, parts: RegistrationParts = {}) {
  const challenge = await newChallenge()
  const authData = await authenticatorData({
    flags: parts.flags ?? FLAGS.up | FLAGS.at,
    ...(parts.rpId === undefined ? {} : { rpId: parts.rpId }),
    attested: { credentialId: passkey.credentialId, coseKey: parts.coseKey ?? passkey.coseKey },
  })
  return verifyPasskeyRegistration({
    relyingParty: RELYING_PARTY,
    challengeHash: challenge.hash,
    rawId: parts.rawId ?? passkey.credentialId,
    clientDataJSON: parts.clientDataJSON ?? clientData(challenge.bytes, 'webauthn.create', parts.client),
    attestationObject: parts.attestation ?? attestationObject(authData),
  })
}

describe('verifyPasskeyRegistration', () => {
  it.each<FakeAlgorithm>([-7, -8, -257])('accepts a registration with algorithm %i', async (alg) => {
    const passkey = await createFakePasskey(alg)
    const result = await register(passkey, { flags: FLAGS.up | FLAGS.at | FLAGS.be | FLAGS.bs })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.credentialId).toEqual(passkey.credentialId)
    expect(result.publicKey.alg).toBe(alg)
    expect(result.flags.backupEligible).toBe(true)
    expect(result.flags.backedUp).toBe(true)
  })

  it('does not verify the attestation statement or its format', async () => {
    const passkey = await createFakePasskey()
    const authData = await authenticatorData({
      flags: FLAGS.up | FLAGS.at,
      attested: { credentialId: passkey.credentialId, coseKey: passkey.coseKey },
    })
    expect((await register(passkey, { attestation: attestationObject(authData, 'packed') })).ok).toBe(true)
  })

  it.each<[string, RegistrationParts, string]>([
    ['the wrong type', { client: { type: 'webauthn.get' } }, 'type'],
    ['another origin', { client: { origin: 'https://other.example.org' } }, 'origin'],
    ['an origin with a path', { client: { origin: `${ORIGIN}/` } }, 'origin'],
    ['a cross-origin frame', { client: { extra: { crossOrigin: true } } }, 'cross_origin'],
    [
      'a cross-origin value that is not false',
      { client: { extra: { crossOrigin: 'false' } } },
      'cross_origin',
    ],
    ['a top origin', { client: { extra: { topOrigin: ORIGIN } } }, 'cross_origin'],
    ['another challenge', { client: { challenge: new Uint8Array(32) } }, 'challenge'],
    ['another relying party', { rpId: 'other.example.org' }, 'rp_id'],
    ['no user presence', { flags: FLAGS.at }, 'user_presence'],
    ['a backup without eligibility', { flags: FLAGS.up | FLAGS.at | FLAGS.bs }, 'backup_state'],
    ['another raw id', { rawId: new Uint8Array(32) }, 'credential_id'],
    ['a key without its algorithm', { coseKey: new Map<number, FakeCbor>([[1, 2]]) }, 'public_key'],
    ['client data that is not JSON', { clientDataJSON: utf8Encode('{') }, 'client_data'],
    ['client data that is an array', { clientDataJSON: utf8Encode('[]') }, 'client_data'],
    ['client data that is not UTF-8', { clientDataJSON: Uint8Array.of(0xc3, 0x28) }, 'client_data'],
    ['client data over 4 KiB', { clientDataJSON: new Uint8Array(4097) }, 'size'],
    ['an attestation object over 16 KiB', { attestation: new Uint8Array(16_385) }, 'size'],
    ['an attestation object that is not CBOR', { attestation: hex('ff') }, 'attestation_object'],
  ])('refuses %s', async (_name, parts, reason) => {
    const passkey = await createFakePasskey()
    expect(await register(passkey, parts)).toEqual({ ok: false, reason })
  })

  it('refuses a missing attested credential and attestation objects of another shape', async () => {
    const passkey = await createFakePasskey()
    const plain = await authenticatorData()
    expect(await register(passkey, { attestation: attestationObject(plain) })).toEqual({
      ok: false,
      reason: 'attested_credential',
    })
    const extra = encodeCbor(
      new Map<string, FakeCbor>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', plain],
        ['extra', 1],
      ]),
    )
    expect(await register(passkey, { attestation: extra })).toEqual({
      ok: false,
      reason: 'attestation_object',
    })
    const wrongTypes = encodeCbor(
      new Map<string, FakeCbor>([
        ['fmt', 1],
        ['attStmt', new Map()],
        ['authData', plain],
      ]),
    )
    expect(await register(passkey, { attestation: wrongTypes })).toEqual({
      ok: false,
      reason: 'attestation_object',
    })
    expect(await register(passkey, { attestation: attestationObject(new Uint8Array(10)) })).toEqual({
      ok: false,
      reason: 'authenticator_data',
    })
  })
})

interface AssertionParts {
  readonly flags?: number
  readonly signCount?: number
  readonly storedCount?: number
  readonly storedEligible?: boolean
  readonly client?: ClientDataOptions
  readonly rpId?: string
  readonly signature?: (signature: Uint8Array) => Uint8Array
  readonly attested?: boolean
}

async function assertWith(passkey: FakePasskey, parts: AssertionParts = {}) {
  const key = parseCoseKey(passkey.coseKey)
  if (key === null) throw new TypeError('no key')
  const challenge = await newChallenge()
  const authData = await authenticatorData({
    flags: parts.flags ?? FLAGS.up,
    signCount: parts.signCount ?? 0,
    ...(parts.rpId === undefined ? {} : { rpId: parts.rpId }),
    ...(parts.attested === true
      ? { attested: { credentialId: passkey.credentialId, coseKey: passkey.coseKey } }
      : {}),
  })
  const clientDataJSON = clientData(challenge.bytes, 'webauthn.get', parts.client)
  const signature = await signAssertion(passkey, authData, clientDataJSON)
  return verifyPasskeyAssertion({
    relyingParty: RELYING_PARTY,
    challengeHash: challenge.hash,
    clientDataJSON,
    authenticatorData: authData,
    signature: parts.signature ? parts.signature(signature) : signature,
    publicKey: key,
    signCount: parts.storedCount ?? 0,
    backupEligible: parts.storedEligible ?? false,
  })
}

describe('verifyPasskeyAssertion', () => {
  it.each<FakeAlgorithm>([-7, -8, -257])('accepts a signature of algorithm %i', async (alg) => {
    const passkey = await createFakePasskey(alg)
    const result = await assertWith(passkey, { signCount: 5, storedCount: 4, flags: FLAGS.up | FLAGS.uv })
    expect(result).toEqual({
      ok: true,
      signCount: 5,
      flags: { userPresent: true, userVerified: true, backupEligible: false, backedUp: false },
    })
  })

  it('accepts a 4096-bit RSA key', async () => {
    const passkey = await createFakePasskey(-257, 4096)
    expect((await assertWith(passkey)).ok).toBe(true)
  })

  it.each<[string, AssertionParts, string]>([
    ['the wrong type', { client: { type: 'webauthn.create' } }, 'type'],
    ['another origin', { client: { origin: 'https://console.example.com:8443' } }, 'origin'],
    ['another challenge', { client: { challenge: new Uint8Array(32) } }, 'challenge'],
    ['a cross-origin frame', { client: { extra: { crossOrigin: true } } }, 'cross_origin'],
    ['another relying party', { rpId: 'example.com' }, 'rp_id'],
    ['no user presence', { flags: FLAGS.uv }, 'user_presence'],
    ['an attested credential', { attested: true, flags: FLAGS.up | FLAGS.at }, 'attested_credential'],
    ['a changed backup eligibility', { flags: FLAGS.up | FLAGS.be }, 'backup_state'],
    ['a lost backup eligibility', { storedEligible: true }, 'backup_state'],
    ['a counter that goes back', { signCount: 3, storedCount: 4 }, 'sign_count'],
    ['a counter that stands still', { signCount: 4, storedCount: 4 }, 'sign_count'],
    ['a counter of 0 after a counter', { signCount: 0, storedCount: 4 }, 'sign_count'],
    [
      'a bad signature',
      { signature: (signature) => signature.map((byte, index) => (index === 40 ? byte ^ 1 : byte)) },
      'signature',
    ],
    ['a signature that is not DER', { signature: () => new Uint8Array(64) }, 'signature'],
    ['a signature over 1 KiB', { signature: () => new Uint8Array(1025) }, 'size'],
  ])('refuses %s', async (_name, parts, reason) => {
    const passkey = await createFakePasskey()
    expect(await assertWith(passkey, parts)).toEqual({ ok: false, reason })
  })

  it('refuses an Ed25519 signature of the wrong length and an RSA signature of the wrong length', async () => {
    const ed = await createFakePasskey(-8)
    expect(await assertWith(ed, { signature: (signature) => signature.slice(1) })).toEqual({
      ok: false,
      reason: 'signature',
    })
    const rsa = await createFakePasskey(-257)
    expect(
      await assertWith(rsa, { signature: (signature) => concatBytes(Uint8Array.of(0), signature) }),
    ).toEqual({
      ok: false,
      reason: 'signature',
    })
  })

  it('refuses the signature of another key', async () => {
    const passkey = await createFakePasskey()
    const other = await createFakePasskey()
    const key = parseCoseKey(other.coseKey)
    if (key === null) throw new TypeError('no key')
    const challenge = await newChallenge()
    const authData = await authenticatorData()
    const clientDataJSON = clientData(challenge.bytes, 'webauthn.get')
    const result = await verifyPasskeyAssertion({
      relyingParty: RELYING_PARTY,
      challengeHash: challenge.hash,
      clientDataJSON,
      authenticatorData: authData,
      signature: await signAssertion(passkey, authData, clientDataJSON),
      publicKey: key,
      signCount: 0,
      backupEligible: false,
    })
    expect(result).toEqual({ ok: false, reason: 'signature' })
  })

  it('refuses authenticator data over 1 KiB', async () => {
    const passkey = await createFakePasskey()
    const key = parseCoseKey(passkey.coseKey)
    if (key === null) throw new TypeError('no key')
    const result = await verifyPasskeyAssertion({
      relyingParty: RELYING_PARTY,
      challengeHash: (await newChallenge()).hash,
      clientDataJSON: utf8Encode('{}'),
      authenticatorData: new Uint8Array(1025),
      signature: new Uint8Array(64),
      publicKey: key,
      signCount: 0,
      backupEligible: false,
    })
    expect(result).toEqual({ ok: false, reason: 'size' })
  })
})

describe('signCountAdvances', () => {
  it('allows authenticators without a counter and otherwise needs a greater value', () => {
    expect(signCountAdvances(0, 0)).toBe(true)
    expect(signCountAdvances(0, 1)).toBe(true)
    expect(signCountAdvances(1, 2)).toBe(true)
    expect(signCountAdvances(1, 1)).toBe(false)
    expect(signCountAdvances(2, 1)).toBe(false)
    expect(signCountAdvances(2, 0)).toBe(false)
  })
})
