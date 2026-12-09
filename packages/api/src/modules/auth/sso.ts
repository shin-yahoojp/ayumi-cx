import { constantTimeEqual, ssoCallbackRequestSchema } from '@ayumi-cx/core'
import type { OidcConfig } from '../../kernel/config/config.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { getRequestId, setAnswerCookie } from '../../kernel/http/context.js'
import { ApiError, rateLimited } from '../../kernel/http/errors.js'
import { json, parseBody } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { IssuerRefusedError, IssuerUnavailableError } from '../../kernel/ports/identity-issuer.js'
import type { IdentityIssuer } from '../../kernel/ports/identity-issuer.js'
import { publicAccess } from '../../kernel/security/access.js'
import { cookieName, expireCookie, readCookie, serializeCookie } from '../../kernel/security/cookies.js'
import type { StoredOperator } from '../../storage/operators.js'
import { AUDIT_ACTIONS, operatorActor } from './audit.js'
import { verifyIdToken } from './id-token.js'
import { findOperatorUniformly } from './operator-state.js'
import type { AuthRuntime } from './services.js'
import {
  addressSubject,
  deviceHash,
  isTrustedDevice,
  limitPublicRequest,
  setDeviceCookie,
  setSessionCookie,
} from './services.js'
import { completeSignIn, stateAfterPassword } from './sign-in.js'
import { SSO_FLOW_LIFETIME_MS, SSO_FLOW_LIFETIME_SECONDS, createSsoFlow, openSsoFlow } from './sso-flow.js'
import type { SsoFlowValues } from './sso-flow.js'
import {
  ACCOUNT_LIMIT,
  ADDRESS_LIMIT,
  PAIR_LIMIT,
  THROTTLE_WINDOW_SECONDS,
  isLoginBlocked,
} from './throttle.js'
import type { LoginSubject } from './throttle.js'

const USED_FLOW_KIND = 'sso_flow'

interface SingleSignOn {
  readonly issuer: IdentityIssuer
  readonly oidc: OidcConfig
}

export function isAllowedDomain(oidc: OidcConfig, email: string): boolean {
  if (oidc.allowedDomains.length === 0) return true
  return oidc.allowedDomains.includes(email.slice(email.lastIndexOf('@') + 1))
}

// SEC-27: an issuer that cannot be reached is 503; a code it refuses is the same 401 as every refusal.
async function reach<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (error instanceof IssuerUnavailableError) throw new ApiError('unavailable')
    if (error instanceof IssuerRefusedError) throw new ApiError('unauthenticated')
    throw error
  }
}

