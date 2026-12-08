import {
  campaignSchema,
  campaignSummarySchema,
  type Campaign,
  type CampaignSummary,
  type SanitizationReport,
} from '@ayumi-cx/core'
import { OTHER_OPERATOR_ID, TEST_OPERATOR_ID, json, type FakeApi } from '../support/index.js'

export const CAMPAIGN_ID = 'cmp_01j9k2m3n4p5q6r7s8t9v0w1a1'
export const VARIANT_A = 'var_01j9k2m3n4p5q6r7s8t9v0w1b1'
export const VARIANT_B = 'var_01j9k2m3n4p5q6r7s8t9v0w1b2'
export const SEGMENT_ID = 'seg_01j9k2m3n4p5q6r7s8t9v0w1c1'
export const HASH = 'a'.repeat(64)

export function campaignIdOf(index: number): string {
  return `cmp_01j9k2m3n4p5q6r7s8t9v0w1${String(index).padStart(2, '0')}`
}

type CampaignOverrides = Partial<Omit<Campaign, 'definition'>> & {
  definition?: Partial<Campaign['definition']>
}

export function makeCampaign(overrides: CampaignOverrides = {}): Campaign {
  const status = overrides.status ?? 'draft'
  const hasLive = status === 'published' || status === 'paused' || overrides.live !== undefined
  const { definition, ...rest } = overrides
  return campaignSchema.parse({
    id: CAMPAIGN_ID,
    name: 'Spring welcome',
    description: 'Greets new visitors.',
    status,
    definition: {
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
        {
          id: VARIANT_A,
          name: 'Variant A',
          allocation: 9000,
          enabled: true,
          content: {
            html: '<p>Hello {{ profile.first_name | default: "friend" }}</p>',
            css: 'p { color: teal; }',
            layout: { position: 'center', backdrop: true, dismissOnBackdrop: true, closeButton: true },
          },
        },
      ],
      ...definition,
    },
    definitionHash: HASH,
    ...(hasLive
      ? {
          live: {
            definitionHash: HASH,
            experimentRevision: 1,
            publishedAt: '2026-11-20T00:00:00.000Z',
            publishedBy: OTHER_OPERATOR_ID,
          },
        }
      : {}),
    revisions: [],
    editors: status === 'draft' ? [TEST_OPERATOR_ID] : [],
    sanitizer: { policyVersion: 1, configHash: 'c'.repeat(64) },
    warnings: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-30T00:00:00.000Z',
    createdBy: TEST_OPERATOR_ID,
    updatedBy: TEST_OPERATOR_ID,
    version: 3,
    ...rest,
  })
}

export function makeSummary(index: number, overrides: Partial<CampaignSummary> = {}): CampaignSummary {
  return campaignSummarySchema.parse({
    id: campaignIdOf(index),
    name: `Campaign ${index}`,
    status: index % 2 === 0 ? 'published' : 'draft',
    priority: 500,
    platforms: ['web', 'ios'],
    triggerType: 'immediate',
    variantCount: 1,
    holdout: 1000,
    position: 'center',
    hasUnpublishedChanges: false,
    updatedAt: '2026-11-30T03:00:00.000Z',
    updatedBy: TEST_OPERATOR_ID,
    version: 1,
    ...overrides,
  })
}

export function writeResponse(campaign: Campaign, sanitization: SanitizationReport[] = []) {
  return { campaign, sanitization }
}

const SEGMENT = {
  id: SEGMENT_ID,
  name: 'Returning buyers',
  rule: { kind: 'group', op: 'and', children: [] },
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  createdBy: 'opr_01j9k2m3n4p5q6r7s8t9v0w1x2',
  updatedBy: 'opr_01j9k2m3n4p5q6r7s8t9v0w1x2',
  version: 1,
}

export function stubReferences(api: FakeApi) {
  api.on('GET', '/segments', json({ items: [SEGMENT], nextCursor: null }))
  api.on('GET', '/event-names', json({ items: [] }))
}

export interface SectionScroll {
  id: string
  visible: boolean
}

export function watchSectionScrolls(): SectionScroll[] {
  const anchors = Array.from(document.querySelectorAll<HTMLElement>('[id^="section-"]'))
  const pane = anchors[0]?.closest('form')?.parentElement
  if (!pane) throw new Error('no editing pane')
  pane.style.overflowY = 'auto'
  Object.defineProperty(pane, 'scrollHeight', { configurable: true, value: 100_000 })
  Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 800 })
  anchors.forEach((anchor, index) => {
    anchor.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 0, y: (index + 1) * 1000, width: 600, height: 400 })
  })
  const scrolled: SectionScroll[] = []
  pane.scrollTo = ((options: ScrollToOptions) => {
    const index = Math.round((options.top ?? 0) / 1000) - 1
    scrolled.push({ id: anchors[index]?.id ?? '', visible: pane.closest('[hidden]') === null })
  }) as typeof pane.scrollTo
  return scrolled
}
