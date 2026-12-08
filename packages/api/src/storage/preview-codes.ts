import { campaignIdSchema, operatorIdSchema, sha256Hex, variantIdSchema } from '@ayumi-cx/core'
import { z } from 'zod'
import type { Clock } from '../kernel/ports/clock.js'
import type { DocumentStore } from '../kernel/ports/document-store.js'
import { PREVIEW_BINDING_TTL_MS, expiry, keys } from './keys.js'

export const PREVIEW_CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{10}$/

const bindingSchema = z.strictObject({
  campaignId: campaignIdSchema,
  variantId: variantIdSchema,
  boundBy: operatorIdSchema,
  boundAt: z.int().min(0),
})

export type PreviewBinding = z.infer<typeof bindingSchema>

export interface PreviewCodesRepository {
  bind(code: string, binding: Omit<PreviewBinding, 'boundAt'>): Promise<{ expiresAtMs: number }>
  lookup(code: string): Promise<PreviewBinding | null>
}

export function isPreviewCode(code: unknown): code is string {
  return typeof code === 'string' && PREVIEW_CODE_PATTERN.test(code)
}

export function createPreviewCodesRepository(deps: {
  store: DocumentStore
  clock: Clock
}): PreviewCodesRepository {
  const { store, clock } = deps
  return {
    async bind(code, binding): Promise<{ expiresAtMs: number }> {
      if (!isPreviewCode(code)) throw new TypeError('the preview code does not have the expected form')
      const now = clock.now()
      const data = bindingSchema.parse({ ...binding, boundAt: now })
      const key = keys.previewBinding(await sha256Hex(code))
      await store.put({ ...key, data, expiresAt: expiry.previewBinding(now) })
      return { expiresAtMs: now + PREVIEW_BINDING_TTL_MS }
    },

    async lookup(code): Promise<PreviewBinding | null> {
      if (!isPreviewCode(code)) return null
      const key = keys.previewBinding(await sha256Hex(code))
      const doc = await store.get<unknown>(key.pk, key.sk)
      if (doc === null) return null
      const parsed = bindingSchema.safeParse(doc.data)
      return parsed.success ? parsed.data : null
    },
  }
}
