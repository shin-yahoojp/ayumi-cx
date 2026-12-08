import { z } from 'zod'
import { coexistenceSchema, triggerSchema } from './campaign.js'
import { ingestResultSchema } from './events.js'
import { campaignIdSchema, variantIdSchema } from './ids.js'
import { MAX_TOKEN_UNITS } from './limits.js'
import { appContentSchema, layoutSchema, webContentSchema } from './primitives.js'

export const MAX_DECISION_MESSAGES = 10
export const PAIRING_CAMPAIGN_ID = 'ayumi:pairing'
export const PREVIEW_CAMPAIGN_ID = 'ayumi:preview'
export const SYSTEM_VARIANT_ID = 'system'

export const systemMessageKindSchema = z.enum(['pairing', 'preview'])
export type SystemMessageKind = z.infer<typeof systemMessageKindSchema>

type MessageShape = z.infer<typeof messageShapeSchema>

const messageShapeSchema = z.strictObject({
  campaignId: z.union([campaignIdSchema, z.literal(PAIRING_CAMPAIGN_ID), z.literal(PREVIEW_CAMPAIGN_ID)]),
  variantId: z.union([variantIdSchema, z.literal(SYSTEM_VARIANT_ID), z.null()]),
  token: z.string().max(MAX_TOKEN_UNITS),
  coexistence: coexistenceSchema,
  trigger: triggerSchema,
  layout: layoutSchema.nullable(),
  content: z.union([webContentSchema, appContentSchema, z.null()]),
  system: systemMessageKindSchema.optional(),
})

function systemMessageProblem(message: MessageShape): string | null {
  if (message.campaignId !== `ayumi:${message.system ?? ''}`)
    return 'a system message carries its own campaign id'
  if (message.variantId !== SYSTEM_VARIANT_ID) return 'a system message has the variant id "system"'
  if (message.token !== '') return 'a system message has no token'
  if (message.coexistence !== 'parallel') return 'a system message is parallel'
  if (message.trigger.type !== 'immediate') return 'a system message is shown immediately'
  if (message.layout === null || message.content === null) return 'a system message has layout and content'
  return null
}

function campaignMessageProblem(message: MessageShape): string | null {
  if (!campaignIdSchema.safeParse(message.campaignId).success) return 'expected a campaign id'
  if (message.token === '') return 'a campaign message carries a token'
  if (message.variantId === SYSTEM_VARIANT_ID) return 'only a system message has the variant id "system"'
  const rendered = message.layout !== null && message.content !== null
  const empty = message.layout === null && message.content === null
  if (message.variantId === null) return empty ? null : 'the holdout has neither layout nor content'
  return rendered ? null : 'a variant has layout and content'
}

export const messageSchema = messageShapeSchema.check((ctx) => {
  const message = ctx.value
  const problem =
    message.system === undefined ? campaignMessageProblem(message) : systemMessageProblem(message)
  if (problem === null) return
  ctx.issues.push({ code: 'custom', message: problem, input: message })
})
export type Message = z.infer<typeof messageSchema>

export const decideResponseSchema = z.strictObject({
  ...ingestResultSchema.shape,
  messages: z.array(messageSchema).max(MAX_DECISION_MESSAGES),
})
export type DecideResponse = z.infer<typeof decideResponseSchema>

export const healthResponseSchema = z.strictObject({
  status: z.literal('ok'),
  version: z.string().min(1).max(64),
})
export type HealthResponse = z.infer<typeof healthResponseSchema>
