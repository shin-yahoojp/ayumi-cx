import { describe, expect, it } from 'vitest'
import { createFormatters } from '../../src/i18n/index.js'
import { campaignMessages } from '../../src/features/campaigns/messages.js'
import { draftFromCampaign, newDraft, type DefinitionSection } from '../../src/features/campaigns/model.js'
import {
  changedCount,
  describeSections,
  sectionsWithBlockingIssues,
  type SectionContext,
} from '../../src/features/campaigns/section-summary.js'
import { makeCampaign } from './fixtures.js'

const m = campaignMessages.en
const format = createFormatters('en', 'UTC')

function context(overrides: Partial<SectionContext> = {}): SectionContext {
  const draft = draftFromCampaign(makeCampaign())
  return { draft, baseline: draft, issues: new Map(), differsFromLive: null, m, format, ...overrides }
}

function rowOf(rows: ReturnType<typeof describeSections>, section: DefinitionSection) {
  const row = rows.find((candidate) => candidate.section === section)
  if (!row) throw new Error(`no row for ${section}`)
  return row
}

describe('Section summaries', () => {
  it('summarizes each section from the draft', () => {
    const rows = describeSections(context())
    expect(rows.map((row) => row.section)).toEqual([
      'basics',
      'audience',
      'trigger',
      'schedule',
      'variants',
      'goal',
    ])
    expect(rowOf(rows, 'basics').summary).toBe('Priority 500 · Exclusive')
    expect(rowOf(rows, 'audience').summary).toBe('Web · Everyone')
    expect(rowOf(rows, 'trigger').summary).toBe('Immediately')
    expect(rowOf(rows, 'schedule').summary).toBe('No time limit')
    expect(rowOf(rows, 'variants').summary).toBe('Variants 1 · Holdout 10 %')
  })

  it('names the event of an event trigger, an end date and a goal', () => {
    const base = makeCampaign()
    const draft = draftFromCampaign(
      makeCampaign({
        definition: {
          ...base.definition,
          trigger: { type: 'event', name: 'purchase' },
          schedule: { endAt: '2026-12-31T00:00:00.000Z' },
          goal: { event: { type: 'custom', name: 'signup' }, window: '7d' },
        },
      }),
    )
    const rows = describeSections(context({ draft, baseline: draft }))
    expect(rowOf(rows, 'trigger').summary).toBe('On an event · purchase')
    expect(rowOf(rows, 'schedule').summary).toMatch(/^Until /)
    expect(rowOf(rows, 'goal')).toMatchObject({ mark: 'done', summary: 'signup', note: null })
  })

  it('names a built-in goal event in Japanese and keeps the internal name in English', () => {
    const base = makeCampaign()
    const draft = draftFromCampaign(
      makeCampaign({
        definition: { ...base.definition, goal: { event: { type: 'page_view' }, window: '1d' } },
      }),
    )
    const english = describeSections(context({ draft, baseline: draft }))
    expect(rowOf(english, 'goal').summary).toBe('page_view')
    const japanese = describeSections(
      context({ draft, baseline: draft, m: campaignMessages.ja, format: createFormatters('ja', 'UTC') }),
    )
    expect(rowOf(japanese, 'goal').summary).toBe('ページの表示')
  })

  it('marks the optional goal as not set and a missing name as required', () => {
    const rows = describeSections(context({ draft: newDraft('A'), baseline: newDraft('A') }))
    expect(rowOf(rows, 'goal')).toMatchObject({ mark: 'unset', note: 'unsetOptional' })
    expect(rowOf(rows, 'basics')).toMatchObject({ mark: 'unset', note: 'unset' })
    expect([...sectionsWithBlockingIssues(newDraft('A'))]).toEqual(['basics'])
  })

  it('reports problems before anything else and counts the changes against the baseline', () => {
    const baseline = draftFromCampaign(makeCampaign())
    const draft = structuredClone(baseline)
    draft.name = 'Renamed'
    draft.definition.priority = 900
    const issues = new Map([['definition.priority', 'At most 1000.']])
    const rows = describeSections(context({ draft, baseline, issues }))
    expect(rowOf(rows, 'basics')).toMatchObject({ mark: 'error', note: 'problems', noteText: '1 problems' })
    expect(changedCount(draft, baseline)).toBe(1)
    expect(changedCount(baseline, baseline)).toBe(0)
  })

  it('marks sections that differ from the live version', () => {
    const rows = describeSections(context({ differsFromLive: new Set<DefinitionSection>(['variants']) }))
    expect(rowOf(rows, 'variants')).toMatchObject({ mark: 'done', note: 'differs' })
  })
})
