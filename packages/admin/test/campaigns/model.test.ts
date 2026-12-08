import { describe, expect, it } from 'vitest'
import {
  lifecycleOffers,
  isSoloApproval,
  type LifecycleInput,
} from '../../src/features/campaigns/lifecycle.js'
import {
  allocationTotal,
  basisPointsToPercentText,
  changedSections,
  clampAllocation,
  draftFromCampaign,
  hasFrameExit,
  holdoutOf,
  maxAllocationFor,
  newDraft,
  newVariant,
  percentToBasisPoints,
  sameDraft,
  sectionOfPath,
  toCampaignInput,
  validateDraft,
  withLayout,
} from '../../src/features/campaigns/model.js'
import { timestampToZonedInput, zonedInputToTimestamp } from '../../src/features/campaigns/zoned-time.js'
import { TEST_OPERATOR_ID, OTHER_OPERATOR_ID } from '../support/index.js'
import { makeCampaign } from './fixtures.js'
import { permissionsOf, type Permission, type Role } from '@ayumi-cx/core'

function issuePaths(draft: ReturnType<typeof newDraft>): string[] {
  return validateDraft(draft).map((issue) => issue.path)
}

function namedDraft() {
  const draft = newDraft('Variant A')
  draft.name = 'Spring welcome'
  return draft
}

describe('allocation arithmetic', () => {
  it('computes the holdout as the remainder of 10000 basis points', () => {
    expect(holdoutOf([{ allocation: 9000 }])).toBe(1000)
    expect(holdoutOf([{ allocation: 5000 }, { allocation: 5000 }])).toBe(0)
    expect(holdoutOf([])).toBe(10000)
    expect(holdoutOf([{ allocation: 6000 }, { allocation: 6000 }])).toBe(0)
    expect(allocationTotal([{ allocation: Number.NaN }, { allocation: 100 }])).toBe(100)
  })

  it('never lets one variant push the total above 100 %', () => {
    const variants = [{ allocation: 4000 }, { allocation: 3500 }, { allocation: 0 }]
    expect(maxAllocationFor(variants, 2)).toBe(2500)
    expect(clampAllocation(variants, 2, 9000)).toBe(2500)
    expect(clampAllocation(variants, 2, -5)).toBe(0)
    expect(clampAllocation(variants, 0, 6500)).toBe(6500)
    expect(clampAllocation(variants, 0, Number.NaN)).toBe(0)
    expect(clampAllocation(variants, 1, 12.6)).toBe(13)
  })

  it('converts percentages to basis points and back', () => {
    expect(percentToBasisPoints('12.5')).toBe(1250)
    expect(percentToBasisPoints('12,34')).toBe(1234)
    expect(percentToBasisPoints('100')).toBe(10000)
    expect(percentToBasisPoints('0')).toBe(0)
    expect(percentToBasisPoints('100.01')).toBeNull()
    expect(percentToBasisPoints('1.234')).toBeNull()
    expect(percentToBasisPoints('-1')).toBeNull()
    expect(percentToBasisPoints('1e3')).toBeNull()
    expect(percentToBasisPoints('')).toBeNull()
    expect(basisPointsToPercentText(1250)).toBe('12.5')
    expect(basisPointsToPercentText(1234)).toBe('12.34')
    expect(basisPointsToPercentText(10000)).toBe('100')
    expect(basisPointsToPercentText(5)).toBe('0.05')
  })
})

describe('layout rules', () => {
  it('keeps a frame-owned exit for modal messages', () => {
    expect(
      hasFrameExit({ position: 'center', backdrop: true, closeButton: false, dismissOnBackdrop: false }),
    ).toBe(false)
    expect(
      hasFrameExit({ position: 'top', backdrop: false, closeButton: false, dismissOnBackdrop: false }),
    ).toBe(true)
    const nonModal = withLayout(
      { position: 'center', backdrop: true, closeButton: true, dismissOnBackdrop: true },
      { backdrop: false },
    )
    expect(nonModal.dismissOnBackdrop).toBe(false)
  })
})

