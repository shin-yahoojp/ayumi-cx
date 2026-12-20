import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createFcmGateway, fcmErrorCode, outcomeOf, retryAfterSeconds } from '../../src/drivers/fcm-http.js'
import { createGoogleAccessTokens, refusalDetail } from '../../src/drivers/google-access.js'
import type { PushConfig } from '../../src/kernel/config/config.js'
import { GoogleAccessError } from '../../src/kernel/ports/google-access.js'
import type { GoogleAccessTokens } from '../../src/kernel/ports/google-access.js'
import { createPushHandler, isTickEvent } from '../../src/entry/push.js'

interface Received {
  url: string
  headers: IncomingMessage['headers']
  body: string
}

type Responder = (request: Received, response: ServerResponse) => void

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))))
})

async function fakeServer(respond: Responder): Promise<{ origin: string; received: Received[] }> {
  const received: Received[] = []
  const server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = []
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
    incoming.on('end', () => {
      const request = {
        url: incoming.url ?? '',
        headers: incoming.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }
      received.push(request)
      respond(request, outgoing)
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, received }
}

function json(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, { 'content-type': 'application/json', ...headers })
  response.end(JSON.stringify(body))
}

function fixedTokens(): GoogleAccessTokens & { invalidated: number } {
  const tokens = {
    invalidated: 0,
    token: () => Promise.resolve('access-token-1'),
    invalidate: () => {
      tokens.invalidated += 1
    },
  }
  return tokens
}

const MESSAGE = {
  token: 'device-token',
  title: 'Title',
  body: 'Body',
  data: { ayumi: 'open-token' },
  collapseId: 'psh_01JA0000000000000000000000',
  ttlSeconds: 259_200,
}

function fcmError(code: string): unknown {
  return {
    error: {
      status: 'NOT_FOUND',
      details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: code }],
    },
  }
}

