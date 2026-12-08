import type { Goal } from '@ayumi-cx/core'
import { interpolate, type Formatters } from '../../i18n/index.js'
import { countIssues, type CampaignText, type IssueMap } from './issues.js'
import {
  DEFINITION_SECTIONS,
  basisPointsToPercentText,
  changedSections,
  holdoutOf,
  sectionOfPath,
  validateDraft,
  type CampaignDraft,
  type DefinitionSection,
} from './model.js'

export type SectionMark = 'done' | 'unset' | 'error'
export type SectionNote = 'problems' | 'differs' | 'changed' | 'unset' | 'unsetOptional' | null

export interface SectionRow {
  section: DefinitionSection
  mark: SectionMark
  note: SectionNote
  noteText: string | null
  summary: string
}

export interface SectionContext {
  draft: CampaignDraft
  baseline: CampaignDraft
  issues: IssueMap
  differsFromLive: ReadonlySet<DefinitionSection> | null
  m: CampaignText
  format: Pick<Formatters, 'dateTime'>
}

function pair(m: CampaignText, first: string, second: string): string {
  return interpolate(m.summaryPair, { first, second })
}

function triggerSummary(draft: CampaignDraft, m: CampaignText): string {
  const trigger = draft.definition.trigger
  const label = m[`trigger_${trigger.type}`]
  if (trigger.type === 'dwell') return pair(m, label, `${trigger.seconds} s`)
  if (trigger.type === 'scroll') return pair(m, label, `${trigger.percent} %`)
  if (trigger.type === 'event') return pair(m, label, trigger.name)
  return label
}

function scheduleSummary(draft: CampaignDraft, ctx: SectionContext): string {
  const { startAt, endAt, weekly } = draft.definition.schedule
  const parts: string[] = []
  if (startAt) parts.push(interpolate(ctx.m.summaryFrom, { date: ctx.format.dateTime(startAt) }))
  if (endAt) parts.push(interpolate(ctx.m.summaryUntil, { date: ctx.format.dateTime(endAt) }))
  if (weekly) parts.push(ctx.m.summaryWeekly)
  if (parts.length === 0) return ctx.m.summaryNoSchedule
  return parts.join(' ・ ')
}

function variantsSummary(draft: CampaignDraft, m: CampaignText): string {
  const variants = draft.definition.variants
  const holdout = holdoutOf(variants)
  const holdoutText =
    holdout === 0
      ? m.summaryNoHoldout
      : interpolate(m.summaryHoldout, { percent: basisPointsToPercentText(holdout) })
  return pair(m, interpolate(m.summaryVariants, { count: variants.length }), holdoutText)
}

function goalSummary(event: Goal['event'], m: CampaignText): string {
  if (event.name !== undefined) return event.name
  return event.type === 'custom' ? event.type : m[`eventType_${event.type}`]
}

export function summaryOf(section: DefinitionSection, ctx: SectionContext): string {
  const { draft, m } = ctx
  const { definition } = draft
  switch (section) {
    case 'basics':
      return pair(
        m,
        interpolate(m.summaryPriority, { priority: definition.priority }),
        m[`coexistence_${definition.coexistence}`],
      )
    case 'audience':
      return pair(
        m,
        definition.targeting.platforms.map((platform) => m[`platform_${platform}`]).join(', '),
        m[`audience_${definition.targeting.audience}`],
      )
    case 'trigger':
      return triggerSummary(draft, m)
    case 'schedule':
      return scheduleSummary(draft, ctx)
    case 'variants':
      return variantsSummary(draft, m)
    case 'goal':
      return definition.goal ? goalSummary(definition.goal.event, m) : ''
  }
}

export function sectionsWithBlockingIssues(draft: CampaignDraft): ReadonlySet<DefinitionSection> {
  const found = new Set<DefinitionSection>()
  for (const issue of validateDraft(draft)) {
    const section = sectionOfPath(issue.path)
    if (section === 'name') found.add('basics')
    else if (section !== null) found.add(section)
  }
  return found
}

function changedFromBaseline(draft: CampaignDraft, baseline: CampaignDraft): Set<DefinitionSection> {
  const changed = changedSections(draft.definition, baseline.definition)
  if (draft.name !== baseline.name || draft.description !== baseline.description) changed.add('basics')
  return changed
}

function markAndNote(
  section: DefinitionSection,
  ctx: SectionContext,
  blocking: ReadonlySet<DefinitionSection>,
  changed: ReadonlySet<DefinitionSection>,
): Pick<SectionRow, 'mark' | 'note' | 'noteText'> {
  const problems = countIssues(ctx.issues, section)
  if (problems > 0) {
    return {
      mark: 'error',
      note: 'problems',
      noteText: interpolate(ctx.m.errorsInSection, { count: problems }),
    }
  }
  if (blocking.has(section)) return { mark: 'unset', note: 'unset', noteText: ctx.m.navUnset }
  if (section === 'goal' && !ctx.draft.definition.goal) {
    return { mark: 'unset', note: 'unsetOptional', noteText: ctx.m.navUnsetOptional }
  }
  if (ctx.differsFromLive?.has(section)) {
    return { mark: 'done', note: 'differs', noteText: ctx.m.navDiffersFromLive }
  }
  if (changed.has(section)) return { mark: 'done', note: 'changed', noteText: ctx.m.navChanged }
  return { mark: 'done', note: null, noteText: null }
}

export function describeSections(ctx: SectionContext): SectionRow[] {
  const blocking = sectionsWithBlockingIssues(ctx.draft)
  const changed = changedFromBaseline(ctx.draft, ctx.baseline)
  return DEFINITION_SECTIONS.map((section) => ({
    section,
    summary: summaryOf(section, ctx),
    ...markAndNote(section, ctx, blocking, changed),
  }))
}

export function changedCount(draft: CampaignDraft, baseline: CampaignDraft): number {
  return changedFromBaseline(draft, baseline).size
}