describe('draft validation against the Core schema bounds', () => {
  it('accepts the default draft once it has a name', () => {
    expect(validateDraft(namedDraft())).toEqual([])
  })

  it('requires a name of 1 to 120 characters and a description of at most 500', () => {
    const draft = namedDraft()
    draft.name = '   '
    expect(issuePaths(draft)).toContain('name')
    draft.name = 'x'.repeat(121)
    expect(validateDraft(draft)).toContainEqual(
      expect.objectContaining({ path: 'name', code: 'too_big', maximum: 120 }),
    )
    draft.name = 'ok'
    draft.description = 'd'.repeat(501)
    expect(issuePaths(draft)).toContain('description')
  })

  it('checks priority, platforms and location rule bounds', () => {
    const draft = namedDraft()
    draft.definition.priority = 1001
    draft.definition.targeting.platforms = []
    draft.definition.targeting.pages.include = Array.from({ length: 21 }, () => ({
      field: 'path' as const,
      operator: 'equals' as const,
      value: '/a',
    }))
    draft.definition.targeting.screens.exclude = [{ field: 'screen', operator: 'equals', value: '' }]
    const paths = issuePaths(draft)
    expect(paths).toContain('definition.priority')
    expect(paths).toContain('definition.targeting.platforms')
    expect(paths).toContain('definition.targeting.pages.include')
    expect(paths).toContain('definition.targeting.screens.exclude.0.value')
  })

  it('checks trigger, frequency and goal bounds', () => {
    const draft = namedDraft()
    draft.definition.trigger = { type: 'dwell', seconds: 3601 }
    draft.definition.frequency = {
      stopAfterConversion: true,
      maxImpressionsPerDay: 101,
      minIntervalSeconds: 0,
    }
    draft.definition.goal = { event: { type: 'custom' }, window: '7d' }
    const paths = issuePaths(draft)
    expect(paths).toContain('definition.trigger.seconds')
    expect(paths).toContain('definition.frequency.maxImpressionsPerDay')
    expect(paths).toContain('definition.frequency.minIntervalSeconds')
    expect(paths).toContain('definition.goal.event.name')
    draft.definition.trigger = {
      type: 'event',
      name: 'signup',
      conditions: Array.from({ length: 6 }, () => ({ property: 'plan', operator: 'exists' as const })),
    }
    expect(issuePaths(draft)).toContain('definition.trigger.conditions')
  })

  it('checks schedule order and weekly windows', () => {
    const draft = namedDraft()
    draft.definition.schedule = {
      startAt: '2026-12-10T00:00:00.000Z',
      endAt: '2026-12-01T00:00:00.000Z',
      weekly: { timezone: 'Asia/Tokyo', windows: [{ days: [1], start: '18:00', end: '09:00' }] },
    }
    const paths = issuePaths(draft)
    expect(paths).toContain('definition.schedule.endAt')
    expect(paths).toContain('definition.schedule.weekly.windows.0.end')
    draft.definition.schedule = {
      weekly: { timezone: 'Asia/Tokyo', windows: [{ days: [0, 6], start: '20:00', end: '24:00' }] },
    }
    expect(issuePaths(draft)).toEqual([])
  })

  it('checks variants: count, name length, allocation sum and modal exit', () => {
    const draft = namedDraft()
    draft.definition.variants = [newVariant('A', 6000), newVariant('B'.repeat(61), 6000)]
    const first = draft.definition.variants[0]
    if (!first) throw new Error('variant missing')
    first.content.layout = {
      position: 'center',
      backdrop: true,
      closeButton: false,
      dismissOnBackdrop: false,
    }
    const paths = issuePaths(draft)
    expect(paths).toContain('definition.variants')
    expect(paths).toContain('definition.variants.1.name')
    expect(paths).toContain('definition.variants.0.content.layout.closeButton')
    draft.definition.variants = Array.from({ length: 6 }, (_, index) => newVariant(`V${index}`, 100))
    expect(issuePaths(draft)).toContain('definition.variants')
    draft.definition.variants = []
    expect(issuePaths(draft)).toContain('definition.variants')
  })

  it('maps issue paths to editor sections', () => {
    expect(sectionOfPath('name')).toBe('name')
    expect(sectionOfPath('definition.priority')).toBe('basics')
    expect(sectionOfPath('definition.targeting.rule.children.0')).toBe('audience')
    expect(sectionOfPath('definition.frequency.maxImpressionsTotal')).toBe('trigger')
    expect(sectionOfPath('definition.schedule.weekly')).toBe('schedule')
    expect(sectionOfPath('definition.variants.0.content.html')).toBe('variants')
    expect(sectionOfPath('definition.goal.window')).toBe('goal')
    expect(sectionOfPath('other')).toBeNull()
  })

  it('omits an empty description and trims the name', () => {
    const draft = namedDraft()
    draft.name = '  Spaced  '
    draft.description = '   '
    expect(toCampaignInput(draft)).not.toHaveProperty('description')
    expect(toCampaignInput(draft).name).toBe('Spaced')
  })

  it('detects unchanged drafts regardless of key order', () => {
    const campaign = makeCampaign()
    const a = draftFromCampaign(campaign)
    const b = draftFromCampaign(campaign)
    expect(sameDraft(a, b)).toBe(true)
    b.definition.priority = 10
    expect(sameDraft(a, b)).toBe(false)
  })

  it('lists the sections that differ from the live snapshot', () => {
    const live = makeCampaign().definition
    const working = structuredClone(live)
    expect(changedSections(working, live).size).toBe(0)
    working.trigger = { type: 'dwell', seconds: 5 }
    working.priority = 900
    expect([...changedSections(working, live)].sort()).toEqual(['basics', 'trigger'])
  })
})