export function ssoRoutes(runtime: AuthRuntime): RouteDefinition[] {
  const { deps, auditor, sessions, throttle, provisioning } = runtime
  const { clock, config, random, logger } = deps
  const { operators, trustedDevices, throttles } = deps.repositories
  const key = deps.secrets.keys.sso
  const redirectUri = `${config.publicUrl}/admin/`

  function singleSignOn(): SingleSignOn {
    if (deps.identityIssuer === null || config.oidc === null) throw new ApiError('not_found')
    return { issuer: deps.identityIssuer, oidc: config.oidc }
  }

  function refuse(reason: string): never {
    throttle.failed()
    logger.info('sso_refused', { reason })
    throw new ApiError('unauthenticated')
  }

  async function start(c: ApiContext): Promise<Response> {
    const { issuer, oidc } = singleSignOn()
    const metadata = await reach(() => issuer.metadata())
    const flow = await createSsoFlow(key, random, clock.now())
    const url = new URL(metadata.authorizationEndpoint)
    const query = {
      response_type: 'code',
      client_id: oidc.clientId,
      redirect_uri: redirectUri,
      scope: 'openid email',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: flow.codeChallenge,
      code_challenge_method: 'S256',
    }
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
    c.header(
      'Set-Cookie',
      serializeCookie(config, 'sso', flow.cookie, { maxAgeSeconds: SSO_FLOW_LIFETIME_SECONDS }),
      { append: true },
    )
    return json(c, { authorizationUrl: url.href })
  }

  async function reserveAddress(address: string): Promise<void> {
    if ((await throttle.addressCount(address)) >= ADDRESS_LIMIT) {
      throttle.loginBlocked()
      throw rateLimited(THROTTLE_WINDOW_SECONDS)
    }
    if ((await throttle.reserveAddress(address)) > ADDRESS_LIMIT) {
      await throttle.releaseAddress(address)
      throttle.loginBlocked()
      throw rateLimited(THROTTLE_WINDOW_SECONDS)
    }
  }

  async function identify(sso: SingleSignOn, flow: SsoFlowValues, code: string): Promise<string> {
    const idToken = await reach(() =>
      sso.issuer.redeem({ code, codeVerifier: flow.codeVerifier, redirectUri }),
    )
    const result = await reach(() =>
      verifyIdToken(
        idToken,
        { issuer: sso.oidc.issuer, clientId: sso.oidc.clientId, nonce: flow.nonce, nowMs: clock.now() },
        (refresh) => sso.issuer.keys({ refresh }),
      ),
    )
    if (!result.ok) return refuse(result.reason)
    if (!(await throttles.once(USED_FLOW_KIND, flow.flowId, SSO_FLOW_LIFETIME_MS))) return refuse('replay')
    return result.email
  }

  async function signIn(c: ApiContext, stored: StoredOperator, basisMs: number): Promise<void> {
    const { completion, session } = await auditor.around(
      {
        actor: operatorActor(stored.operator),
        action: AUDIT_ACTIONS.signIn,
        requestId: getRequestId(c),
        details: { method: 'sso' },
      },
      async () => {
        const completed = await completeSignIn(runtime, c, stored.operator.id, (current) =>
          Promise.resolve(
            current.credentials.sessionsValidAfter === stored.credentials.sessionsValidAfter
              ? current.credentials
              : null,
          ),
        )
        if (completed === null) throw new ApiError('unauthenticated')
        const opened = await sessions.open(stored, 'full', basisMs, { recentlyAuthenticated: false })
        return { completion: completed, session: opened }
      },
    )
    setSessionCookie(runtime, c, session.token)
    if (completion.device !== null) setDeviceCookie(runtime, c, completion.device.token)
  }

  async function admitOperator(
    c: ApiContext,
    sso: SingleSignOn,
    email: string,
    address: string,
  ): Promise<StoredOperator> {
    const before = await throttle.loginCounters(email, address)
    const stored = await findOperatorUniformly(operators, email)
    const trusted = isTrustedDevice(runtime, stored, await deviceHash(runtime, c))
    const accountWide = !trusted && (stored === null || trustedDevices.hasEverStored(stored))
    const subject: LoginSubject = { email, address, countsForAccount: !trusted }
    if (before.pair >= PAIR_LIMIT || (accountWide && before.account >= ACCOUNT_LIMIT)) {
      await throttle.releaseAddress(address)
      throttle.loginBlocked()
      throw rateLimited(THROTTLE_WINDOW_SECONDS)
    }
    const counters = await throttle.reserveAccount(subject)
    if (isLoginBlocked(counters, accountWide, true)) {
      await throttle.releaseLogin(subject)
      throttle.loginBlocked()
      throw rateLimited(THROTTLE_WINDOW_SECONDS)
    }
    if (stored === null || stored.operator.status !== 'active' || !isAllowedDomain(sso.oidc, email)) {
      await throttle.loginFailed({
        ...subject,
        operator: stored?.operator ?? null,
        accountWide,
        counters,
        requestId: getRequestId(c),
      })
      throw new ApiError('unauthenticated')
    }
    await throttle.releaseLogin(subject)
    return stored
  }

  async function callback(c: ApiContext): Promise<Response> {
    const { code, state } = parseBody(c, ssoCallbackRequestSchema)
    const sso = singleSignOn()
    await provisioning.ensure()
    const address = addressSubject(c)
    const basisMs = clock.now()
    await reserveAddress(address)
    const cookie = readCookie(c.req.header('cookie'), cookieName(config, 'sso'))
    const flow = await openSsoFlow(key, cookie, basisMs)
    if (flow === null) return refuse('flow')
    if (!constantTimeEqual(flow.state, state)) return refuse('state')
    const email = await identify(sso, flow, code).catch(async (error: unknown) => {
      if (error instanceof ApiError && error.code === 'unavailable') await throttle.releaseAddress(address)
      throw error
    })
    const stored = await admitOperator(c, sso, email, address)
    const sessionState = stateAfterPassword(stored, config.mfa === 'required')
    if (sessionState === 'full') {
      await signIn(c, stored, basisMs)
    } else {
      setSessionCookie(runtime, c, (await sessions.open(stored, sessionState, basisMs)).token)
    }
    return json(c, { state: sessionState })
  }

  return [
    {
      method: 'POST',
      path: '/v1/admin/auth/sso/start',
      access: publicAccess(),
      before: (c) => {
        limitPublicRequest(runtime, c)
      },
      handler: start,
    },
    {
      method: 'POST',
      path: '/v1/admin/auth/sso/callback',
      access: publicAccess(),
      body: 'json',
      before: (c) => {
        setAnswerCookie(c, expireCookie(config, 'sso'))
        limitPublicRequest(runtime, c)
      },
      handler: callback,
    },
  ]
}
