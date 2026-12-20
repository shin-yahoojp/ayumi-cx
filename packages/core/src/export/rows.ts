import { z } from 'zod'
import { base64UrlEncode, utf8Encode } from '../conventions/index.js'
import { hmacSha256 } from '../crypto/index.js'
import {
  PROFILE_ID_PATTERN,
  storedCampaignEventSchema,
  storedDeviceSchema,
  storedPlatformSchema,
  eventSourceSchema,
  eventTypeSchema,
  customEventNameSchema,
  timestampSchema,
  storedUrlSchema,
  storedScreenNameSchema,
  storedPropertiesSchema,
  storedEventSchema,
  storedPageSchema,
  pushCampaignIdSchema,
} from '../model/index.js'
import type { StoredEvent } from '../model/index.js'

export const EXPORT_KEY_BYTES = 16
export const EXPORT_KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/
export const MAX_EXPORT_BUFFER_BYTES = 300_000

const EMPTY_BUFFER_BYTES = utf8Encode('{"rows":[]}').length
const exportKeySchema = z.string().regex(EXPORT_KEY_PATTERN)
const eventShape = storedEventSchema.shape
const campaignShape = storedCampaignEventSchema.shape
const deviceShape = storedDeviceSchema.shape

export const exportRowSchema = z.strictObject({
  event_key: exportKeySchema,
  type: eventTypeSchema,
  name: customEventNameSchema.optional(),
  occurred_at: timestampSchema,
  received_at: timestampSchema,
  subject_key: exportKeySchema,
  subject_kind: z.enum(['anonymous', 'identified']),
  device_key: exportKeySchema.optional(),
  session_key: exportKeySchema.optional(),
  platform: storedPlatformSchema,
  source: eventSourceSchema,
  page_url: storedUrlSchema.optional(),
  page_path: storedPageSchema.shape.path.optional(),
  referrer_origin: storedUrlSchema.optional(),
  screen_name: storedScreenNameSchema.optional(),
  dwell_ms: eventShape.dwellMs,
  max_scroll_percent: eventShape.maxScrollPercent,
  properties: storedPropertiesSchema.optional(),
  properties_dropped: z.literal(true).optional(),
  campaign_id: campaignShape.campaignId.optional(),
  campaign_arm: campaignShape.arm.optional(),
  campaign_revision: campaignShape.revision.optional(),
  campaign_label: campaignShape.label,
  campaign_dismiss_reason: campaignShape.reason,
  campaign_render_error: campaignShape.renderError,
  campaign_applied: z.boolean().optional(),
  push_campaign_id: pushCampaignIdSchema.optional(),
  push_applied: z.boolean().optional(),
  device_type: deviceShape.deviceType,
  locale: deviceShape.locale,
  timezone: deviceShape.timezone,
  app_version: deviceShape.appVersion,
  os_version: deviceShape.osVersion,
})
export type ExportRow = z.infer<typeof exportRowSchema>

type Keyed = (label: string, input: string) => Promise<string>

function keyedValues(key: CryptoKey): Keyed {
  const known = new Map<string, Promise<string>>()
  return (label, input) => {
    const text = `${label}\n${input}`
    let value = known.get(text)
    if (value === undefined) {
      value = hmacSha256(key, text).then((mac) => base64UrlEncode(mac.slice(0, EXPORT_KEY_BYTES)))
      known.set(text, value)
    }
    return value
  }
}

function originOf(url: string | undefined): string | undefined {
  if (url === undefined || !URL.canParse(url)) return undefined
  const origin = new URL(url).origin
  return origin === 'null' ? undefined : origin
}

function defined<T extends Record<string, unknown>>(fields: T): Partial<T> {
  const result: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(fields)) if (value !== undefined) result[name] = value
  return result as Partial<T>
}