describe('time zone conversion for the schedule', () => {
  it('round-trips a wall-clock time in a zone', () => {
    const timestamp = zonedInputToTimestamp('2026-12-24T18:30', 'Asia/Tokyo')
    expect(timestamp).toBe('2026-12-24T09:30:00.000Z')
    expect(timestampToZonedInput('2026-12-24T09:30:00.000Z', 'Asia/Tokyo')).toBe('2026-12-24T18:30')
    expect(zonedInputToTimestamp('2026-07-01T12:00', 'America/New_York')).toBe('2026-07-01T16:00:00.000Z')
    expect(zonedInputToTimestamp('2026-01-15T12:00', 'America/New_York')).toBe('2026-01-15T17:00:00.000Z')
  })

  it('rejects malformed input and unknown zones', () => {
    expect(zonedInputToTimestamp('2026-12-24 18:30', 'UTC')).toBeNull()
    expect(zonedInputToTimestamp('2026-12-24T18:30', 'Not/AZone')).toBeNull()
    expect(timestampToZonedInput('garbage', 'UTC')).toBe('')
  })
})

function lifecycle(overrides: Partial<LifecycleInput> & { role?: Role; permissions?: Permission[] } = {}) {
  const campaign = overrides.campaign ?? makeCampaign()
  const permissions = new Set(overrides.permissions ?? permissionsOf(overrides.role ?? 'owner'))
  return lifecycleOffers({
    approval: overrides.approval ?? 'required',
    approvalMode: overrides.approvalMode ?? 'two_person',
    operatorId: overrides.operatorId ?? TEST_OPERATOR_ID,
    unsaved: overrides.unsaved ?? false,
    campaign,
    permissions,
  })
}

function actions(offers: ReturnType<typeof lifecycleOffers>) {
  return offers.map((offer) => (offer.blockedBy ? `${offer.action}:${offer.blockedBy}` : offer.action))
}

const REVIEW = {
  submittedBy: OTHER_OPERATOR_ID,
  submittedAt: '2026-12-01T00:00:00.000Z',
  definitionHash: 'a'.repeat(64),
  fromStatus: 'draft' as const,
}

