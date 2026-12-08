import { formatTimestamp } from '@ayumi-cx/core'
import type { Operator } from '@ayumi-cx/core'
import { createId } from '../../kernel/ports/random.js'
import { ConditionFailedError } from '../../kernel/ports/document-store.js'
import { retryOnConflict } from '../../storage/documents.js'
import { MAX_RECOVERY_RECORDS } from '../../storage/environment.js'
import { OperatorEmailTakenError } from '../../storage/operators.js'
import type { OperatorCredentials, StoredOperator } from '../../storage/operators.js'
import type { ModuleDeps } from '../deps.js'
import { AUDIT_ACTIONS, SYSTEM_ACTOR, SYSTEM_REQUEST_ID, operatorTarget } from './audit.js'
import type { Auditor } from './audit.js'
import { nextCutoff, touched, withoutSecondFactor } from './operator-state.js'

export const MAX_DISPLAY_NAME_UNITS = 80

export interface Provisioning {
  ensure(): Promise<void>
}

export function defaultDisplayName(email: string): string {
  const local = email.slice(0, Math.max(1, email.lastIndexOf('@')))
  return local.slice(0, MAX_DISPLAY_NAME_UNITS)
}

type ProvisioningDeps = Pick<ModuleDeps, 'repositories' | 'clock' | 'random' | 'config' | 'secrets'>

export function createProvisioning(deps: ProvisioningDeps, auditor: Auditor): Provisioning {
  const { clock, random, config, secrets } = deps
  const { environment, operators, sessions, credentialTokens } = deps.repositories

  const drafts = new Map<string, Operator>()

  // A retry keeps the identifier of the first attempt, so the owner guard that attempt reserved admits it.
  function newOwner(email: string): Operator {
    const known = drafts.get(email)
    if (known !== undefined) return known
    const at = formatTimestamp(clock.now())
    const owner: Operator = {
      id: createId('opr', clock, random),
      email,
      displayName: defaultDisplayName(email),
      role: 'owner',
      status: 'active',
      mfaEnrolled: false,
      createdAt: at,
      updatedAt: at,
      version: 0,
    }
    drafts.set(email, owner)
    return owner
  }

  async function createOwner(owner: Operator, passwordHash: string): Promise<StoredOperator | null> {
    const credentials: OperatorCredentials = { passwordHash, recoveryCodeHashes: [], trustedDevices: [] }
    try {
      return await operators.create(owner, credentials)
    } catch (error) {
      if (error instanceof OperatorEmailTakenError) return null
      throw error
    }
  }

  async function bootstrap(email: string, passwordHash: string): Promise<void> {
    if ((await operators.findByEmail(email)) !== null) return
    const owner = newOwner(email)
    await auditor.around(
      {
        actor: SYSTEM_ACTOR,
        action: AUDIT_ACTIONS.bootstrap,
        target: operatorTarget(owner),
        requestId: SYSTEM_REQUEST_ID,
      },
      () => createOwner(owner, passwordHash),
    )
  }

  function recovered(current: StoredOperator, passwordHash: string): StoredOperator {
    const now = clock.now()
    const {
      credentialsIssuedBy: _issuedBy,
      credentialsIssuedAt: _issuedAt,
      ...operator
    } = touched(current.operator, now)
    const { pendingTokenHash: _pending, ...credentials } = withoutSecondFactor(current.credentials)
    return {
      operator: { ...operator, role: 'owner', status: 'active', mfaEnrolled: false },
      credentials: {
        ...credentials,
        passwordHash,
        trustedDevices: [],
        sessionsValidAfter: nextCutoff(current.credentials, now),
      },
    }
  }

  async function recoverExisting(current: StoredOperator, passwordHash: string): Promise<void> {
    await operators.update(recovered(current, passwordHash), current.operator.version)
    await sessions.revokeAll(current.operator.id)
    const pending = current.credentials.pendingTokenHash
    if (pending !== undefined) await credentialTokens.discard(pending)
  }

  async function recover(email: string, passwordHash: string): Promise<void> {
    const known = await operators.findByEmail(email)
    await auditor.around(
      {
        actor: SYSTEM_ACTOR,
        action: AUDIT_ACTIONS.recovery,
        requestId: SYSTEM_REQUEST_ID,
        ...(known === null ? {} : { target: operatorTarget(known.operator) }),
      },
      () =>
        retryOnConflict(async () => {
          const current = await operators.findByEmail(email)
          if (current !== null) return recoverExisting(current, passwordHash)
          if ((await createOwner(newOwner(email), passwordHash)) === null) throw new ConditionFailedError()
        }),
    )
  }

  async function apply(): Promise<void> {
    const marker = await environment.establish()
    let next = marker.value
    const bootstrapEmail = config.bootstrapAdminEmail?.toLowerCase() ?? null
    const bootstrapHash = secrets.bootstrapPasswordHash
    if (!next.bootstrapped && bootstrapEmail !== null && bootstrapHash !== null) {
      await bootstrap(bootstrapEmail, bootstrapHash)
      next = { ...next, bootstrapped: true }
    }
    const recoveryEmail = config.recoveryOwnerEmail?.toLowerCase() ?? null
    const recoveryHash = secrets.recoveryPasswordHash
    if (recoveryEmail !== null && recoveryHash !== null) {
      const fingerprint = await environment.recoveryFingerprint(recoveryEmail, recoveryHash)
      if (!environment.hasRecovery(next, fingerprint)) {
        await recover(recoveryEmail, recoveryHash)
        const applied = [...next.recoveryApplied, fingerprint].slice(-MAX_RECOVERY_RECORDS)
        next = { ...next, recoveryApplied: applied }
      }
    }
    if (next !== marker.value) await environment.update(next, marker.version)
  }

  let done = false
  let running: Promise<void> | null = null

  return {
    ensure(): Promise<void> {
      if (done) return Promise.resolve()
      running ??= retryOnConflict(apply)
        .then(() => {
          done = true
        })
        .finally(() => {
          running = null
        })
      return running
    },
  }
}
