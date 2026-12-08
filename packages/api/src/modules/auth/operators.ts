import {
  canManageOperator,
  formatTimestamp,
  hashSecretToken,
  invitationRequestSchema,
  operatorIdSchema,
  operatorPatchRequestSchema,
} from '@ayumi-cx/core'
import type { Operator, OperatorChange, OperatorPatchRequest } from '@ayumi-cx/core'
import type { ApiContext } from '../../kernel/http/context.js'
import { getRequestId } from '../../kernel/http/context.js'
import { ApiError } from '../../kernel/http/errors.js'
import { json, noContent, parseBody, parseParam } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { createId, createSecretToken } from '../../kernel/ports/random.js'
import { requireOperator } from '../../kernel/security/access.js'
import type { CredentialToken } from '../../storage/credential-tokens.js'
import { isConflict } from '../../storage/documents.js'
import type { StoredOperator } from '../../storage/operators.js'
import { AUDIT_ACTIONS, operatorActor, operatorTarget } from './audit.js'
import type { AuditAction } from './audit.js'
import { nextCutoff, storageFailure, touched } from './operator-state.js'
import { defaultDisplayName } from './provisioning.js'
import { requireActingOperator } from './services.js'
import type { AuthRuntime } from './services.js'

interface IssuedToken {
  readonly token: string
  readonly tokenHash: string
  readonly expiresAtMs: number
}