describe('FCM gateway', () => {
  it('posts the message with the access token and reads the outcome', async () => {
    const fcm = await fakeServer((_request, response) => {
      json(response, 200, { name: 'projects/example-push/messages/1' })
    })
    const gateway = createFcmGateway({
      origin: fcm.origin,
      projectId: 'example-push',
      tokens: fixedTokens(),
      now: () => 0,
    })
    expect(await gateway.send(MESSAGE, new AbortController().signal)).toEqual({ kind: 'sent' })
    const [request] = fcm.received
    expect(request?.url).toBe('/v1/projects/example-push/messages:send')
    expect(request?.headers.authorization).toBe('Bearer access-token-1')
    const body = JSON.parse(request?.body ?? '{}') as { message: Record<string, unknown> }
    expect(body.message).toEqual({
      token: 'device-token',
      notification: { title: 'Title', body: 'Body' },
      data: { ayumi: 'open-token' },
      android: { ttl: '259200s', collapse_key: MESSAGE.collapseId },
      apns: { headers: { 'apns-expiration': '259200', 'apns-collapse-id': MESSAGE.collapseId } },
    })
  })

  it('treats a redirect as unknown and refreshes the access token once on 401', async () => {
    const redirect = await fakeServer((_request, response) => {
      response.writeHead(302, { location: 'https://example.com/' })
      response.end()
    })
    const tokens = fixedTokens()
    const moved = createFcmGateway({
      origin: redirect.origin,
      projectId: 'example-push',
      tokens,
      now: () => 0,
    })
    expect(await moved.send(MESSAGE, new AbortController().signal)).toEqual({ kind: 'unknown' })
    const refused = await fakeServer((_request, response) => {
      json(response, 401, { error: { status: 'UNAUTHENTICATED' } })
    })
    const denied = createFcmGateway({
      origin: refused.origin,
      projectId: 'example-push',
      tokens,
      now: () => 0,
    })
    expect(await denied.send(MESSAGE, new AbortController().signal)).toEqual({
      kind: 'not_authorized',
      detail: 'fcm 401 UNAUTHENTICATED',
    })
    expect(refused.received).toHaveLength(2)
    expect(tokens.invalidated).toBe(1)
  })

  it('maps the FCM error codes', async () => {
    expect(
      outcomeOf(404, fcmErrorCode(new TextEncoder().encode(JSON.stringify(fcmError('UNREGISTERED')))), null),
    ).toEqual({
      kind: 'unregistered',
    })
    expect(outcomeOf(403, 'SENDER_ID_MISMATCH', null)).toEqual({ kind: 'sender_mismatch' })
    expect(outcomeOf(400, 'INVALID_ARGUMENT', null)).toEqual({ kind: 'invalid_argument' })
    expect(outcomeOf(401, 'THIRD_PARTY_AUTH_ERROR', null)).toEqual({ kind: 'third_party_auth' })
    expect(outcomeOf(429, 'QUOTA_EXCEEDED', '30')).toEqual({
      kind: 'retry',
      retryAfterSeconds: 30,
      quota: true,
    })
    expect(outcomeOf(503, null, '9999')).toEqual({ kind: 'retry', retryAfterSeconds: null, quota: false })
    expect(outcomeOf(418, null, null)).toEqual({ kind: 'unknown' })
    expect(outcomeOf(403, 'PERMISSION_DENIED', null)).toEqual({
      kind: 'not_authorized',
      detail: 'fcm 403 PERMISSION_DENIED',
    })
    expect(outcomeOf(403, 'not a code', null)).toEqual({ kind: 'not_authorized', detail: 'fcm 403 none' })
    expect(retryAfterSeconds('0')).toBeNull()
    expect(retryAfterSeconds('Wed, 21 Oct 2026 07:28:00 GMT')).toBeNull()
    expect(fcmErrorCode(new TextEncoder().encode('not json'))).toBeNull()
  })

  it('treats an answer above 64 KiB as unknown', async () => {
    const large = await fakeServer((_request, response) => {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end('x'.repeat(70_000))
    })
    const gateway = createFcmGateway({
      origin: large.origin,
      projectId: 'example-push',
      tokens: fixedTokens(),
      now: () => 0,
    })
    expect((await gateway.send(MESSAGE, new AbortController().signal)).kind).toBe('retry')
  })

  it('refuses a malformed project id', () => {
    expect(() =>
      createFcmGateway({
        origin: 'https://fcm.googleapis.com',
        projectId: '../x',
        tokens: fixedTokens(),
        now: () => 0,
      }),
    ).toThrow(TypeError)
  })
})

