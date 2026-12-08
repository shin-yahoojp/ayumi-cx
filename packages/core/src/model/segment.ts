import { z } from 'zod'
import { operatorIdSchema, segmentIdSchema } from './ids.js'
import { MAX_NAME_UNITS } from './limits.js'
import { ruleGroupSchema } from './rules.js'
import { descriptionSchema, nameSchema, timestampSchema, versionSchema } from './values.js'

export const segmentSchema = z.strictObject({
  id: segmentIdSchema,
  name: nameSchema(MAX_NAME_UNITS),
  description: descriptionSchema.optional(),
  rule: ruleGroupSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  createdBy: operatorIdSchema,
  updatedBy: operatorIdSchema,
  version: versionSchema,
})
export type Segment = z.infer<typeof segmentSchema>

export function normalizeSegmentName(name: string): string {
  return name.trim().toLowerCase()
}
