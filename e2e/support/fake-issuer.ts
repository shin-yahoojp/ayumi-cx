import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { freePort } from './api-process.js'

const KEY_ID = 'e2e-key-1'
const MAX_BODY_BYTES = 16_384

export interface FakeIssuerOptions {
  readonly clientId: string
  readonly clientSecret: string
  readonly redirectUri: string
}

export interface FakeIssuer {
  readonly issuer: string
  readonly origin: string
  readonly tokenRequests: number
  signInAs(email: string): void
  cancelNextSignIn(): void
  stop(): Promise<void>
}

interface PendingCode {
  readonly email: string
  readonly nonce: string
  readonly codeChallenge: string
}

interface IssuerState {
  readonly issuer: string
  readonly options: FakeIssuerOptions
  readonly privateKey: KeyObject
  readonly publicJwk: Record<string, unknown>
  readonly codes: Map<string, PendingCode>
  email: string
  cancel: boolean
  tokenRequests: number
}

function base64url(data: Buffer | string): string {
  return Buffer.from(data).toString('base64url')
}

function answerJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) reject(new Error('the token request is too large'))
      else chunks.push(chunk)
    })
    request.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    request.on('error', reject)
  })
}

function signIdToken(state: IssuerState, pending: PendingCode): string {
  const now = Math.floor(Date.now() / 1000)
  const header = base64url(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: KEY_ID }))
  const payload = base64url(
    JSON.stringify({
      iss: state.issuer,
      sub: `subject-${pending.email}`,
      aud: state.options.clientId,
      iat: now,
      exp: now + 300,
      nonce: pending.nonce,
      email: pending.email,
      email_verified: true,
    }),
  )
  const signature = sign('sha256', Buffer.from(`${header}.${payload}`), {
    key: state.privateKey,
    dsaEncoding: 'ieee-p1363',
  })
  return `${header}.${payload}.${base64url(signature)}`
}

function discovery(state: IssuerState): Record<string, unknown> {
  return {
    issuer: state.issuer,
    authorization_endpoint: `${state.issuer}/authorize`,
    token_endpoint: `${state.issuer}/token`,
    jwks_uri: `${state.issuer}/jwks`,
    response_types_supported: ['code'],
    code_challenge_methods_supported: ['S256'],
    id_token_signing_alg_values_supported: ['ES256'],
    token_endpoint_auth_methods_supported: ['client_secret_basic'],
  }
}

function authorize(state: IssuerState, url: URL, response: ServerResponse): void {
  const query = url.searchParams
  const valid =
    query.get('client_id') === state.options.clientId &&
    query.get('redirect_uri') === state.options.redirectUri &&
    query.get('response_type') === 'code' &&
    query.get('code_challenge_method') === 'S256' &&
    (query.get('scope') ?? '').split(' ').includes('openid')
  const stateValue = query.get('state') ?? ''
  const nonce = query.get('nonce') ?? ''
  const codeChallenge = query.get('code_challenge') ?? ''
  if (!valid || stateValue === '' || nonce === '' || codeChallenge === '') {
    answerJson(response, 400, { error: 'invalid_request' })
    return
  }
  const target = new URL(state.options.redirectUri)
  target.searchParams.set('state', stateValue)
  if (state.cancel) {
    state.cancel = false
    target.searchParams.set('error', 'access_denied')
  } else {
    const code = randomBytes(24).toString('base64url')
    state.codes.set(code, { email: state.email, nonce, codeChallenge })
    target.searchParams.set('code', code)
  }
  response.writeHead(302, { location: target.toString(), 'cache-control': 'no-store' })
  response.end()
}

function clientAuthenticated(state: IssuerState, header: string | undefined): boolean {
  const expected = `Basic ${Buffer.from(
    `${encodeURIComponent(state.options.clientId)}:${encodeURIComponent(state.options.clientSecret)}`,
  ).toString('base64')}`
  return header === expected
}

async function token(state: IssuerState, request: IncomingMessage, response: ServerResponse): Promise<void> {
  state.tokenRequests += 1
  const form = new URLSearchParams(await readBody(request))
  const code = form.get('code') ?? ''
  const pending = state.codes.get(code)
  state.codes.delete(code)
  const verifier = form.get('code_verifier') ?? ''
  const valid =
    pending !== undefined &&
    clientAuthenticated(state, request.headers.authorization) &&
    form.get('grant_type') === 'authorization_code' &&
    form.get('redirect_uri') === state.options.redirectUri &&
    base64url(createHash('sha256').update(verifier).digest()) === pending.codeChallenge
  if (!valid) {
    answerJson(response, 400, { error: 'invalid_grant' })
    return
  }
  answerJson(response, 200, {
    access_token: randomBytes(16).toString('base64url'),
    token_type: 'Bearer',
    expires_in: 300,
    id_token: signIdToken(state, pending),
  })
}

function handle(state: IssuerState, request: IncomingMessage, response: ServerResponse): void {
  const url = new URL(request.url ?? '/', state.issuer)
  if (request.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
    answerJson(response, 200, discovery(state))
    return
  }
  if (request.method === 'GET' && url.pathname === '/jwks') {
    answerJson(response, 200, { keys: [state.publicJwk] })
    return
  }
  if (request.method === 'GET' && url.pathname === '/authorize') {
    authorize(state, url, response)
    return
  }
  if (request.method === 'POST' && url.pathname === '/token') {
    token(state, request, response).catch(() => {
      answerJson(response, 400, { error: 'invalid_request' })
    })
    return
  }
  answerJson(response, 404, { error: 'not_found' })
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections()
    server.close(() => {
      resolve()
    })
  })
}

// The issuer is named "localhost" while the API is "127.0.0.1", so the return from the issuer is a cross-site navigation.
export async function startFakeIssuer(options: FakeIssuerOptions): Promise<FakeIssuer> {
  const port = await freePort()
  const issuer = `http://localhost:${String(port)}`
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const state: IssuerState = {
    issuer,
    options,
    privateKey,
    publicJwk: { ...publicKey.export({ format: 'jwk' }), kid: KEY_ID, alg: 'ES256', use: 'sig' },
    codes: new Map(),
    email: '',
    cancel: false,
    tokenRequests: 0,
  }
  const server = createServer((request, response) => {
    handle(state, request, response)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      resolve()
    })
  })
  const address = server.address() as AddressInfo
  return {
    issuer,
    origin: `http://localhost:${String(address.port)}`,
    get tokenRequests() {
      return state.tokenRequests
    },
    signInAs(email) {
      state.email = email
    },
    cancelNextSignIn() {
      state.cancel = true
    },
    stop: () => close(server),
  }
}
