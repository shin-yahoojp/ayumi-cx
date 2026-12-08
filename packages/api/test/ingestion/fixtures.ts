import type { Content, Definition, Targeting, Variant } from '@ayumi-cx/core'
import { variantId } from '../storage/fixtures.js'

export const LAYOUT: Content['layout'] = {
  position: 'bottom-right',
  backdrop: false,
  dismissOnBackdrop: false,
  closeButton: true,
}

export function variantOf(index: number, html: string, changes: Partial<Variant> = {}): Variant {
  return {
    id: variantId(index),
    name: `Variant ${String(index)}`,
    allocation: 10_000,
    enabled: true,
    content: { html, css: '', layout: LAYOUT },
    ...changes,
  }
}

export function onlyVariant(html = '<p>Hello</p>'): Pick<Definition, 'variants'> {
  return { variants: [variantOf(1, html)] }
}

export function onlyHoldout(): Pick<Definition, 'variants'> {
  return { variants: [variantOf(1, '<p>Hello</p>', { allocation: 0 })] }
}

export function targetingOf(changes: Partial<Targeting> = {}): Targeting {
  return {
    platforms: ['web'],
    audience: 'all',
    segments: { include: [], includeMode: 'any', exclude: [] },
    pages: { include: [], exclude: [] },
    screens: { include: [], exclude: [] },
    ...changes,
  }
}
