import { z } from 'zod'
import { auditEntryIdSchema } from './ids.js'
import { MAX_EVENT_PROPERTY_UNITS, PROPERTY_KEY_PATTERN, REFERENCE_PATTERN } from './limits.js'
import { safeRecord } from './maps.js'
import { numberValueSchema, sha256HexSchema, timestampSchema } from './values.js'
import { hasControlCharacter } from '../conventions/text.js'

const ACTION_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

export const MAX_AUDIT_DETAILS = 20
export const MAX_AUDIT_SEQ = 999_999_999_999

export const auditSeqSchema = z.int().min(0).max(MAX_AUDIT_SEQ)
export const auditActionSchema = z.string().regex(ACTION_PATTERN)
export const requestIdSchema = z.string().regex(REQUEST_ID_PATTERN)

const auditLabelSchema = z
  .string()
  .max(254)
  .refine((label) => !hasControlCharacter(label), { error: 'control characters are not allowed' })

export const auditActorSchema = z.strictObject({
  type: z.enum(['operator', 'apikey', 'system']),
  id: z.string().regex(REFERENCE_PATTERN),
  label: auditLabelSchema,
})
export type AuditActor = z.infer<typeof auditActorSchema>

export const auditTargetSchema = z.strictObject({
  type: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  id: z.string().regex(REFERENCE_PATTERN),
  label: auditLabelSchema.optional(),
})
export type AuditTarget = z.infer<typeof auditTargetSchema>

export const auditOutcomeSchema = z.enum(['success', 'denied', 'failure'])
export type AuditOutcome = z.infer<typeof auditOutcomeSchema>

export const auditDetailsSchema = safeRecord(
  z.union([z.string().max(MAX_EVENT_PROPERTY_UNITS), numberValueSchema, z.boolean()]),
  { keyPattern: PROPERTY_KEY_PATTERN, maxKeys: MAX_AUDIT_DETAILS },
)

export const auditEntrySchema = z.strictObject({
  id: auditEntryIdSchema,
  seq: auditSeqSchema,
  at: timestampSchema,
  actor: auditActorSchema,
  action: auditActionSchema,
  target: auditTargetSchema.optional(),
  outcome: auditOutcomeSchema,
  requestId: requestIdSchema,
  details: auditDetailsSchema.optional(),
  prevHash: sha256HexSchema,
  hash: sha256HexSchema,
})
export type AuditEntry = z.infer<typeof auditEntrySchema>

export const auditVerificationSchema = z.strictObject({
  valid: z.boolean(),
  checked: z.int().min(0),
  headSeq: auditSeqSchema,
  nextSeq: auditSeqSchema.nullable(),
  firstInvalidSeq: auditSeqSchema.optional(),
})
export type AuditVerification = z.infer<typeof auditVerificationSchema>
