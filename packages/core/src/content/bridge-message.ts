import { MAX_CLICK_LABEL_UNITS } from '../model/limits.js'
import { type BridgeMessage, MAX_BRIDGE_COORDINATE, MAX_BRIDGE_MESSAGE_UNITS } from '../model/primitives.js'

function own(record: object, key: string): unknown {
  return Object.hasOwn(record, key) ? (record as Record<string, unknown>)[key] : undefined
}

function coordinate(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_BRIDGE_COORDINATE)
    return null
  return value
}

function readyMessage(record: object): BridgeMessage | null {
  const x = coordinate(own(record, 'x'))
  const y = coordinate(own(record, 'y'))
  const width = coordinate(own(record, 'width'))
  const height = coordinate(own(record, 'height'))
  if (x === null || y === null || width === null || height === null) return null
  return { type: 'ready', x, y, width, height }
}

function clickMessage(record: object, linkCount: number): BridgeMessage | null {
  const label = own(record, 'label') ?? null
  if (label !== null && (typeof label !== 'string' || label.length > MAX_CLICK_LABEL_UNITS)) return null
  const link = own(record, 'link') ?? null
  if (link === null) return { type: 'click', label, link: null }
  if (typeof link !== 'number' || !Number.isInteger(link) || link < 0 || link >= linkCount) return null
  return { type: 'click', label, link }
}

export function validateBridgeMessage(json: string, linkCount: number): BridgeMessage | null {
  if (typeof json !== 'string' || json.length > MAX_BRIDGE_MESSAGE_UNITS) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const type = own(parsed, 'type')
  if (type === 'dismiss') return { type: 'dismiss' }
  if (type === 'ready') return readyMessage(parsed)
  if (type === 'click') return clickMessage(parsed, Number.isInteger(linkCount) ? linkCount : 0)
  return null
}