describe('lifecycle offers per status, approval mode and role', () => {
  it('draft', () => {
    expect(actions(lifecycle())).toEqual(['submit', 'archive', 'duplicate'])
    expect(actions(lifecycle({ approval: 'off' }))).toEqual(['publish', 'archive', 'duplicate'])
    expect(actions(lifecycle({ role: 'editor' }))).toEqual(['submit', 'duplicate'])
    expect(actions(lifecycle({ role: 'editor', approval: 'off' }))).toEqual(['duplicate'])
    expect(actions(lifecycle({ role: 'viewer' }))).toEqual([])
    expect(actions(lifecycle({ role: 'admin' }))).toEqual([])
    expect(actions(lifecycle({ unsaved: true }))).toEqual(['submit:unsaved', 'archive', 'duplicate'])
  })

  it('in review, by another operator', () => {
    const campaign = makeCampaign({ status: 'in_review', review: REVIEW })
    expect(actions(lifecycle({ campaign }))).toEqual([
      'approve',
      'reject',
      'withdraw',
      'archive',
      'duplicate',
    ])
    expect(actions(lifecycle({ campaign, approval: 'off' }))).toEqual([
      'approve',
      'reject',
      'publish',
      'withdraw',
      'archive',
      'duplicate',
    ])
    expect(actions(lifecycle({ campaign, role: 'publisher' }))).toEqual([
      'approve',
      'reject',
      'withdraw',
      'archive',
      'duplicate',
    ])
    expect(actions(lifecycle({ campaign, role: 'editor' }))).toEqual(['duplicate'])
    expect(actions(lifecycle({ campaign, role: 'viewer' }))).toEqual([])
  })

  it('in review, submitted by the operator', () => {
    const campaign = makeCampaign({
      status: 'in_review',
      review: { ...REVIEW, submittedBy: TEST_OPERATOR_ID },
    })
    expect(actions(lifecycle({ campaign, role: 'editor' }))).toEqual(['withdraw', 'duplicate'])
    expect(actions(lifecycle({ campaign }))).toEqual([
      'approve:self_approval',
      'reject',
      'withdraw',
      'archive',
      'duplicate',
    ])
    expect(actions(lifecycle({ campaign, approvalMode: 'solo' }))).toEqual([
      'approve',
      'reject',
      'withdraw',
      'archive',
      'duplicate',
    ])
    expect(isSoloApproval({ campaign, approvalMode: 'solo', operatorId: TEST_OPERATOR_ID })).toBe(true)
    expect(isSoloApproval({ campaign, approvalMode: 'two_person', operatorId: TEST_OPERATOR_ID })).toBe(false)
  })

  it('in review, edited by the operator', () => {
    const campaign = makeCampaign({ status: 'in_review', review: REVIEW, editors: [TEST_OPERATOR_ID] })
    expect(actions(lifecycle({ campaign }))[0]).toBe('approve:self_approval')
  })

  it('published', () => {
    const campaign = makeCampaign({ status: 'published' })
    expect(actions(lifecycle({ campaign }))).toEqual(['pause', 'archive', 'duplicate'])
    expect(actions(lifecycle({ campaign, role: 'editor' }))).toEqual(['duplicate'])
    expect(actions(lifecycle({ campaign, approval: 'off', role: 'publisher' }))).toEqual([
      'pause',
      'archive',
      'duplicate',
    ])
  })

  it('paused: publishing again needs approval only when the definition changed', () => {
    const unchanged = makeCampaign({ status: 'paused' })
    expect(actions(lifecycle({ campaign: unchanged }))).toEqual(['submit', 'publish', 'archive', 'duplicate'])
    const changed = makeCampaign({ status: 'paused', definitionHash: 'b'.repeat(64) })
    expect(actions(lifecycle({ campaign: changed }))).toEqual([
      'submit',
      'publish:needs_approval',
      'archive',
      'duplicate',
    ])
    expect(actions(lifecycle({ campaign: changed, approval: 'off' }))).toEqual([
      'publish',
      'archive',
      'duplicate',
    ])
  })

  it('archived', () => {
    const campaign = makeCampaign({ status: 'archived' })
    expect(actions(lifecycle({ campaign }))).toEqual(['duplicate'])
    expect(actions(lifecycle({ campaign, role: 'viewer' }))).toEqual([])
  })
})
