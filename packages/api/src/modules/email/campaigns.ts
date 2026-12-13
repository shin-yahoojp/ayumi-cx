import { emailCampaignSchema, ruleGroupSchema } from '@ayumi-cx/core'
import { z } from 'zod'
import type { ModuleDeps } from '../deps.js'
import { readDocument } from '../../storage/documents.js'

export const EMAIL_CAMPAIGNS = 'EMAIL_CAMPAIGNS'
export const EMAIL_READY = 'EMAIL_READY'
export const campaignRecordSchema = z.strictObject({
  campaign: emailCampaignSchema,
  rule: ruleGroupSchema.nullable(),
  approvedAt: z.number().nullable(),
  cursor: z.string().nullable(),
  pending: z
    .strictObject({ digest: z.string().regex(/^[0-9a-f]{64}$/), next: z.string().nullable(), at: z.number() })
    .nullable(),
})
export type EmailRecord = z.infer<typeof campaignRecordSchema>
export function readCampaign(deps: ModuleDeps, id: string) {
  return readDocument(deps.store, { pk: EMAIL_CAMPAIGNS, sk: id }, campaignRecordSchema, 'email campaign')
}
export function saveCampaign(deps: ModuleDeps, record: EmailRecord, version?: number) {
  return deps.store.put(
    { pk: EMAIL_CAMPAIGNS, sk: record.campaign.id, data: record },
    version === undefined ? { ifAbsent: true } : { ifVersion: version },
  )
}
