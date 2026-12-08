import {
  StoreArgumentError,
  applyDeltas,
  isFieldName,
  parseData,
  serializeData,
} from '../kernel/ports/document-store.js'

export type Overlay = Readonly<Record<string, number>>

export interface OverlayStep {
  readonly field: string
  readonly delta: number
  readonly base: number
  readonly present: boolean
}

export function effectiveData(json: string, overlay: Overlay | null): Record<string, unknown> {
  const data = parseData(json)
  if (overlay === null) return data
  for (const [field, value] of Object.entries(overlay)) {
    if (isFieldName(field)) data[field] = value
  }
  return data
}

export function planOverlay(
  json: string,
  overlay: Overlay | null,
  changes: readonly [string, number][],
): OverlayStep[] {
  const data = parseData(json)
  return changes.map(([field, delta]) => {
    const present = overlay !== null && Object.hasOwn(overlay, field)
    const current: unknown = present ? overlay[field] : Object.hasOwn(data, field) ? data[field] : 0
    if (typeof current !== 'number') throw new StoreArgumentError('field_not_numeric')
    if (!Number.isFinite(current + delta)) throw new StoreArgumentError('delta')
    return { field, delta, base: present ? 0 : current, present }
  })
}

export function rewriteData(
  json: string,
  overlay: Overlay | null,
  changes: readonly [string, number][],
): string {
  const data = effectiveData(json, overlay)
  applyDeltas(data, changes)
  return serializeData(data)
}

export function createdData(changes: readonly [string, number][]): string {
  const data: Record<string, unknown> = {}
  applyDeltas(data, changes)
  return serializeData(data)
}
