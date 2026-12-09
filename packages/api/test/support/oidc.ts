import { base64UrlEncode, utf8Encode } from '@ayumi-cx/core'
import { IssuerRefusedError, IssuerUnavailableError } from '../../src/kernel/ports/identity-issuer.js'
import type {
  CodeRedemption,
  IdentityIssuer,
  IssuerMetadata,
  PublishedKey,
} from '../../src/kernel/ports/identity-issuer.js'

export const TEST_ISSUER = 'https://id.example.com/tenant'
export const TEST_CLIENT_ID = 'ayumi-console'
export const TEST_CLIENT_SECRET = 'client-secret-for-tests-0123'

export type SigningAlgorithm = 'ES256' | 'RS256'

export interface SigningKey {
  readonly alg: SigningAlgorithm
  readonly kid: string
  readonly privateKey: CryptoKey
  readonly published: PublishedKey
}

export async function createSigningKey(
  alg: SigningAlgorithm = 'ES256',
  kid = 'key-1',
  modulusLength = 2048,
): Promise<SigningKey> {
  const pair =
    alg === 'ES256'
      ? await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
      : await crypto.subtle.generateKey(
          {
            name: 'RSASSA-PKCS1-v1_5',
            modulusLength,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: 'SHA-256',
          },
          true,
          ['sign', 'verify'],
        )
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const published: Record<string, unknown> =
    alg === 'ES256'
      ? { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, kid, use: 'sig', alg }
      : { kty: 'RSA', n: jwk.n, e: jwk.e, kid, use: 'sig', alg }
  return { alg, kid, privateKey: pair.privateKey, published }
}

function segment(value: unknown): string {
  return base64UrlEncode(utf8Encode(JSON.stringify(value)))
}

export async function signToken(
  key: SigningKey,
  claims: Record<string, unknown>,
  header: Record<string, unknown> = {},
): Promise<string> {
  const signed = `${segment({ alg: key.alg, kid: key.kid, typ: 'JWT', ...header })}.${segment(claims)}`
  const algorithm = key.alg === 'ES256' ? { name: 'ECDSA', hash: 'SHA-256' } : { name: 'RSASSA-PKCS1-v1_5' }
  const signature = await crypto.subtle.sign(algorithm, key.privateKey, utf8Encode(signed))
  return `${signed}.${base64UrlEncode(new Uint8Array(signature))}`
}

export function idTokenClaims(
  nowMs: number,
  nonce: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const now = Math.floor(nowMs / 1000)
  return {
    iss: TEST_ISSUER,
    aud: TEST_CLIENT_ID,
    sub: 'subject-0001',
    email: 'owner@example.com',
    email_verified: true,
    nonce,
    iat: now,
    exp: now + 300,
    ...overrides,
  }
}

export interface FakeIdentityIssuer extends IdentityIssuer {
  readonly redemptions: CodeRedemption[]
  readonly keyRequests: boolean[]
  keys(request: { readonly refresh: boolean }): Promise<readonly PublishedKey[]>
  setKeys(keys: readonly PublishedKey[]): void
  answer(token: (redemption: CodeRedemption) => Promise<string>): void
  fail(error: Error | null): void
}

export function createFakeIdentityIssuer(initialKeys: readonly PublishedKey[]): FakeIdentityIssuer {
  const redemptions: CodeRedemption[] = []
  const keyRequests: boolean[] = []
  let keys = initialKeys
  let failure: Error | null = null
  let token: (redemption: CodeRedemption) => Promise<string> = () => Promise.reject(new IssuerRefusedError())
  const metadata: IssuerMetadata = {
    issuer: TEST_ISSUER,
    authorizationEndpoint: `${TEST_ISSUER}/authorize?tenant=main`,
    tokenEndpoint: `${TEST_ISSUER}/token`,
    jwksUri: `${TEST_ISSUER}/keys`,
    tokenAuthMethod: 'client_secret_basic',
  }
  return {
    redemptions,
    keyRequests,
    metadata: () => (failure === null ? Promise.resolve(metadata) : Promise.reject(failure)),
    keys(request) {
      keyRequests.push(request.refresh)
      return failure === null ? Promise.resolve(keys) : Promise.reject(failure)
    },
    redeem(redemption) {
      redemptions.push(redemption)
      return failure === null ? token(redemption) : Promise.reject(failure)
    },
    setKeys(next) {
      keys = next
    },
    answer(next) {
      token = next
    },
    fail(error) {
      failure = error
    },
  }
}

export function unavailableIssuer(): Error {
  return new IssuerUnavailableError('the issuer did not answer in time')
}