async function rowOf(keyed: Keyed, partition: string, event: StoredEvent): Promise<ExportRow> {
  const visitorId = event.visitorId
  const sessionKey =
    visitorId === undefined || event.sessionId === undefined
      ? undefined
      : await keyed('s', `${visitorId}\n${event.sessionId}`)
  const properties = event.properties
  return {
    event_key: await keyed('e', `${partition}\n${event.id}`),
    type: event.type,
    ...defined({ name: event.name }),
    occurred_at: event.occurredAt,
    received_at: event.receivedAt,
    subject_key: await keyed('p', event.profileId),
    subject_kind: event.profileId.startsWith('u:') ? 'identified' : 'anonymous',
    ...defined({
      device_key: visitorId === undefined ? undefined : await keyed('v', visitorId),
      session_key: sessionKey,
    }),
    platform: event.platform,
    source: event.source,
    ...defined({
      page_url: event.page?.url,
      page_path: event.page?.path,
      referrer_origin: originOf(event.page?.referrer),
      screen_name: event.screen?.name,
      dwell_ms: event.dwellMs,
      max_scroll_percent: event.maxScrollPercent,
      properties: properties === undefined || Object.keys(properties).length === 0 ? undefined : properties,
      campaign_id: event.campaign?.campaignId,
      campaign_arm: event.campaign?.arm,
      campaign_revision: event.campaign?.revision,
      campaign_label: event.campaign?.label,
      campaign_dismiss_reason: event.campaign?.reason,
      campaign_render_error: event.campaign?.renderError,
      campaign_applied: event.campaign?.applied,
      push_campaign_id: event.push?.campaignId,
      push_applied: event.push?.applied,
      device_type: event.device?.deviceType,
      locale: event.device?.locale,
      timezone: event.device?.timezone,
      app_version: event.device?.appVersion,
      os_version: event.device?.osVersion,
    }),
  }
}

/** §11.7: the `subject_key` of a profile id, as rows and erasure entries carry it. */
export async function exportSubjectKey(key: CryptoKey, profileId: string): Promise<string> {
  if (typeof profileId !== 'string' || !PROFILE_ID_PATTERN.test(profileId)) {
    throw new TypeError('the subject must be a profile id')
  }
  return keyedValues(key)('p', profileId)
}

/** §11.7: the rows of the stored events of one partition; preview events give no row. */
export async function exportRows(
  key: CryptoKey,
  partition: string,
  events: readonly StoredEvent[],
): Promise<ExportRow[]> {
  if (typeof partition !== 'string' || !PROFILE_ID_PATTERN.test(partition)) {
    throw new TypeError('the partition must be a profile id')
  }
  const keyed = keyedValues(key)
  const rows: ExportRow[] = []
  for (const event of events) {
    if (event.preview === true) continue
    rows.push(await rowOf(keyed, partition, event))
  }
  return rows
}

function rowBytes(row: ExportRow): number {
  return utf8Encode(JSON.stringify(row)).length
}

function fitting(row: ExportRow, maxBytes: number): { row: ExportRow; bytes: number } {
  const bytes = rowBytes(row)
  if (EMPTY_BUFFER_BYTES + bytes <= maxBytes) return { row, bytes }
  const { properties: _dropped, ...rest } = row
  const smaller: ExportRow = { ...rest, properties_dropped: true }
  const smallerBytes = rowBytes(smaller)
  if (EMPTY_BUFFER_BYTES + smallerBytes > maxBytes) throw new TypeError('an export row does not fit a buffer')
  return { row: smaller, bytes: smallerBytes }
}

/** §11.7: the rows of the buffer documents, each document `{ rows }` within `maxBytes` once serialized. */
export function splitExportRows(
  rows: readonly ExportRow[],
  maxBytes: number = MAX_EXPORT_BUFFER_BYTES,
): ExportRow[][] {
  const parts: ExportRow[][] = []
  let current: ExportRow[] = []
  let size = EMPTY_BUFFER_BYTES
  for (const original of rows) {
    const { row, bytes } = fitting(original, maxBytes)
    const added = current.length === 0 ? bytes : bytes + 1
    if (current.length > 0 && size + added > maxBytes) {
      parts.push(current)
      current = []
      size = EMPTY_BUFFER_BYTES
    }
    size += current.length === 0 ? bytes : bytes + 1
    current.push(row)
  }
  if (current.length > 0) parts.push(current)
  return parts
}

/** §11.7: one line of an export file, with the properties as JSON text in `properties_json`. */
export function exportFileLine(row: ExportRow): string {
  const line: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(row)) {
    if (name === 'properties') line['properties_json'] = JSON.stringify(value)
    else line[name] = value
  }
  return `${JSON.stringify(line)}\n`
}
