import { applyEvents, formatTimestamp } from '@ayumi-cx/core'
import type { LogFields, LogLevel, Logger } from '../../src/kernel/ports/logger.js'
import type {
  Campaign,
  Content,
  Definition,
  LiveInfo,
  Profile,
  StoredEvent,
  TransitionEffect,
} from '@ayumi-cx/core'

export const TIMEZONE = 'UTC'

export function visitorId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
}

export function eventId(index: number): string {
  return `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`
}

export function userKey(letter: string): string {
  return `k1.${letter.repeat(43)}`
}

export function ulidOf(index: number): string {
  return `01${String(index).padStart(24, '0')}`
}

export function campaignId(index: number): string {
  return `cmp_${ulidOf(index)}`
}

export function variantId(index: number): string {
  return `var_${ulidOf(index)}`
}

export function segmentId(index: number): string {
  return `seg_${ulidOf(index)}`
}

export function operatorId(index: number): string {
  return `opr_${ulidOf(index)}`
}

export function sessionId(index: number): string {
  return `ses_${ulidOf(index)}`
}

export function hex(letter: string): string {
  return letter.repeat(64)
}

export function profileOf(profileId: string, nowMs: number, changes: Partial<Profile> = {}): Profile {
  const empty = applyEvents(null, [], {
    profileId,
    now: nowMs,
    timezone: TIMEZONE,
    live: [],
    registeredEventNames: new Set<string>(),
  }).profile
  return { ...empty, ...changes }
}

export function storedEvent(index: number, atMs: number, changes: Partial<StoredEvent> = {}): StoredEvent {
  const at = formatTimestamp(atMs)
  return {
    id: eventId(index),
    type: 'custom',
    name: 'signup',
    timestamp: at,
    occurredAt: at,
    receivedAt: at,
    profileId: `v:${visitorId(1)}`,
    visitorId: visitorId(1),
    platform: 'web',
    source: 'client',
    ...changes,
  }
}

export function contentOf(html: string, css = 'p{color:#123456}'): Content {
  return {
    html,
    css,
    layout: { position: 'bottom-right', backdrop: false, dismissOnBackdrop: false, closeButton: true },
  }
}

export function definitionOf(changes: Partial<Definition> = {}): Definition {
  return {
    priority: 500,
    coexistence: 'exclusive',
    targeting: {
      platforms: ['web'],
      audience: 'all',
      segments: { include: [], includeMode: 'any', exclude: [] },
      pages: { include: [], exclude: [] },
      screens: { include: [], exclude: [] },
    },
    schedule: {},
    trigger: { type: 'immediate' },
    frequency: { stopAfterConversion: true },
    variants: [
      { id: variantId(1), name: 'First', allocation: 4000, enabled: true, content: contentOf('<p>One</p>') },
      { id: variantId(2), name: 'Second', allocation: 4000, enabled: true, content: contentOf('<p>Two</p>') },
    ],
    ...changes,
  }
}

export function campaignOf(index: number, changes: Partial<Campaign> = {}): Campaign {
  return {
    id: campaignId(index),
    name: `Campaign ${String(index)}`,
    status: 'draft',
    definition: definitionOf(),
    definitionHash: hex('1'),
    revisions: [],
    editors: [],
    sanitizer: { policyVersion: 1, configHash: hex('c') },
    warnings: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    createdBy: operatorId(1),
    updatedBy: operatorId(1),
    version: 0,
    ...changes,
  }
}

export const LIVE_INFO: LiveInfo = {
  definitionHash: hex('1'),
  experimentRevision: 1,
  publishedAt: '2026-12-01T00:00:00.000Z',
  publishedBy: operatorId(1),
}

export const PUBLISH_EFFECTS: TransitionEffect[] = [
  { type: 'store_live_snapshot' },
  { type: 'set_live_status', status: 'published' },
  { type: 'invalidate_decision_cache' },
]

export const PAUSE_EFFECTS: TransitionEffect[] = [
  { type: 'set_live_status', status: 'paused' },
  { type: 'invalidate_decision_cache' },
]

export const ARCHIVE_LIVE_EFFECTS: TransitionEffect[] = [
  { type: 'remove_live_entry' },
  { type: 'invalidate_decision_cache' },
  { type: 'move_to_archive' },
]

export function published(campaign: Campaign): Campaign {
  return {
    ...campaign,
    status: 'published',
    live: LIVE_INFO,
    revisions: [
      {
        revision: 1,
        startedAt: LIVE_INFO.publishedAt,
        arms: campaign.definition.variants.map((variant) => ({
          id: variant.id,
          name: variant.name,
          allocation: variant.allocation,
          enabled: variant.enabled,
        })),
        holdout: 2000,
      },
    ],
  }
}

export interface RecordedLog {
  readonly level: LogLevel
  readonly event: string
  readonly fields: LogFields
}

export interface RecordingLogger extends Logger {
  readonly records: RecordedLog[]
}

export function createRecordingLogger(): RecordingLogger {
  const records: RecordedLog[] = []
  const write =
    (level: LogLevel) =>
    (event: string, fields: LogFields = {}): void => {
      records.push({ level, event, fields })
    }
  const logger: RecordingLogger = {
    records,
    debug: write('debug'),
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    child: () => logger,
  }
  return logger
}
