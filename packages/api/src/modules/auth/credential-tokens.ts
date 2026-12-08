import {
  constantTimeEqual,
  formatTimestamp,
  hashSecretToken,
  tokenInspectRequestSchema,
  tokenRedeemRequestSchema,
} from '@ayumi-cx/core'
import type { ApiContext } from '../../kernel/http/context.js'
import { getRequestId } from '../../kernel/http/context.js'
import { ApiError, validationFailed } from '../../kernel/http/errors.js'
import { json, parseBody } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { publicAccess } from '../../kernel/security/access.js'
import type { CredentialToken } from '../../storage/credential-tokens.js'
import type { OperatorCredentials, StoredOperator } from '../../storage/operators.js'
import { assertPasswordPolicy } from './account.js'
import { AUDIT_ACTIONS, operatorActor } from './audit.js'
import { editOperator, nextCutoff, touched, withoutSecondFactor } from './operator-state.js'
import { limitPublicRequest, newDevice, setDeviceCookie } from './services.js'
import type { AuthRuntime } from './services.js'

interface PendingToken {
  readonly tokenHash: string
  readonly token: CredentialToken
  readonly version: number
  readonly expiresAtMs: number
  readonly stored: StoredOperator
}

function isPendingFor(stored: StoredOperator, token: CredentialToken, tokenHash: string): boolean {
  const pending = stored.credentials.pendingTokenHash
  const expectedStatus = token.kind === 'invitation' ? 'invited' : 'active'
  return (
    pending !== undefined &&
    constantTimeEqual(pending, tokenHash) &&
    stored.operator.id === token.operatorId &&
    stored.operator.status === expectedStatus
  )
}

export function credentialTokenRoutes(runtime: AuthRuntime): RouteDefinition[] {
  const { deps, auditor, sessions, hashing } = runtime
  const { clock } = deps
  const { operators, credentialTokens } = deps.repositories

  async function lookUp(text: string): Promise<PendingToken> {
    const tokenHash = await hashSecretToken(text)
    const found = tokenHash === null ? null : await credentialTokens.find(tokenHash)
    if (tokenHash === null || found === null || clock.now() >= found.expiresAtMs) {
      throw new ApiError('not_found')
    }
    const stored = await operators.get(found.value.operatorId)
    if (stored === null || !isPendingFor(stored, found.value, tokenHash)) throw new ApiError('not_found')
    return { tokenHash, token: found.value, version: found.version, expiresAtMs: found.expiresAtMs, stored }
  }

  async function inspect(c: ApiContext): Promise<Response> {
    const { token } = parseBody(c, tokenInspectRequestSchema)
    const pending = await lookUp(token)
    return json(c, {
      kind: pending.token.kind,
      email: pending.stored.operator.email,
      expiresAt: formatTimestamp(pending.expiresAtMs),
    })
  }

  function redeemed(
    fresh: StoredOperator,
    pending: PendingToken,
    passwordHash: string,
    deviceHash: string,
    displayName: string | undefined,
  ): StoredOperator {
    const now = clock.now()
    const { pendingTokenHash: _pending, ...kept } = fresh.credentials
    const reset = pending.token.kind === 'reset'
    const base: OperatorCredentials = reset ? withoutSecondFactor(kept) : kept
    return {
      operator: {
        ...touched(fresh.operator, now),
        status: 'active',
        displayName: displayName ?? fresh.operator.displayName,
        mfaEnrolled: reset ? false : fresh.operator.mfaEnrolled,
        credentialsIssuedBy: pending.token.issuedBy,
        credentialsIssuedAt: formatTimestamp(pending.token.issuedAt),
      },
      credentials: {
        ...base,
        passwordHash,
        trustedDevices: [{ hash: deviceHash, addedAt: now }],
        trustedDeviceStored: true,
        ...(reset ? { sessionsValidAfter: nextCutoff(fresh.credentials, now) } : {}),
      },
    }
  }

  // SEC-07: the conditional write that removes the pending token hash is what makes a token single-use.
  async function redeem(c: ApiContext): Promise<Response> {
    const { token, password, displayName } = parseBody(c, tokenRedeemRequestSchema)
    const pending = await lookUp(token)
    const { operator } = pending.stored
    if (pending.token.kind === 'reset' && displayName !== undefined) {
      throw validationFailed('displayName', 'is accepted only with an invitation')
    }
    assertPasswordPolicy(password, operator.email, 'password')
    const passwordHash = await hashing.hash(password)
    const device = await newDevice(runtime)
    const action =
      pending.token.kind === 'invitation' ? AUDIT_ACTIONS.invitationRedeem : AUDIT_ACTIONS.credentialsRedeem
    await auditor.around(
      {
        actor: operatorActor(operator),
        action,
        requestId: getRequestId(c),
        details: { issuedBy: pending.token.issuedBy },
      },
      async () => {
        const updated = await editOperator(operators, operator.id, (fresh) =>
          isPendingFor(fresh, pending.token, pending.tokenHash)
            ? redeemed(fresh, pending, passwordHash, device.hash, displayName)
            : null,
        )
        if (updated === null) throw new ApiError('not_found')
        if (pending.token.kind === 'reset') await sessions.revokeAll(operator.id)
        await credentialTokens.consume(pending.tokenHash, pending.version)
      },
    )
    setDeviceCookie(runtime, c, device.token)
    return json(c, { email: operator.email })
  }

  const limited = (c: ApiContext): void => {
    limitPublicRequest(runtime, c)
  }

  return [
    {
      method: 'POST',
      path: '/v1/admin/auth/token/inspect',
      access: publicAccess(),
      body: 'json',
      before: limited,
      handler: inspect,
    },
    {
      method: 'POST',
      path: '/v1/admin/auth/token/redeem',
      access: publicAccess(),
      body: 'json',
      before: limited,
      handler: redeem,
    },
  ]
}
