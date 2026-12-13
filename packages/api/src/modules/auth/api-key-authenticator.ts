import { apiKeySecretSchema, constantTimeEqual, dayKey, hasPermission, sha256Hex } from '@ayumi-cx/core'
import type { ApiKeyScope, Permission } from '@ayumi-cx/core'
import { TransientStoreError } from '../../kernel/ports/document-store.js'
import { describeError } from '../../kernel/ports/logger.js'
import type { ApiKeyAuthenticator, AuthenticatedApiKey } from '../../kernel/security/authenticators.js'
import { isUsableApiKey } from '../../storage/api-keys.js'
import type { ModuleDeps } from '../deps.js'

const SECRET_PREFIX_LENGTH = 'ayk_'.length
const ULID_LENGTH = 26
const NO_MATCH_DIGEST = '0'.repeat(64)
export const PERMISSION_SCOPES: Readonly<Partial<Record<ApiKeyScope, Permission>>> = Object.freeze({
  'analytics:read': 'analytics:read',
  'campaign:read': 'campaign:read',
  'segment:read': 'segment:read',
  'segment:match': 'profile:read',
  'email:write': 'operator:manage',
})

export function createApiKeyAuthenticator(
  deps: Pick<ModuleDeps, 'repositories' | 'clock' | 'config' | 'logger'>,
): ApiKeyAuthenticator {
  const { clock, config, logger } = deps
  const { apiKeys, operators } = deps.repositories

  // SEC-24, SEC-32: at most one write per key and day, made only after the request succeeded; a failed write never
  // fails the request.
  async function markUsed(keyId: string, lastUsedDay: string | undefined, version: number): Promise<void> {
    const today = dayKey(clock.now(), config.timezone)
    if (lastUsedDay === today) return
    try {
      await apiKeys.markUsed(keyId, today, version)
    } catch (error) {
      if (!(error instanceof TransientStoreError)) throw error
      logger.warn('api_key_usage_not_recorded', describeError(error))
    }
  }

  return Object.freeze({
    async authenticate(secret: string): Promise<AuthenticatedApiKey | null> {
      if (!apiKeySecretSchema.safeParse(secret).success) return null
      const keyId = `key_${secret.slice(SECRET_PREFIX_LENGTH, SECRET_PREFIX_LENGTH + ULID_LENGTH)}`
      const record = await apiKeys.get(keyId)
      const digest = await sha256Hex(secret)
      const matches = constantTimeEqual(digest, record?.value.secretHash ?? NO_MATCH_DIGEST)
      if (record === null || !matches) return null
      const { key } = record.value
      if (key.id !== keyId || !isUsableApiKey(key, clock.now())) return null
      const creator = await operators.get(key.createdBy)
      if (creator === null || creator.operator.status !== 'active') return null
      const role = creator.operator.role
      if (!hasPermission(role, 'apikey:manage')) return null
      const scopes = key.scopes.filter((scope) => {
        const permission = PERMISSION_SCOPES[scope]
        return permission === undefined || hasPermission(role, permission)
      })
      if (scopes.length === 0) return null
      return {
        keyId,
        createdBy: key.createdBy,
        scopes,
        recordUse: () => markUsed(keyId, key.lastUsedDay, record.version),
      }
    },
  })
}
