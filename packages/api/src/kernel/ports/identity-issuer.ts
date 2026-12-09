export type TokenAuthMethod = 'client_secret_basic' | 'client_secret_post'

export interface IssuerMetadata {
  readonly issuer: string
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly jwksUri: string
  readonly tokenAuthMethod: TokenAuthMethod
}

export interface CodeRedemption {
  readonly code: string
  readonly codeVerifier: string
  readonly redirectUri: string
}

export type PublishedKey = Readonly<Record<string, unknown>>

export interface KeyRequest {
  readonly refresh: boolean
}

// SEC-27: the single sign-on issuer, reached only at the addresses its discovery document names.
export interface IdentityIssuer {
  metadata(): Promise<IssuerMetadata>
  keys(request: KeyRequest): Promise<readonly PublishedKey[]>
  redeem(redemption: CodeRedemption): Promise<string>
}

// The issuer could not be reached or answered something unusable: the request answers 503.
export class IssuerUnavailableError extends Error {
  override readonly name = 'IssuerUnavailableError'

  constructor(reason: string, options?: { cause?: unknown }) {
    super(`the single sign-on issuer is unavailable: ${reason}`, options)
  }
}

// The token endpoint refused the code: the sign-in answers 401.
export class IssuerRefusedError extends Error {
  override readonly name = 'IssuerRefusedError'

  constructor() {
    super('the single sign-on issuer refused the authorization code')
  }
}
