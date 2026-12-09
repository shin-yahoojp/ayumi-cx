import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange'
const AWS_SUBJECT = 'urn:ietf:params:aws:token-type:aws4_request'
const MAX_BODY_BYTES = 64 * 1024

export interface FakeStsOptions {
  readonly audience: string
  readonly forbidden: readonly string[]
}

export interface FakeSts {
  readonly origin: string
  readonly accessToken: string
  readonly problems: readonly string[]
  exchanges(): number
  stop(): Promise<void>
}

export function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('the request body is too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    request.on('error', reject)
  })
}

export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.end(JSON.stringify(body))
}

export function listenOnLoopback(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ origin: string; stop: () => Promise<void> }> {
  const server = createServer(handler)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      resolve({
        origin: `http://127.0.0.1:${String(port)}`,
        stop: () =>
          new Promise<void>((done) => {
            server.close(() => {
              done()
            })
            server.closeAllConnections()
          }),
      })
    })
  })
}

function exchangeProblems(body: string, options: FakeStsOptions): string[] {
  const form = new URLSearchParams(body)
  const problems: string[] = []
  if (form.get('grant_type') !== TOKEN_EXCHANGE) problems.push('grant_type')
  if (form.get('subject_token_type') !== AWS_SUBJECT) problems.push('subject_token_type')
  if (form.get('audience') !== options.audience) problems.push('audience')
  const subject = form.get('subject_token') ?? ''
  if (!subject.includes('GetCallerIdentity')) problems.push('subject_token')
  for (const value of options.forbidden) if (body.includes(encodeURIComponent(value))) problems.push('secret')
  return problems
}

export async function startFakeSts(options: FakeStsOptions): Promise<FakeSts> {
  const accessToken = `ya29.fake-${randomBytes(12).toString('hex')}`
  const problems: string[] = []
  let exchanges = 0
  const server = await listenOnLoopback((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/token') {
      sendJson(response, 404, { error: 'not_found' })
      return
    }
    readBody(request).then(
      (body) => {
        exchanges += 1
        const found = exchangeProblems(body, options)
        problems.push(...found)
        if (found.length > 0) {
          sendJson(response, 400, { error: 'invalid_request' })
          return
        }
        sendJson(response, 200, {
          access_token: accessToken,
          issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
          token_type: 'Bearer',
          expires_in: 3600,
        })
      },
      () => {
        sendJson(response, 400, { error: 'invalid_request' })
      },
    )
  })
  return { origin: server.origin, accessToken, problems, exchanges: () => exchanges, stop: server.stop }
}
