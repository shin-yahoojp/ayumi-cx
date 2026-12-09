import { isControlUnit, type Image } from '@ayumi-cx/core'

export const MAX_ALT_UNITS = 200

export type AltProblem = 'too_long' | 'placeholder' | 'control'

const ATTRIBUTE_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '"': '&quot;',
  '<': '&lt;',
  '>': '&gt;',
}

function escapeAttribute(value: string): string {
  return value.replace(/[&"<>]/g, (character) => ATTRIBUTE_ESCAPES[character] ?? character)
}

export function altProblem(alt: string): AltProblem | null {
  if (alt.length > MAX_ALT_UNITS) return 'too_long'
  if (alt.includes('{{')) return 'placeholder'
  if (Array.from(alt).some((character) => isControlUnit(character.charCodeAt(0)))) return 'control'
  return null
}

export function imageSnippet(image: Pick<Image, 'url' | 'width' | 'height'>, alt: string): string {
  return `<img src="${escapeAttribute(image.url)}" alt="${escapeAttribute(alt.trim())}" width="${String(image.width)}" height="${String(image.height)}" style="max-width:100%;height:auto">`
}
