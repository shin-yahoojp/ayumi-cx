import { z } from 'zod'
import {
  CLIENTS,
  MAX_CLICK_LABEL_UNITS,
  MAX_NAME_UNITS,
  PLATFORMS,
  PSEUDONYM_PATTERN,
  PSEUDONYM_UNITS,
} from './limits.js'

export const scalarSchema = z.union([z.string(), z.number(), z.boolean()])
export type Scalar = z.infer<typeof scalarSchema>

export const hashedValueSchema = z.strictObject({
  hashed: z.string().max(PSEUDONYM_UNITS).regex(PSEUDONYM_PATTERN),
})
export type HashedValue = z.infer<typeof hashedValueSchema>

export const profileValueSchema = z.union([scalarSchema, hashedValueSchema])
export type ProfileValue = z.infer<typeof profileValueSchema>
export type ProfileProperties = Record<string, ProfileValue>
export type ProfileInput = Record<string, Scalar>

export const platformSchema = z.enum(PLATFORMS)
export type Platform = z.infer<typeof platformSchema>

export const clientSchema = z.enum(CLIENTS)
export type Client = z.infer<typeof clientSchema>

export const positionSchema = z.enum([
  'center',
  'top',
  'bottom',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
])
export type Position = z.infer<typeof positionSchema>

export const layoutSchema = z
  .strictObject({
    position: positionSchema,
    backdrop: z.boolean(),
    dismissOnBackdrop: z.boolean(),
    closeButton: z.boolean().default(true),
  })
  .refine((layout) => !layout.backdrop || layout.closeButton || layout.dismissOnBackdrop, {
    error: 'a modal message needs the close button or dismissal on the backdrop',
    path: ['closeButton'],
  })
export type Layout = z.infer<typeof layoutSchema>

export const MAX_RAW_HTML_UNITS = 262_144
export const MAX_RAW_CSS_UNITS = 131_072
export const MAX_SANITIZED_HTML_BYTES = 65_536
export const MAX_SANITIZED_CSS_BYTES = 32_768
export const MAX_APP_DOCUMENT_BYTES = 163_840

export const contentSchema = z.strictObject({
  html: z.string().max(MAX_RAW_HTML_UNITS),
  css: z.string().max(MAX_RAW_CSS_UNITS),
  layout: layoutSchema,
  label: z.string().min(1).max(MAX_NAME_UNITS).optional(),
})
export type Content = z.infer<typeof contentSchema>

export const contentPolicySchema = z.strictObject({
  assetOrigins: z.array(z.string().min(1).max(255)).max(50),
  linkSchemes: z.array(z.string().min(2).max(32)).max(20),
  allowHttpLinks: z.boolean(),
})
export type ContentPolicy = z.infer<typeof contentPolicySchema>

export const removalSchema = z.strictObject({
  kind: z.enum(['element', 'attribute', 'url', 'rule', 'declaration', 'limit']),
  name: z.string().min(1).max(80),
  count: z.number().int().min(1),
})
export type Removal = z.infer<typeof removalSchema>

export const webContentSchema = z.strictObject({
  frame: z.string(),
  frameCss: z.string(),
  html: z.string(),
  css: z.string(),
})
export type WebContent = z.infer<typeof webContentSchema>

export const appContentSchema = z.strictObject({
  document: z.string(),
  links: z.array(z.string()),
})
export type AppContent = z.infer<typeof appContentSchema>

export const MAX_BRIDGE_MESSAGE_UNITS = 4096
export const MAX_BRIDGE_COORDINATE = 100_000

const bridgeCoordinateSchema = z.number().min(0).max(MAX_BRIDGE_COORDINATE)

export const bridgeMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('ready'),
    x: bridgeCoordinateSchema,
    y: bridgeCoordinateSchema,
    width: bridgeCoordinateSchema,
    height: bridgeCoordinateSchema,
  }),
  z.strictObject({
    type: z.literal('click'),
    label: z.string().max(MAX_CLICK_LABEL_UNITS).nullable(),
    link: z.int().min(0).nullable(),
  }),
  z.strictObject({ type: z.literal('dismiss') }),
])
export type BridgeMessage = z.infer<typeof bridgeMessageSchema>
