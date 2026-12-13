import { z } from 'zod'
import { roleSchema } from '../access/catalogue.js'
import { operatorStatusSchema } from '../access/operators.js'
import { apiKeyIdSchema, operatorIdSchema } from './ids.js'
import { DAY_MS, ULID_SOURCE } from './limits.js'
import { dayKeySchema, emailSchema, nameSchema, timestampSchema, versionSchema } from './values.js'

const API_KEY_SECRET_PATTERN = new RegExp(`^ayk_${ULID_SOURCE}_[A-Za-z0-9_-]{43}$`)

export const MAX_API_KEY_DAYS = 365
export const MAX_ACTIVE_API_KEYS = 50

export const operatorSchema = z.strictObject({
  id: operatorIdSchema,
  email: emailSchema,
  displayName: nameSchema(80),
  role: roleSchema,
  status: operatorStatusSchema,
  mfaEnrolled: z.boolean(),
  invitedBy: operatorIdSchema.optional(),
  credentialsIssuedBy: operatorIdSchema.optional(),
  credentialsIssuedAt: timestampSchema.optional(),
  lastLoginAt: timestampSchema.optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  version: versionSchema,
})
export type Operator = z.infer<typeof operatorSchema>

export const API_KEY_SCOPES = [
  'events:write',
  'segment:match',
  'email:write',
  'analytics:read',
  'campaign:read',
  'segment:read',
] as const
export const apiKeyScopeSchema = z.enum(API_KEY_SCOPES)
export type ApiKeyScope = z.infer<typeof apiKeyScopeSchema>

export const apiKeyScopesSchema = z
  .array(apiKeyScopeSchema)
  .min(1)
  .max(API_KEY_SCOPES.length)
  .refine((scopes) => new Set(scopes).size === scopes.length, { error: 'a scope may be listed once' })

function expiresWithinLimit(key: { createdAt: string; expiresAt: string }): boolean {
  const lifetime = Date.parse(key.expiresAt) - Date.parse(key.createdAt)
  return lifetime > 0 && lifetime <= MAX_API_KEY_DAYS * DAY_MS
}

export const apiKeySchema = z
  .strictObject({
    id: apiKeyIdSchema,
    name: nameSchema(80),
    scopes: apiKeyScopesSchema,
    createdBy: operatorIdSchema,
    createdAt: timestampSchema,
    expiresAt: timestampSchema,
    revokedAt: timestampSchema.optional(),
    lastUsedDay: dayKeySchema.optional(),
  })
  .refine(expiresWithinLimit, {
    error: 'a key expires after its creation and at most 365 days later',
    path: ['expiresAt'],
  })
export type ApiKey = z.infer<typeof apiKeySchema>

export const apiKeySecretSchema = z.string().regex(API_KEY_SECRET_PATTERN)
