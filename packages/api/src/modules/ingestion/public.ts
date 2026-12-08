import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { decideRequestSchema, envelopeSchema, platformSchema } from '@ayumi-cx/core'
import type { DecideRequest, DecideResponse, Envelope, IngestResult, Platform } from '@ayumi-cx/core'
import { z } from 'zod'
import { API_VERSION } from '../../kernel/config/config.js'
import { getClientAddress } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError } from '../../kernel/http/errors.js'
import { JSON_CONTENT_TYPE, json, parseBody } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { TransientStoreError } from '../../kernel/ports/document-store.js'
import { publicAccess } from '../../kernel/security/access.js'
import { authorizeClient, clientKeyPlatform } from '../../kernel/security/guards.js'
import type { ClientPrincipal } from '../../kernel/security/principal.js'
import type { LiveSet } from '../../storage/live-set.js'
import type { ModuleDeps } from '../deps.js'
import type { Decision } from './decide.js'
import type { IngestOutcome, Ingestion } from './ingest.js'
import type { IngestionLimits } from './limits.js'
import type { Preparer } from './prepare.js'

export const GZIP_THRESHOLD_BYTES = 1024
const MAX_ACCEPT_ENCODING_UNITS = 256
const ZERO_QUALITY_PATTERN = /^q=0(?:\.0{0,3})?$/

const gzipAsync = promisify(gzip)
const namedPlatformSchema = z.object({ platform: platformSchema })

export interface PublicParts {
  readonly ingestion: Ingestion
  readonly decision: Decision
  readonly limits: IngestionLimits
  readonly preparer: Preparer
}

function codingAccepted(parameters: readonly string[]): boolean {
  return !parameters.some((parameter) => ZERO_QUALITY_PATTERN.test(parameter.trim().toLowerCase()))
}

export function acceptsGzip(header: string | undefined): boolean {
  if (header === undefined || header.length > MAX_ACCEPT_ENCODING_UNITS) return false
  let wildcard = false
  for (const entry of header.split(',')) {
    const [coding = '', ...parameters] = entry.split(';')
    const name = coding.trim().toLowerCase()
    if (name === 'gzip' || name === 'x-gzip') return codingAccepted(parameters)
    if (name === '*') wildcard = codingAccepted(parameters)
  }
  return wildcard
}

export function createPublicRoutes(deps: ModuleDeps, parts: PublicParts): RouteDefinition[] {
  const { config, clock } = deps
  const { ingestion, decision, limits, preparer } = parts
  const { installation } = deps.repositories

  function limitAddress(c: ApiContext): void {
    limits.takeAddressRequest(getClientAddress(c).limiterKey)
  }

  async function recordRejection(platform: Platform | null, reason: string): Promise<void> {
    if (platform === null) return
    try {
      await installation.recordRejected(platform, reason)
    } catch (error) {
      if (!(error instanceof TransientStoreError)) throw error
    }
  }

  // SEC-32: an unknown client key is recorded under the platform the body names, a wrong origin or platform under the
  // platform of the key; all only after the address limiter of the before hook.
  async function recordRefusal(body: unknown, code: string): Promise<void> {
    if (code === 'invalid_client_key') {
      const named = namedPlatformSchema.safeParse(body)
      await recordRejection(named.success ? named.data.platform : null, code)
      return
    }
    if (code === 'origin_not_allowed' || code === 'platform_mismatch') {
      await recordRejection(clientKeyPlatform(config, body), code)
    }
  }

  async function authenticate(c: ApiContext): Promise<ClientPrincipal> {
    const body: unknown = c.get('body')
    try {
      return authorizeClient(config, { method: c.req.method, headers: c.req.raw.headers, body })
    } catch (error) {
      if (error instanceof ApiError) await recordRefusal(body, error.code)
      throw error
    }
  }

  async function receive(
    c: ApiContext,
    client: ClientPrincipal,
    envelope: Envelope | DecideRequest,
    now: number,
  ): Promise<{ result: IngestResult; outcome: IngestOutcome; liveSet: LiveSet }> {
    limits.takeVisitorRequest(client.platform, envelope.visitorId)
    const addressKey = getClientAddress(c).limiterKey
    const prepared = await preparer.client(
      {
        visitorId: envelope.visitorId,
        platform: client.platform,
        clientTime: envelope.clientTime,
        device: envelope.device,
      },
      envelope.events,
      now,
    )
    const liveSet = await deps.liveSet.get()
    const outcome = await ingestion.ingest({
      subject: { visitorId: envelope.visitorId },
      events: prepared.prepared,
      source: 'client',
      now,
      liveSet,
      beforeNewProfile: () => limits.takeNewProfile(addressKey),
      installation: { platform: client.platform, clientVersion: envelope.clientVersion },
    })
    const result: IngestResult = {
      accepted: prepared.prepared.length,
      rejected: prepared.rejected,
      warnings: [...prepared.warnings, ...outcome.warnings],
    }
    return { result, outcome, liveSet }
  }

  async function events(c: ApiContext): Promise<Response> {
    const client = await authenticate(c)
    const envelope = parseBody(c, envelopeSchema)
    const { result } = await receive(c, client, envelope, clock.now())
    return json(c, result)
  }

  async function compressed(c: ApiContext, body: DecideResponse): Promise<Response> {
    const bytes = Buffer.from(JSON.stringify(body), 'utf8')
    const headers: Record<string, string> = { 'Content-Type': JSON_CONTENT_TYPE, Vary: 'Accept-Encoding' }
    if (bytes.byteLength < GZIP_THRESHOLD_BYTES || !acceptsGzip(c.req.header('accept-encoding'))) {
      return c.body(bytes, 200, headers)
    }
    return c.body(await gzipAsync(bytes), 200, { ...headers, 'Content-Encoding': 'gzip' })
  }

  async function decide(c: ApiContext): Promise<Response> {
    const client = await authenticate(c)
    const request = parseBody(c, decideRequestSchema)
    const now = clock.now()
    const { result, outcome, liveSet } = await receive(c, client, request, now)
    const messages = await decision.messages({
      request,
      platform: client.platform,
      profileId: outcome.profileId,
      profile: outcome.profile,
      liveSet,
      now,
    })
    return compressed(c, { ...result, messages })
  }

  return [
    {
      method: 'GET',
      path: '/v1/health',
      access: publicAccess(),
      handler: (c) => json(c, { status: 'ok', version: API_VERSION }),
    },
    {
      method: 'POST',
      path: '/v1/events',
      access: publicAccess(),
      body: 'json',
      before: limitAddress,
      handler: events,
    },
    {
      method: 'POST',
      path: '/v1/decide',
      access: publicAccess(),
      body: 'json',
      before: limitAddress,
      handler: decide,
    },
  ]
}
