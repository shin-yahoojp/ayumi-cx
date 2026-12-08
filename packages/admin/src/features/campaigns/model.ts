import {
  DEFAULT_PRIORITY,
  MAX_ALLOCATION,
  canonicalJson,
  campaignInputSchema,
  type Campaign,
  type CampaignInput,
  type Content,
  type Definition,
  type DefinitionInput,
  type Layout,
  type VariantInput,
} from '@ayumi-cx/core'

export interface CampaignDraft {
  name: string
  description: string
  definition: DefinitionInput
}

export interface DraftIssue {
  path: string
  code: string
  minimum?: number
  maximum?: number
  origin?: string
}

export const DEFAULT_LAYOUT: Layout = {
  position: 'center',
  backdrop: true,
  dismissOnBackdrop: true,
  closeButton: true,
}

export function defaultContent(): Content {
  return { html: '', css: '', layout: { ...DEFAULT_LAYOUT } }
}

export function newVariant(name: string, allocation: number): VariantInput {
  return { name, allocation, enabled: true, content: defaultContent() }
}

export function newDraft(variantName: string): CampaignDraft {
  return {
    name: '',
    description: '',
    definition: {
      priority: DEFAULT_PRIORITY,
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
      variants: [newVariant(variantName, 9000)],
    },
  }
}

export function draftFromCampaign(
  campaign: Pick<Campaign, 'name' | 'description' | 'definition'>,
): CampaignDraft {
  return {
    name: campaign.name,
    description: campaign.description ?? '',
    definition: structuredClone(campaign.definition),
  }
}

export function toCampaignInput(draft: CampaignDraft): CampaignInput {
  const description = draft.description.trim()
  return {
    name: draft.name.trim(),
    ...(description === '' ? {} : { description }),
    definition: draft.definition,
  }
}

export function validateDraft(draft: CampaignDraft): DraftIssue[] {
  const result = campaignInputSchema.safeParse(toCampaignInput(draft))
  if (result.success) return []
  return result.error.issues.map((issue) => {
    const described: DraftIssue = { path: issue.path.map(String).join('.'), code: issue.code }
    if (issue.code === 'too_small') {
      described.minimum = Number(issue.minimum)
      described.origin = issue.origin
    }
    if (issue.code === 'too_big') {
      described.maximum = Number(issue.maximum)
      described.origin = issue.origin
    }
    return described
  })
}

function canonicalOrNull(value: unknown): string | null {
  try {
    return canonicalJson(value)
  } catch {
    return null
  }
}

export function sameDraft(a: CampaignDraft, b: CampaignDraft): boolean {
  const left = canonicalOrNull(toCampaignInput(a))
  return left !== null && left === canonicalOrNull(toCampaignInput(b))
}

export function allocationTotal(variants: readonly { allocation: number }[]): number {
  return variants.reduce(
    (sum, variant) => sum + (Number.isFinite(variant.allocation) ? variant.allocation : 0),
    0,
  )
}

export function holdoutOf(variants: readonly { allocation: number }[]): number {
  return Math.max(0, MAX_ALLOCATION - allocationTotal(variants))
}

export function maxAllocationFor(variants: readonly { allocation: number }[], index: number): number {
  const others = allocationTotal(variants.filter((_, position) => position !== index))
  return Math.max(0, MAX_ALLOCATION - others)
}

export function clampAllocation(
  variants: readonly { allocation: number }[],
  index: number,
  value: number,
): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(Math.max(0, Math.round(value)), maxAllocationFor(variants, index))
}

const PERCENT_PATTERN = /^\d{1,3}(?:[.,]\d{1,2})?$/

export function percentToBasisPoints(text: string): number | null {
  const trimmed = text.trim()
  if (!PERCENT_PATTERN.test(trimmed)) return null
  const value = Math.round(Number(trimmed.replace(',', '.')) * 100)
  return value > MAX_ALLOCATION ? null : value
}

export function basisPointsToPercentText(basisPoints: number): string {
  const whole = Math.floor(basisPoints / 100)
  const fraction = basisPoints % 100
  if (fraction === 0) return String(whole)
  return `${whole}.${String(fraction).padStart(2, '0').replace(/0$/, '')}`
}

export function withLayout(layout: Layout, change: Partial<Layout>): Layout {
  const next = { ...layout, ...change }
  if (!next.backdrop) return { ...next, dismissOnBackdrop: false }
  return next
}

export function isDefaultLayout(layout: Layout): boolean {
  return (
    layout.position === DEFAULT_LAYOUT.position &&
    layout.backdrop === DEFAULT_LAYOUT.backdrop &&
    layout.dismissOnBackdrop === DEFAULT_LAYOUT.dismissOnBackdrop &&
    layout.closeButton === DEFAULT_LAYOUT.closeButton
  )
}

export function hasFrameExit(layout: Layout): boolean {
  return !layout.backdrop || layout.closeButton || layout.dismissOnBackdrop
}

export const DEFINITION_SECTIONS = ['basics', 'audience', 'trigger', 'schedule', 'variants', 'goal'] as const
export type DefinitionSection = (typeof DEFINITION_SECTIONS)[number]

function sectionValue(definition: DefinitionInput | Definition, section: DefinitionSection): unknown {
  switch (section) {
    case 'basics':
      return { priority: definition.priority, coexistence: definition.coexistence }
    case 'audience':
      return definition.targeting
    case 'trigger':
      return { trigger: definition.trigger, frequency: definition.frequency }
    case 'schedule':
      return definition.schedule
    case 'variants':
      return definition.variants
    case 'goal':
      return definition.goal ?? null
  }
}

export function changedSections(
  working: DefinitionInput | Definition,
  live: DefinitionInput | Definition,
): Set<DefinitionSection> {
  const changed = new Set<DefinitionSection>()
  for (const section of DEFINITION_SECTIONS) {
    const left = canonicalOrNull(sectionValue(working, section))
    if (left === null || left !== canonicalOrNull(sectionValue(live, section))) {
      changed.add(section)
    }
  }
  return changed
}

export function sectionOfPath(path: string): DefinitionSection | 'name' | null {
  if (path === 'name' || path === 'description') return 'name'
  if (!path.startsWith('definition.')) return null
  const field = path.split('.')[1] ?? ''
  if (field === 'priority' || field === 'coexistence') return 'basics'
  if (field === 'targeting') return 'audience'
  if (field === 'trigger' || field === 'frequency') return 'trigger'
  if (field === 'schedule') return 'schedule'
  if (field === 'variants') return 'variants'
  if (field === 'goal') return 'goal'
  return null
}

export function isDefinitionEditable(status: Campaign['status']): boolean {
  return status === 'draft' || status === 'paused'
}

export function areBasicsEditable(status: Campaign['status']): boolean {
  return status !== 'archived'
}
