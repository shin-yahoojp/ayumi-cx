import { operatorIdSchema } from '@ayumi-cx/core'
import { z } from 'zod'
import type { DocumentStore } from '../kernel/ports/document-store.js'
import { ignoreConflict } from './documents.js'
import type { Versioned } from './documents.js'
import { CREDENTIAL_TOKEN_TTL_MS, expiry, keys } from './keys.js'

export const credentialTokenSchema = z.strictObject({
  kind: z.enum(['invitation', 'reset']),
  operatorId: operatorIdSchema,
  issuedBy: operatorIdSchema,
  issuedAt: z.int().min(0),
})

export type CredentialToken = z.infer<typeof credentialTokenSchema>

export interface CredentialTokensRepository {
  issue(tokenHash: string, token: CredentialToken): Promise<{ expiresAtMs: number }>
  find(tokenHash: string): Promise<(Versioned<CredentialToken> & { expiresAtMs: number }) | null>
  consume(tokenHash: string, ifVersion: number): Promise<boolean>
  discard(tokenHash: string): Promise<void>
}

export function createCredentialTokensRepository(deps: { store: DocumentStore }): CredentialTokensRepository {
  const { store } = deps
  return {
    async issue(tokenHash, token): Promise<{ expiresAtMs: number }> {
      const data = credentialTokenSchema.parse(token)
      const expiresAt = expiry.credentialToken(data.issuedAt)
      await store.put({ ...keys.credentialToken(tokenHash), data, expiresAt }, { ifAbsent: true })
      return { expiresAtMs: data.issuedAt + CREDENTIAL_TOKEN_TTL_MS }
    },

    async find(tokenHash): Promise<(Versioned<CredentialToken> & { expiresAtMs: number }) | null> {
      const key = keys.credentialToken(tokenHash)
      const doc = await store.get<unknown>(key.pk, key.sk)
      if (doc === null) return null
      const parsed = credentialTokenSchema.safeParse(doc.data)
      if (!parsed.success) return null
      const expiresAtMs = parsed.data.issuedAt + CREDENTIAL_TOKEN_TTL_MS
      return { value: parsed.data, version: doc.version, expiresAtMs }
    },

    consume(tokenHash, ifVersion): Promise<boolean> {
      const key = keys.credentialToken(tokenHash)
      return ignoreConflict(() => store.delete(key.pk, key.sk, { ifVersion }))
    },

    async discard(tokenHash): Promise<void> {
      const key = keys.credentialToken(tokenHash)
      await store.delete(key.pk, key.sk)
    },
  }
}