export function operatorRoutes(runtime: AuthRuntime): RouteDefinition[] {
  const { deps, auditor, sessions } = runtime
  const { clock, random } = deps
  const { operators, credentialTokens } = deps.repositories

  async function issueToken(token: CredentialToken): Promise<IssuedToken> {
    const text = createSecretToken(random)
    const tokenHash = await hashSecretToken(text)
    if (tokenHash === null) throw new TypeError('a new credential token could not be hashed')
    const { expiresAtMs } = await credentialTokens.issue(tokenHash, token)
    return { token: text, tokenHash, expiresAtMs }
  }

  async function requireTarget(c: ApiContext): Promise<StoredOperator> {
    const target = await operators.get(parseParam(c, 'id', operatorIdSchema))
    if (target === null) throw new ApiError('not_found')
    return target
  }

  async function authorizeChange(
    c: ApiContext,
    actor: StoredOperator,
    target: StoredOperator | null,
    change: OperatorChange,
    action: AuditAction,
  ): Promise<void> {
    const decision = canManageOperator(actor.operator, target?.operator ?? null, change)
    if (decision.allowed) return
    if (decision.code === 'forbidden') {
      await auditor.denied(
        {
          actor: operatorActor(actor.operator),
          action,
          requestId: getRequestId(c),
          ...(target === null ? {} : { target: operatorTarget(target.operator) }),
        },
        `${c.req.method} ${c.get('route') ?? ''}`,
      )
    }
    throw new ApiError(decision.code)
  }

  async function list(c: ApiContext): Promise<Response> {
    const items = (await operators.list())
      .map((stored) => stored.operator)
      .sort((a, b) =>
        a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1,
      )
    return json(c, { items })
  }

  async function invite(c: ApiContext): Promise<Response> {
    const { email, role, displayName } = parseBody(c, invitationRequestSchema)
    const actor = await requireActingOperator(runtime, c)
    await authorizeChange(c, actor, null, { action: 'invite', role }, AUDIT_ACTIONS.invite)
    if ((await operators.findByEmail(email)) !== null) throw new ApiError('already_exists')
    const now = clock.now()
    const at = formatTimestamp(now)
    const operator: Operator = {
      id: createId('opr', clock, random),
      email,
      displayName: displayName ?? defaultDisplayName(email),
      role,
      status: 'invited',
      mfaEnrolled: false,
      invitedBy: actor.operator.id,
      createdAt: at,
      updatedAt: at,
      version: 0,
    }
    const result = await auditor.around(
      {
        actor: operatorActor(actor.operator),
        action: AUDIT_ACTIONS.invite,
        target: operatorTarget(operator),
        requestId: getRequestId(c),
        details: { role },
      },
      async () => {
        const issued = await issueToken({
          kind: 'invitation',
          operatorId: operator.id,
          issuedBy: actor.operator.id,
          issuedAt: now,
        })
        try {
          const created = await operators.create(operator, {
            recoveryCodeHashes: [],
            trustedDevices: [],
            pendingTokenHash: issued.tokenHash,
          })
          return { created, issued }
        } catch (error) {
          await credentialTokens.discard(issued.tokenHash)
          throw storageFailure(error)
        }
      },
    )
    return json(
      c,
      {
        operator: result.created.operator,
        token: result.issued.token,
        expiresAt: formatTimestamp(result.issued.expiresAtMs),
      },
      201,
    )
  }

  async function withdrawInvitation(c: ApiContext): Promise<Response> {
    const actor = await requireActingOperator(runtime, c)
    const target = await requireTarget(c)
    const action = AUDIT_ACTIONS.invitationWithdraw
    await authorizeChange(c, actor, target, { action: 'withdraw_invitation' }, action)
    await auditor.around(
      {
        actor: operatorActor(actor.operator),
        action,
        target: operatorTarget(target.operator),
        requestId: getRequestId(c),
      },
      async () => {
        try {
          await operators.remove(target.operator.id, target.operator.version)
        } catch (error) {
          throw storageFailure(error)
        }
        const pending = target.credentials.pendingTokenHash
        if (pending !== undefined) await credentialTokens.discard(pending)
      },
    )
    return noContent(c)
  }

  function changesOf(patch: OperatorPatchRequest, activeOwners: number): OperatorChange[] {
    const changes: OperatorChange[] = []
    if (patch.role !== undefined) changes.push({ action: 'change_role', role: patch.role, activeOwners })
    if (patch.status === 'disabled') changes.push({ action: 'disable', activeOwners })
    if (patch.status === 'active') changes.push({ action: 'enable' })
    return changes
  }

  async function update(c: ApiContext): Promise<Response> {
    const patch = parseBody(c, operatorPatchRequestSchema)
    const actor = await requireActingOperator(runtime, c)
    const target = await requireTarget(c)
    const { activeOwners } = await operators.counts()
    for (const change of changesOf(patch, activeOwners)) {
      await authorizeChange(c, actor, target, change, AUDIT_ACTIONS.operatorUpdate)
    }
    if (patch.version !== target.operator.version) throw new ApiError('version_conflict')
    const now = clock.now()
    const next: StoredOperator = {
      operator: {
        ...touched(target.operator, now),
        role: patch.role ?? target.operator.role,
        status: patch.status ?? target.operator.status,
      },
      credentials: { ...target.credentials, sessionsValidAfter: nextCutoff(target.credentials, now) },
    }
    const updated = await auditor.around(
      {
        actor: operatorActor(actor.operator),
        action: AUDIT_ACTIONS.operatorUpdate,
        target: operatorTarget(target.operator),
        requestId: getRequestId(c),
        details: {
          ...(patch.role === undefined ? {} : { role: patch.role, previousRole: target.operator.role }),
          ...(patch.status === undefined ? {} : { status: patch.status }),
        },
      },
      async () => {
        try {
          const saved = await operators.update(next, patch.version)
          await sessions.revokeAll(target.operator.id)
          return saved
        } catch (error) {
          throw storageFailure(error)
        }
      },
    )
    return json(c, { operator: updated.operator })
  }

  async function resetCredentials(c: ApiContext): Promise<Response> {
    const actor = await requireActingOperator(runtime, c)
    const target = await requireTarget(c)
    const action = AUDIT_ACTIONS.credentialsReset
    await authorizeChange(c, actor, target, { action: 'reset_credentials' }, action)
    const now = clock.now()
    const issued = await auditor.around(
      {
        actor: operatorActor(actor.operator),
        action,
        target: operatorTarget(target.operator),
        requestId: getRequestId(c),
      },
      async () => {
        const token = await issueToken({
          kind: 'reset',
          operatorId: target.operator.id,
          issuedBy: actor.operator.id,
          issuedAt: now,
        })
        const next: StoredOperator = {
          operator: touched(target.operator, now),
          credentials: {
            ...target.credentials,
            pendingTokenHash: token.tokenHash,
            sessionsValidAfter: nextCutoff(target.credentials, now),
          },
        }
        try {
          await operators.update(next, target.operator.version)
        } catch (error) {
          await credentialTokens.discard(token.tokenHash)
          throw isConflict(error) ? new ApiError('version_conflict') : storageFailure(error)
        }
        const earlier = target.credentials.pendingTokenHash
        if (earlier !== undefined) await credentialTokens.discard(earlier)
        await sessions.revokeAll(target.operator.id)
        return token
      },
    )
    return json(c, { token: issued.token, expiresAt: formatTimestamp(issued.expiresAtMs) })
  }

  const managing = requireOperator('operator:manage', { reauth: true })

  return [
    { method: 'GET', path: '/v1/admin/operators', access: requireOperator('operator:read'), handler: list },
    {
      method: 'POST',
      path: '/v1/admin/operators/invitations',
      access: managing,
      body: 'json',
      handler: invite,
    },
    {
      method: 'DELETE',
      path: '/v1/admin/operators/:id/invitation',
      access: requireOperator('operator:manage'),
      handler: withdrawInvitation,
    },
    { method: 'PATCH', path: '/v1/admin/operators/:id', access: managing, body: 'json', handler: update },
    {
      method: 'POST',
      path: '/v1/admin/operators/:id/reset-credentials',
      access: managing,
      handler: resetCredentials,
    },
  ]
}