describe('Google access tokens', () => {
  const PUSH: PushConfig = {
    projectId: 'example-push',
    credentials: 'aws',
    wifAudience:
      '//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi-pool/providers/ayumi-aws',
    wifServiceAccount: null,
    azureTokenAudience: null,
    maxDevices: 200_000,
    dailyLimit: 50_000,
    tickMinutes: 1,
    concurrency: 20,
    fcmOrigin: 'https://fcm.googleapis.com',
    stsOrigin: 'https://sts.googleapis.com',
    iamOrigin: 'https://iamcredentials.googleapis.com',
  }

  it('exchanges the signed AWS request at the security token service without a key', async () => {
    const sts = await fakeServer((_request, response) => {
      json(response, 200, {
        access_token: 'federated-token',
        issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        token_type: 'Bearer',
        expires_in: 3600,
      })
    })
    const tokens = createGoogleAccessTokens({
      push: { ...PUSH, stsOrigin: sts.origin },
      local: true,
      environment: {
        AWS_REGION: 'us-east-1',
        AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
        AWS_SECRET_ACCESS_KEY: 'example-secret',
        AWS_SESSION_TOKEN: 'example-session',
      },
    })
    expect(await tokens.token()).toBe('federated-token')
    expect(sts.received[0]?.url).toBe('/v1/token')
    expect(sts.received[0]?.body).toContain(
      'subject_token_type=urn%3Aietf%3Aparams%3Aaws%3Atoken-type%3Aaws4_request',
    )
    expect(sts.received[0]?.body).not.toContain('example-secret')
  })

  it('refuses a key file and missing platform credentials', async () => {
    const keyed = createGoogleAccessTokens({
      push: PUSH,
      local: true,
      environment: { GOOGLE_APPLICATION_CREDENTIALS: '/keys/example.json' },
    })
    await expect(keyed.token()).rejects.toEqual(new GoogleAccessError('key_file'))
    const bare = createGoogleAccessTokens({
      push: { ...PUSH, stsOrigin: 'http://127.0.0.1:9' },
      local: true,
      environment: {},
    })
    await expect(bare.token()).rejects.toBeInstanceOf(GoogleAccessError)
  })

  it('keeps the status and the short code of a refused exchange, never the description', async () => {
    const sts = await fakeServer((_request, response) => {
      json(response, 403, {
        error: 'unauthorized_client',
        error_description: 'role arn:aws:sts::123456789012',
      })
    })
    const tokens = createGoogleAccessTokens({
      push: { ...PUSH, stsOrigin: sts.origin },
      local: true,
      environment: {
        AWS_REGION: 'us-east-1',
        AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
        AWS_SECRET_ACCESS_KEY: 'example-secret',
      },
    })
    const refused = await tokens.token().catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(GoogleAccessError)
    expect((refused as GoogleAccessError).detail).toBe('google 403 unauthorized_client')
    expect(refusalDetail(new TypeError('offline'))).toBe('google none TypeError')
    expect(refusalDetail({ response: { status: 400, data: { error: 'a b<c>' } } })).toBe('google 400 none')
  })

  const AWS_ENVIRONMENT = {
    AWS_REGION: 'us-east-1',
    AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
    AWS_SECRET_ACCESS_KEY: 'example-secret',
  }
  const SERVICE_ACCOUNT = 'ayumi-push@example-app-1.iam.gserviceaccount.com'

  async function federatedSts(): Promise<{ origin: string; received: Received[] }> {
    return fakeServer((_request, response) => {
      json(response, 200, {
        access_token: 'federated-token',
        issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        token_type: 'Bearer',
        expires_in: 3600,
      })
    })
  }

  it('impersonates the keyless service account after the exchange', async () => {
    const sts = await federatedSts()
    const iam = await fakeServer((_request, response) => {
      json(response, 200, { accessToken: 'impersonated-token', expireTime: '2099-01-01T00:00:00Z' })
    })
    const tokens = createGoogleAccessTokens({
      push: { ...PUSH, wifServiceAccount: SERVICE_ACCOUNT, stsOrigin: sts.origin, iamOrigin: iam.origin },
      local: true,
      environment: AWS_ENVIRONMENT,
    })
    expect(await tokens.token()).toBe('impersonated-token')
    expect(sts.received).toHaveLength(1)
    expect(iam.received).toHaveLength(1)
    expect(iam.received[0]?.url).toBe(`/v1/projects/-/serviceAccounts/${SERVICE_ACCOUNT}:generateAccessToken`)
    expect(iam.received[0]?.headers.authorization).toBe('Bearer federated-token')
    expect(iam.received[0]?.body).toContain('https://www.googleapis.com/auth/cloud-platform')
  })

  it('follows no redirect of the exchange or the impersonation', async () => {
    const elsewhere = await fakeServer((_request, response) => {
      json(response, 200, { accessToken: 'elsewhere-token', expireTime: '2099-01-01T00:00:00Z' })
    })
    const moved = (_request: Received, response: ServerResponse) => {
      response.writeHead(307, { location: `${elsewhere.origin}/v1/token` })
      response.end()
    }
    const iam = await fakeServer(moved)
    const sts = await federatedSts()
    const impersonating = createGoogleAccessTokens({
      push: { ...PUSH, wifServiceAccount: SERVICE_ACCOUNT, stsOrigin: sts.origin, iamOrigin: iam.origin },
      local: true,
      environment: AWS_ENVIRONMENT,
    })
    const refused = await impersonating.token().catch((error: unknown) => error)
    expect((refused as GoogleAccessError).detail).toMatch(/^google 307 /)
    const movedSts = await fakeServer(moved)
    const exchanging = createGoogleAccessTokens({
      push: { ...PUSH, stsOrigin: movedSts.origin },
      local: true,
      environment: AWS_ENVIRONMENT,
    })
    await expect(exchanging.token()).rejects.toBeInstanceOf(GoogleAccessError)
    expect(iam.received).toHaveLength(1)
    expect(movedSts.received).toHaveLength(1)
    expect(elsewhere.received).toHaveLength(0)
  })

  it('gives up on an exchange or an impersonation that does not answer', async () => {
    const silent = await fakeServer(() => undefined)
    const sts = await federatedSts()
    for (const push of [
      { ...PUSH, stsOrigin: silent.origin },
      { ...PUSH, wifServiceAccount: SERVICE_ACCOUNT, stsOrigin: sts.origin, iamOrigin: silent.origin },
    ]) {
      const tokens = createGoogleAccessTokens({
        push,
        local: true,
        environment: AWS_ENVIRONMENT,
        timeoutMs: 200,
      })
      await expect(tokens.token()).rejects.toBeInstanceOf(GoogleAccessError)
    }
    expect(silent.received).toHaveLength(2)
  })

  it('reads at most 64 KiB of an answer of the exchange', async () => {
    const sts = await fakeServer((_request, response) => {
      json(response, 200, { access_token: 'federated-token', padding: 'x'.repeat(70_000), expires_in: 3600 })
    })
    const tokens = createGoogleAccessTokens({
      push: { ...PUSH, stsOrigin: sts.origin },
      local: true,
      environment: AWS_ENVIRONMENT,
    })
    await expect(tokens.token()).rejects.toBeInstanceOf(GoogleAccessError)
  })

  it('keeps the status of a refused impersonation, never the message', async () => {
    const sts = await federatedSts()
    const iam = await fakeServer((_request, response) => {
      json(response, 403, {
        error: {
          code: 403,
          message: `Permission denied on ${SERVICE_ACCOUNT}`,
          status: 'PERMISSION_DENIED',
        },
      })
    })
    const tokens = createGoogleAccessTokens({
      push: { ...PUSH, wifServiceAccount: SERVICE_ACCOUNT, stsOrigin: sts.origin, iamOrigin: iam.origin },
      local: true,
      environment: AWS_ENVIRONMENT,
    })
    const refused = await tokens.token().catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(GoogleAccessError)
    expect((refused as GoogleAccessError).detail).toBe('google 403 PERMISSION_DENIED')
    expect(
      refusalDetail({ response: { status: 403, data: { error: { status: 'not a code' } } }, name: 'Error' }),
    ).toBe('google 403 Error')
  })
})

describe('push tick entry', () => {
  it('runs a tick only for the exact event', async () => {
    let ticks = 0
    const handler = createPushHandler(
      () => {
        ticks += 1
        return Promise.resolve({ tests: 0, sends: 1 })
      },
      () => undefined,
    )
    expect(await handler({ ayumi: 'push-tick' })).toEqual({ ok: true, tests: 0, sends: 1 })
    expect(await handler({ ayumi: 'push-tick', extra: true })).toEqual({ ok: false })
    expect(await handler({ source: 'aws.events' })).toEqual({ ok: false })
    expect(isTickEvent(null)).toBe(false)
    expect(ticks).toBe(1)
  })

  it('reports a failed tick without throwing', async () => {
    const reported: unknown[] = []
    const handler = createPushHandler(
      () => Promise.reject(new Error('store down')),
      (error) => reported.push(error),
    )
    expect(await handler({ ayumi: 'push-tick' })).toEqual({ ok: false })
    expect(reported).toHaveLength(1)
  })
})
