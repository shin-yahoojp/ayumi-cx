import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_NAME_UNITS,
  base64Encode,
  inspectImage,
  isControlUnit,
  truncateUnits,
  type ImageProblem,
  type ImageUpload,
} from '@ayumi-cx/core'

export type PreparedImage = { ok: true; upload: ImageUpload } | { ok: false; problem: ImageProblem }

const FALLBACK_NAME = 'image'

export function imageName(fileName: string): string {
  const visible = Array.from(fileName)
    .filter((character) => !isControlUnit(character.charCodeAt(0)))
    .join('')
  const name = truncateUnits(visible.trim(), MAX_IMAGE_NAME_UNITS).trim()
  return name === '' ? FALLBACK_NAME : name
}

export async function prepareImage(file: File): Promise<PreparedImage> {
  if (file.size > MAX_IMAGE_BYTES) return { ok: false, problem: 'too_large' }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const inspection = inspectImage(bytes)
  if (!inspection.ok) return { ok: false, problem: inspection.problem }
  return { ok: true, upload: { name: imageName(file.name), data: base64Encode(bytes) } }
}
