import { z } from 'zod'
import { ulidSchema, segmentIdSchema, operatorIdSchema } from './ids.js'
import { emailSchema, timestampSchema, userIdSchema } from './values.js'

export const mailboxSchema = emailSchema.pipe(z.email().max(254))
export const emailConsentSchema = z.enum(['subscribed', 'unsubscribed', 'rejected'])
export const emailContactSchema = z.strictObject({
  userId: userIdSchema,
  address: mailboxSchema,
  status: emailConsentSchema,
  observedAt: timestampSchema,
})
export const exportEmailSchema = emailContactSchema.omit({ userId: true })
export const emailDraftSchema = z.strictObject({
  subject: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .refine((value) => !/\p{Cc}/u.test(value)),
  body: z
    .string()
    .trim()
    .min(1)
    .max(10000)
    .refine((value) => !/\p{Cc}/u.test(value.replaceAll('\n', ''))),
  segmentId: segmentIdSchema.nullable(),
})
export const emailCampaignSchema = emailDraftSchema.extend({
  id: ulidSchema,
  from: mailboxSchema,
  createdBy: operatorIdSchema,
  createdAt: timestampSchema,
  state: z.enum(['draft', 'approved', 'completed']),
  accepted: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
  rejected: z.int().nonnegative(),
  unknown: z.int().nonnegative(),
})
export const emailOverviewSchema = z.strictObject({
  from: mailboxSchema.nullable(),
  monthlyLimit: z.int().nonnegative(),
  campaigns: z.array(emailCampaignSchema),
  nextCursor: z.string().nullable(),
})
export type EmailContact = z.infer<typeof emailContactSchema>
export type EmailCampaign = z.infer<typeof emailCampaignSchema>
