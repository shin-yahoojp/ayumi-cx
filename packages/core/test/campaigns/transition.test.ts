import { describe, expect, it } from 'vitest'
import { PERMISSIONS } from '../../src/access/index.js'
import type { Permission } from '../../src/access/index.js'
import {
  approvalModeOf,
  campaignTransition,
  credentialsRelated,
  duplicateDefinition,
  experimentSignature,
} from '../../src/campaigns/index.js'
import type {
  CampaignAction,
  CampaignActionType,
  DefinitionProblem,
  TransitionContext,
  TransitionFailure,
  TransitionResult,
  TransitionSuccess,
} from '../../src/campaigns/index.js'
import type { Campaign, CampaignStatus, LiveInfo, RevisionInfo } from '../../src/model/index.js'
import { campaignSchema } from '../../src/model/index.js'
import {
  ALICE,
  BOB,
  CAROL,
  CAMPAIGN_ID,
  HASH_ONE,
  HASH_THREE,
  HASH_TWO,
  OTHER_CAMPAIGN_ID,
  SEGMENT_A,
  VARIANT_A,
  VARIANT_B,
  VARIANT_C,
  at,
  makeCampaign,
  makeDefinition,
  makeVariant,
  reverseKeys,
} from './helpers.js'

const NOW_TEXT = '2026-03-10T03:00:00.000Z'
const NOW = at(NOW_TEXT)
const NEW_VARIANTS = ['var_01jd00000000000000000000x1', 'var_01jd00000000000000000000x2']
const STATUSES: CampaignStatus[] = ['draft', 'in_review', 'published', 'paused', 'archived']
const ACTIONS: CampaignActionType[] = [
  'save',
  'submit',
  'withdraw',
  'approve',
  'reject',
  'publish',
  'pause',
  'archive',
  'duplicate',
]

const firstRevision: RevisionInfo = {
  revision: 1,
  startedAt: '2026-03-02T00:00:00.000Z',
  arms: [
    { id: VARIANT_A, name: 'First', allocation: 4000, enabled: true },
    { id: VARIANT_B, name: 'Second', allocation: 4000, enabled: true },
  ],
  holdout: 2000,
}
const liveInfo: LiveInfo = {
  definitionHash: HASH_ONE,
  experimentRevision: 1,
  publishedAt: '2026-03-02T00:00:00.000Z',
  publishedBy: ALICE,
  approvedBy: CAROL,
}

function campaignIn(status: CampaignStatus, overrides: Partial<Campaign> = {}): Campaign {
  switch (status) {
    case 'draft':
      return makeCampaign({ status, ...overrides })
    case 'in_review':
      return makeCampaign({
        status,
        editors: [ALICE],
        review: {
          submittedBy: ALICE,
          submittedAt: '2026-03-09T00:00:00.000Z',
          definitionHash: HASH_ONE,
          fromStatus: 'draft',
        },
        ...overrides,
      })
    case 'published':
    case 'paused':
      return makeCampaign({ status, live: liveInfo, revisions: [firstRevision], ...overrides })
    case 'archived':
      return makeCampaign({ status, ...overrides })
  }
}

function pausedInReview(overrides: Partial<Campaign> = {}): Campaign {
  return campaignIn('in_review', {
    live: liveInfo,
    revisions: [firstRevision],
    definitionHash: HASH_TWO,
    review: {
      submittedBy: ALICE,
      submittedAt: '2026-03-09T00:00:00.000Z',
      definitionHash: HASH_TWO,
      fromStatus: 'paused',
    },
    ...overrides,
  })
}

function context(overrides: Partial<TransitionContext> = {}): TransitionContext {
  return {
    actor: { id: BOB, permissions: PERMISSIONS },
    approval: 'required',
    now: NOW,
    definitionHash: HASH_ONE,
    validation: { problems: [], requiredVariables: [] },
    missingSegments: [],
    activeApprovers: 2,
    recentlyAuthenticated: false,
    previousSignature: experimentSignature(makeDefinition()),
    liveEventKeys: 0,
    ...overrides,
  }
}

function actionOf(type: CampaignActionType, campaign: Campaign): CampaignAction {
  if (type === 'save') {
    return { type, version: campaign.version, name: campaign.name, definition: campaign.definition }
  }
  if (type === 'reject') return { type, version: campaign.version, note: 'Please shorten the headline.' }
  if (type === 'duplicate') return { type, id: OTHER_CAMPAIGN_ID, variantIds: NEW_VARIANTS }
  return { type, version: campaign.version }
}

function run(campaign: Campaign, type: CampaignActionType, overrides: Partial<TransitionContext> = {}) {
  return campaignTransition(campaign, actionOf(type, campaign), context(overrides))
}

function succeeded(result: TransitionResult): TransitionSuccess {
  if (!result.ok) throw new Error(`expected success, got ${result.code}`)
  return result
}

function failed(result: TransitionResult): TransitionFailure {
  if (result.ok) throw new Error(`expected a failure, got status ${result.campaign.status}`)
  return result
}

function outcome(result: TransitionResult): string {
  return result.ok ? result.campaign.status : `${result.status} ${result.code}`
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

const INVALID = '409 invalid_state'
const APPROVAL = '409 approval_required'

type Row = Record<CampaignActionType, string | [required: string, off: string]>
const TABLE: Record<CampaignStatus, Row> = {
  draft: {
    save: 'draft',
    submit: ['in_review', INVALID],
    withdraw: INVALID,
    approve: INVALID,
    reject: INVALID,
    publish: [APPROVAL, 'published'],
    pause: INVALID,
    archive: 'archived',
    duplicate: 'draft',
  },
  in_review: {
    save: 'in_review',
    submit: INVALID,
    withdraw: 'draft',
    approve: 'published',
    reject: 'draft',
    publish: [APPROVAL, 'published'],
    pause: INVALID,
    archive: 'archived',
    duplicate: 'draft',
  },
  published: {
    save: 'published',
    submit: INVALID,
    withdraw: INVALID,
    approve: INVALID,
    reject: INVALID,
    publish: INVALID,
    pause: 'paused',
    archive: 'archived',
    duplicate: 'draft',
  },
  paused: {
    save: 'paused',
    submit: ['in_review', INVALID],
    withdraw: INVALID,
    approve: INVALID,
    reject: INVALID,
    publish: 'published',
    pause: INVALID,
    archive: 'archived',
    duplicate: 'draft',
  },
  archived: {
    save: INVALID,
    submit: INVALID,
    withdraw: INVALID,
    approve: INVALID,
    reject: INVALID,
    publish: INVALID,
    pause: INVALID,
    archive: INVALID,
    duplicate: 'draft',
  },
}

const cells = STATUSES.flatMap((status) =>
  ACTIONS.flatMap((action) =>
    (['required', 'off'] as const).map((approval, index) => {
      const cell = TABLE[status][action]
      return [status, action, approval, typeof cell === 'string' ? cell : cell[index]] as const
    }),
  ),
)

describe('campaignTransition: the table of the lifecycle', () => {
  it('covers every status, action and approval mode', () => {
    expect(cells).toHaveLength(5 * 9 * 2)
  })

  it.each(cells)('%s + %s with approval %s gives %s', (status, action, approval, expected) => {
    expect(outcome(run(campaignIn(status), action, { approval }))).toBe(expected)
  })

  it.each(['required', 'off'] as const)(
    'returns a campaign that came back from a pause to paused on withdraw and reject (approval %s)',
    (approval) => {
      const campaign = pausedInReview()
      const overrides = { approval, definitionHash: HASH_TWO }
      expect(outcome(run(campaign, 'withdraw', overrides))).toBe('paused')
      expect(outcome(run(campaign, 'reject', overrides))).toBe('paused')
      expect(outcome(run(campaign, 'approve', overrides))).toBe('published')
    },
  )

  it('needs approval to publish a paused campaign whose hash differs from the live snapshot', () => {
    const paused = campaignIn('paused')
    expect(outcome(run(paused, 'publish', { definitionHash: HASH_TWO }))).toBe(APPROVAL)
    expect(outcome(run(paused, 'publish', { definitionHash: HASH_TWO, approval: 'off' }))).toBe('published')
    expect(outcome(run(paused, 'publish', { definitionHash: HASH_ONE }))).toBe('published')
  })

  it('answers with the status and code of the error catalogue', () => {
    const result = failed(run(campaignIn('archived'), 'pause'))
    expect(result).toEqual({
      ok: false,
      status: 409,
      code: 'invalid_state',
      message: 'This action is not possible in the current status of the campaign.',
    })
  })

  it('produces campaigns that satisfy the schema', () => {
    for (const [status, action, approval, expected] of cells) {
      const result = run(campaignIn(status), action, { approval })
      if (!result.ok) continue
      const parsed = campaignSchema.safeParse(result.campaign)
      expect(parsed.success, `${status} ${action} ${approval} ${expected ?? ''}`).toBe(true)
    }
  })

  it('never changes the campaign it was given', () => {
    for (const [status, action, approval] of cells) {
      const campaign = deepFreeze(campaignIn(status))
      const before = JSON.stringify(campaign)
      run(campaign, action, { approval })
      expect(JSON.stringify(campaign)).toBe(before)
    }
  })

  it('stamps every successful write', () => {
    for (const [status, action, approval] of cells) {
      const result = run(campaignIn(status), action, { approval, definitionHash: HASH_ONE })
      if (!result.ok) continue
      expect(result.campaign.updatedAt).toBe(NOW_TEXT)
      expect(result.campaign.updatedBy).toBe(BOB)
      expect(result.campaign.definitionHash).toBe(HASH_ONE)
    }
  })
})

describe('campaignTransition: permissions and versions', () => {
  const NEEDED: Record<CampaignActionType, Permission> = {
    save: 'campaign:write',
    submit: 'campaign:submit',
    withdraw: 'campaign:approve',
    approve: 'campaign:approve',
    reject: 'campaign:approve',
    publish: 'campaign:publish',
    pause: 'campaign:publish',
    archive: 'campaign:archive',
    duplicate: 'campaign:write',
  }
  const READY: Record<CampaignActionType, CampaignStatus> = {
    save: 'draft',
    submit: 'draft',
    withdraw: 'in_review',
    approve: 'in_review',
    reject: 'in_review',
    publish: 'paused',
    pause: 'published',
    archive: 'draft',
    duplicate: 'draft',
  }

  it.each(ACTIONS)('%s is refused without its permission, whatever the status', (action) => {
    const others = PERMISSIONS.filter((permission) => permission !== NEEDED[action])
    for (const status of STATUSES) {
      const result = failed(run(campaignIn(status), action, { actor: { id: BOB, permissions: others } }))
      expect(result).toMatchObject({ status: 403, code: 'forbidden' })
    }
  })

  it.each(ACTIONS)('%s needs nothing but its permission', (action) => {
    const result = run(campaignIn(READY[action]), action, {
      actor: { id: BOB, permissions: [NEEDED[action]] },
    })
    expect(result.ok).toBe(true)
  })

  it('lets the submitter withdraw without the permission to approve', () => {
    const campaign = campaignIn('in_review')
    const submitter = { id: ALICE, permissions: ['campaign:read'] as Permission[] }
    expect(outcome(run(campaign, 'withdraw', { actor: submitter }))).toBe('draft')
    const stranger = { id: CAROL, permissions: PERMISSIONS.filter((p) => p !== 'campaign:approve') }
    expect(outcome(run(campaign, 'withdraw', { actor: stranger }))).toBe('403 forbidden')
  })

  it('does not let the submitter reject or approve without the permission', () => {
    const campaign = campaignIn('in_review')
    const submitter = { id: ALICE, permissions: ['campaign:read', 'campaign:submit'] as Permission[] }
    expect(outcome(run(campaign, 'reject', { actor: submitter }))).toBe('403 forbidden')
    expect(outcome(run(campaign, 'approve', { actor: submitter }))).toBe('403 forbidden')
  })

  it('checks the permission before anything else', () => {
    const campaign = campaignIn('archived')
    const action: CampaignAction = { type: 'pause', version: campaign.version + 5 }
    const result = campaignTransition(campaign, action, context({ actor: { id: BOB, permissions: [] } }))
    expect(outcome(result)).toBe('403 forbidden')
  })

  it.each(ACTIONS.filter((action) => action !== 'duplicate'))(
    '%s with an outdated version is a version conflict',
    (action) => {
      const campaign = campaignIn(READY[action])
      const stale = { ...actionOf(action, campaign), version: campaign.version - 1 } as CampaignAction
      const result = failed(campaignTransition(campaign, stale, context()))
      expect(result).toMatchObject({ status: 409, code: 'version_conflict' })
    },
  )

  it('reports a version conflict before the status', () => {
    const campaign = campaignIn('archived')
    const result = campaignTransition(campaign, { type: 'pause', version: 99 }, context())
    expect(outcome(result)).toBe('409 version_conflict')
  })

  it('refuses a context that cannot be trusted', () => {
    const campaign = campaignIn('draft')
    expect(() => run(campaign, 'save', { definitionHash: 'ABC' })).toThrow(TypeError)
    expect(() =>
      run(campaign, 'save', { definitionHash: HASH_ONE.toUpperCase().replace(/1/g, 'A') }),
    ).toThrow(TypeError)
    expect(() => run(campaign, 'save', { actor: { id: '', permissions: PERMISSIONS } })).toThrow(TypeError)
    expect(() => run(campaign, 'save', { approval: 'maybe' as never })).toThrow(TypeError)
  })
})

describe('campaignTransition: save', () => {
  const changed = makeDefinition({ priority: 900 })

  function save(
    campaign: Campaign,
    patch: Partial<Extract<CampaignAction, { type: 'save' }>>,
    ctx = context(),
  ) {
    const action: CampaignAction = {
      type: 'save',
      version: campaign.version,
      name: campaign.name,
      definition: campaign.definition,
      ...patch,
    }
    return campaignTransition(campaign, action, ctx)
  }

  it.each(['draft', 'paused'] as const)('replaces the definition of a %s campaign', (status) => {
    const campaign = campaignIn(status, { editors: [ALICE] })
    const result = succeeded(
      save(campaign, { definition: changed, name: 'Renamed' }, context({ definitionHash: HASH_TWO })),
    )
    expect(result.campaign.status).toBe(status)
    expect(result.campaign.definition).toEqual(changed)
    expect(result.campaign.name).toBe('Renamed')
    expect(result.campaign.definitionHash).toBe(HASH_TWO)
    expect(result.campaign.editors).toEqual([ALICE, BOB])
    expect(result.campaign.live).toEqual(campaign.live)
    expect(result.effects).toEqual([])
    expect(result.audit).toEqual({
      action: 'campaign.update',
      details: { fromStatus: status, toStatus: status, definitionHash: HASH_TWO, definitionChanged: true },
    })
  })

  it('lists an editor once', () => {
    const campaign = campaignIn('draft', { editors: [BOB, ALICE] })
    expect(succeeded(save(campaign, { definition: changed })).campaign.editors).toEqual([BOB, ALICE])
  })

  it('does not make somebody an editor who changed only the name or the description', () => {
    const campaign = campaignIn('draft', { editors: [ALICE], description: 'Old' })
    const result = succeeded(save(campaign, { name: 'Renamed', description: 'New' }))
    expect(result.campaign.editors).toEqual([ALICE])
    expect(result.campaign.name).toBe('Renamed')
    expect(result.campaign.description).toBe('New')
    expect(result.audit.details.definitionChanged).toBe(false)
  })

  it('compares definitions by content, not by key order or identity', () => {
    const campaign = campaignIn('published')
    const reordered = reverseKeys(campaign.definition)
    expect(Object.keys(reordered)).not.toEqual(Object.keys(campaign.definition))
    expect(outcome(save(campaign, { definition: reordered }))).toBe('published')
    expect(outcome(save(campaign, { definition: structuredClone(campaign.definition) }))).toBe('published')
    const draft = campaignIn('draft', { editors: [ALICE] })
    expect(succeeded(save(draft, { definition: reordered })).campaign.editors).toEqual([ALICE])
  })

  it('removes the description when the save has none', () => {
    const campaign = campaignIn('draft', { description: 'Old' })
    expect('description' in succeeded(save(campaign, {})).campaign).toBe(false)
  })

  it.each(['in_review', 'published'] as const)('lets only name and description change while %s', (status) => {
    const campaign = campaignIn(status)
    const renamed = succeeded(save(campaign, { name: 'Renamed', description: 'Explained' }))
    expect(renamed.campaign).toMatchObject({ status, name: 'Renamed', description: 'Explained' })
    expect(renamed.campaign.definition).toEqual(campaign.definition)
    expect(renamed.campaign.editors).toEqual(campaign.editors)
    expect(renamed.campaign.review).toEqual(campaign.review)
    const refused = failed(save(campaign, { definition: changed }))
    expect(refused).toMatchObject({ status: 409, code: 'invalid_state' })
    expect(refused.message).toContain('Only the name and the description')
  })

  it('keeps the reviewed hash while the working hash follows current data', () => {
    const campaign = campaignIn('in_review')
    const result = succeeded(save(campaign, { name: 'Renamed' }, context({ definitionHash: HASH_THREE })))
    expect(result.campaign.definitionHash).toBe(HASH_THREE)
    expect(result.campaign.review?.definitionHash).toBe(HASH_ONE)
  })

  it('refuses a definition with a problem that blocks saving', () => {
    const problems: DefinitionProblem[] = [
      {
        path: 'definition.variants.0.content.html',
        code: 'invalid_variable_syntax',
        message: 'malformed',
        blocks: 'save',
      },
      { path: 'definition.trigger', code: 'scroll_requires_web', message: 'web only', blocks: 'publish' },
    ]
    const validation = { problems, requiredVariables: [] }
    const result = failed(save(campaignIn('draft'), { definition: changed }, context({ validation })))
    expect(result).toMatchObject({ status: 400, code: 'validation_failed' })
    expect(result.details).toEqual([{ path: 'definition.variants.0.content.html', message: 'malformed' }])
  })

  it('saves a draft that is not publishable yet', () => {
    const problems: DefinitionProblem[] = [
      { path: 'definition.variants', code: 'not_publishable', message: 'no arm', blocks: 'publish' },
    ]
    const ctx = context({ validation: { problems, requiredVariables: [] }, missingSegments: [SEGMENT_A] })
    expect(outcome(save(campaignIn('draft'), { definition: changed }, ctx))).toBe('draft')
  })

  it('does not validate when only the name of a frozen campaign changes', () => {
    const problems: DefinitionProblem[] = [
      { path: 'definition', code: 'invalid', message: 'is not valid', blocks: 'save' },
    ]
    const ctx = context({ validation: { problems, requiredVariables: [] } })
    expect(outcome(save(campaignIn('published'), { name: 'Renamed' }, ctx))).toBe('published')
  })

  it('keeps the last rejection until the next publication', () => {
    const lastRejection = { by: CAROL, at: '2026-03-08T00:00:00.000Z', note: 'Too loud.' }
    const campaign = campaignIn('draft', { lastRejection })
    expect(succeeded(save(campaign, { definition: changed })).campaign.lastRejection).toEqual(lastRejection)
  })
})

describe('campaignTransition: submit, withdraw and reject', () => {
  it('records who submitted what, and from which status', () => {
    const result = succeeded(
      run(campaignIn('draft', { editors: [ALICE] }), 'submit', { definitionHash: HASH_TWO }),
    )
    expect(result.campaign.status).toBe('in_review')
    expect(result.campaign.review).toEqual({
      submittedBy: BOB,
      submittedAt: NOW_TEXT,
      definitionHash: HASH_TWO,
      fromStatus: 'draft',
    })
    expect(result.campaign.definitionHash).toBe(HASH_TWO)
    expect(result.campaign.editors).toEqual([ALICE])
    expect(result.effects).toEqual([])
    expect(result.audit).toEqual({
      action: 'campaign.submit',
      details: { fromStatus: 'draft', toStatus: 'in_review', definitionHash: HASH_TWO },
    })
  })

  it('keeps a paused campaign in the live set while it is in review', () => {
    const result = succeeded(run(campaignIn('paused'), 'submit', { definitionHash: HASH_TWO }))
    expect(result.campaign.review?.fromStatus).toBe('paused')
    expect(result.campaign.live).toEqual(liveInfo)
    expect(result.effects).toEqual([
      { type: 'set_live_status', status: 'in_review' },
      { type: 'invalidate_decision_cache' },
    ])
  })

  it('explains why submitting is not possible when approval is off', () => {
    const result = failed(run(campaignIn('draft'), 'submit', { approval: 'off' }))
    expect(result.message).toContain('Approval is switched off')
  })

  it.each(['submit', 'approve', 'publish'] as const)(
    '%s fails validation with every problem listed',
    (action) => {
      const problems: DefinitionProblem[] = [
        { path: 'definition.variants', code: 'not_publishable', message: 'no arm', blocks: 'publish' },
        {
          path: 'definition.variants.1.content.css',
          code: 'variable_not_allowed_here',
          message: 'no',
          blocks: 'save',
        },
      ]
      const campaign = campaignIn(action === 'approve' ? 'in_review' : 'paused')
      const result = failed(run(campaign, action, { validation: { problems, requiredVariables: [] } }))
      expect(result).toMatchObject({ status: 400, code: 'validation_failed' })
      expect(result.details).toEqual([
        { path: 'definition.variants', message: 'no arm' },
        { path: 'definition.variants.1.content.css', message: 'no' },
      ])
    },
  )

  it.each(['submit', 'approve', 'publish'] as const)(
    '%s fails when a referenced segment is missing',
    (action) => {
      const campaign = campaignIn(action === 'approve' ? 'in_review' : 'paused')
      const result = failed(run(campaign, action, { missingSegments: [SEGMENT_A, '<script>'] }))
      expect(result).toMatchObject({ status: 400, code: 'validation_failed' })
      expect(result.details).toEqual([
        { path: 'definition.targeting.segments', message: `the segment ${SEGMENT_A} does not exist` },
        { path: 'definition.targeting.segments', message: 'a referenced segment does not exist' },
      ])
    },
  )

  it('withdraw removes the review and keeps everything else', () => {
    const campaign = campaignIn('in_review')
    const result = succeeded(run(campaign, 'withdraw'))
    expect(result.campaign.status).toBe('draft')
    expect('review' in result.campaign).toBe(false)
    expect(result.campaign.editors).toEqual([ALICE])
    expect(result.effects).toEqual([])
    expect(result.audit.action).toBe('campaign.withdraw')
  })

  it('withdraw and reject of a campaign with a live snapshot update the live entry', () => {
    for (const action of ['withdraw', 'reject'] as const) {
      const result = succeeded(run(pausedInReview(), action, { definitionHash: HASH_TWO }))
      expect(result.campaign.status).toBe('paused')
      expect(result.campaign.live).toEqual(liveInfo)
      expect(result.effects).toEqual([
        { type: 'set_live_status', status: 'paused' },
        { type: 'invalidate_decision_cache' },
      ])
    }
  })

  it('never turns a campaign with a live snapshot back into a draft', () => {
    const inconsistent = pausedInReview()
    inconsistent.review = { ...inconsistent.review!, fromStatus: 'draft' }
    expect(outcome(run(inconsistent, 'withdraw', { definitionHash: HASH_TWO }))).toBe('paused')
  })

  it('treats a campaign in review without a review record as an invalid state', () => {
    const broken = makeCampaign({ status: 'in_review' })
    for (const action of ['withdraw', 'approve', 'reject'] as const) {
      expect(outcome(run(broken, action))).toBe(INVALID)
    }
  })

  it('reject stores the trimmed note with the rejecting operator', () => {
    const campaign = campaignIn('in_review')
    const action: CampaignAction = {
      type: 'reject',
      version: campaign.version,
      note: '  Use the new logo.  ',
    }
    const result = succeeded(campaignTransition(campaign, action, context()))
    expect(result.campaign.status).toBe('draft')
    expect(result.campaign.lastRejection).toEqual({ by: BOB, at: NOW_TEXT, note: 'Use the new logo.' })
    expect('review' in result.campaign).toBe(false)
    expect(result.audit.action).toBe('campaign.reject')
    expect(JSON.stringify(result.audit)).not.toContain('logo')
  })

  it.each([[''], ['   '], ['x'.repeat(501)]])('reject needs a note of 1 to 500 characters (%#)', (note) => {
    const campaign = campaignIn('in_review')
    const result = failed(
      campaignTransition(campaign, { type: 'reject', version: campaign.version, note }, context()),
    )
    expect(result).toMatchObject({ status: 400, code: 'validation_failed' })
    expect(result.details).toEqual([{ path: 'note', message: 'a note of 1 to 500 characters is required' }])
  })

  it('reject accepts a note of exactly 500 characters', () => {
    const campaign = campaignIn('in_review')
    const action: CampaignAction = { type: 'reject', version: campaign.version, note: 'x'.repeat(500) }
    expect(outcome(campaignTransition(campaign, action, context()))).toBe('draft')
  })
})

describe('campaignTransition: the two-person rule', () => {
  const editedByCarol = campaignIn('in_review', { editors: [ALICE, CAROL] })
  const as = (id: string, overrides: Partial<TransitionContext> = {}): Partial<TransitionContext> => ({
    actor: { id, permissions: PERMISSIONS },
    ...overrides,
  })

  it('lets an operator approve who neither submitted nor edited', () => {
    const result = succeeded(run(editedByCarol, 'approve', as(BOB)))
    expect(result.campaign.status).toBe('published')
    expect(result.campaign.live).toEqual({
      definitionHash: HASH_ONE,
      experimentRevision: 1,
      publishedAt: NOW_TEXT,
      publishedBy: ALICE,
      approvedBy: BOB,
    })
    expect(result.audit.details.solo).toBe(false)
    expect(result.audit.credentialsRelated).toEqual({ approver: BOB, counterparts: [ALICE, CAROL] })
  })

  it('refuses the submitter', () => {
    const result = failed(run(editedByCarol, 'approve', as(ALICE)))
    expect(result).toMatchObject({ status: 409, code: 'self_approval' })
  })

  it('refuses an editor who did not submit', () => {
    expect(outcome(run(editedByCarol, 'approve', as(CAROL)))).toBe('409 self_approval')
  })

  it('refuses them however recently they signed in, and with any number of approvers above one', () => {
    for (const activeApprovers of [2, 3, 200]) {
      const overrides = as(ALICE, { recentlyAuthenticated: true, activeApprovers })
      expect(outcome(run(editedByCarol, 'approve', overrides))).toBe('409 self_approval')
    }
  })

  it('applies with approval switched off as well', () => {
    expect(outcome(run(editedByCarol, 'approve', as(ALICE, { approval: 'off' })))).toBe('409 self_approval')
    expect(outcome(run(editedByCarol, 'approve', as(BOB, { approval: 'off' })))).toBe('published')
  })

  it('does not trust a count of approvers that is not a whole number', () => {
    for (const activeApprovers of [Number.NaN, 1.5, -1, Number.POSITIVE_INFINITY]) {
      const overrides = as(ALICE, { recentlyAuthenticated: true, activeApprovers })
      expect(outcome(run(editedByCarol, 'approve', overrides))).toBe('409 self_approval')
    }
  })

  it('reports self-approval before an outdated review', () => {
    expect(outcome(run(editedByCarol, 'approve', as(ALICE, { definitionHash: HASH_TWO })))).toBe(
      '409 self_approval',
    )
  })
})

describe('campaignTransition: the single-approver rule', () => {
  const campaign = campaignIn('in_review')
  const alone = (overrides: Partial<TransitionContext> = {}): Partial<TransitionContext> => ({
    actor: { id: ALICE, permissions: PERMISSIONS },
    activeApprovers: 1,
    recentlyAuthenticated: true,
    ...overrides,
  })

  it('lets the only approver approve their own submission after recent authentication', () => {
    const result = succeeded(run(campaign, 'approve', alone()))
    expect(result.campaign.status).toBe('published')
    expect(result.campaign.live).toEqual({
      definitionHash: HASH_ONE,
      experimentRevision: 1,
      publishedAt: NOW_TEXT,
      publishedBy: ALICE,
      approvedBy: ALICE,
      solo: true,
    })
    expect(result.audit.details.solo).toBe(true)
    expect(result.audit.credentialsRelated).toEqual({ approver: ALICE, counterparts: [] })
  })

  it('asks for recent authentication first', () => {
    const result = failed(run(campaign, 'approve', alone({ recentlyAuthenticated: false })))
    expect(result).toMatchObject({ status: 403, code: 'reauth_required' })
  })

  it('covers an approver who edited but did not submit', () => {
    const edited = campaignIn('in_review', { editors: [ALICE, CAROL] })
    const result = succeeded(
      run(edited, 'approve', alone({ actor: { id: CAROL, permissions: PERMISSIONS } })),
    )
    expect(result.campaign.live).toMatchObject({ publishedBy: ALICE, approvedBy: CAROL, solo: true })
    expect(result.audit.credentialsRelated).toEqual({ approver: CAROL, counterparts: [ALICE] })
  })

  it('does not mark an approval of somebody else as solo, and needs no fresh sign-in for it', () => {
    const overrides = alone({ actor: { id: BOB, permissions: PERMISSIONS }, recentlyAuthenticated: false })
    const result = succeeded(run(campaign, 'approve', overrides))
    expect(result.campaign.live).not.toHaveProperty('solo')
    expect(result.audit.details.solo).toBe(false)
  })

  it('still binds the approval to what was reviewed', () => {
    expect(outcome(run(campaign, 'approve', alone({ definitionHash: HASH_TWO })))).toBe('409 review_outdated')
  })

  it('ends when a second approver exists', () => {
    expect(outcome(run(campaign, 'approve', alone({ activeApprovers: 2 })))).toBe('409 self_approval')
  })
})

describe('campaignTransition: review_outdated', () => {
  it('refuses an approval when the recomputed hash differs from the reviewed one', () => {
    const result = failed(run(campaignIn('in_review'), 'approve', { definitionHash: HASH_TWO }))
    expect(result).toMatchObject({ status: 409, code: 'review_outdated' })
  })

  it('compares with the reviewed hash, not with the stored working hash', () => {
    const drifted = campaignIn('in_review', { definitionHash: HASH_THREE })
    expect(outcome(run(drifted, 'approve', { definitionHash: HASH_ONE }))).toBe('published')
    expect(outcome(run(drifted, 'approve', { definitionHash: HASH_THREE }))).toBe('409 review_outdated')
  })

  it('reports it before validation problems', () => {
    const problems: DefinitionProblem[] = [
      { path: 'definition.variants', code: 'not_publishable', message: 'no arm', blocks: 'publish' },
    ]
    const overrides = { definitionHash: HASH_TWO, validation: { problems, requiredVariables: [] } }
    expect(outcome(run(campaignIn('in_review'), 'approve', overrides))).toBe('409 review_outdated')
  })
})

describe('campaignTransition: publication', () => {
  it('publishes a draft directly when approval is off', () => {
    const lastRejection = { by: CAROL, at: '2026-03-08T00:00:00.000Z', note: 'Too loud.' }
    const campaign = campaignIn('draft', { editors: [ALICE, BOB], lastRejection })
    const result = succeeded(run(campaign, 'publish', { approval: 'off', definitionHash: HASH_TWO }))
    expect(result.campaign.status).toBe('published')
    expect(result.campaign.live).toEqual({
      definitionHash: HASH_TWO,
      experimentRevision: 1,
      publishedAt: NOW_TEXT,
      publishedBy: BOB,
    })
    expect(result.campaign.editors).toEqual([])
    expect('review' in result.campaign).toBe(false)
    expect('lastRejection' in result.campaign).toBe(false)
    expect(result.campaign.revisions).toEqual([
      {
        revision: 1,
        startedAt: NOW_TEXT,
        arms: [
          { id: VARIANT_A, name: 'First', allocation: 4000, enabled: true },
          { id: VARIANT_B, name: 'Second', allocation: 4000, enabled: true },
        ],
        holdout: 2000,
      },
    ])
    expect(result.effects).toEqual([
      { type: 'store_live_snapshot' },
      { type: 'set_live_status', status: 'published' },
      { type: 'invalidate_decision_cache' },
    ])
    expect(result.audit).toEqual({
      action: 'campaign.publish',
      details: {
        fromStatus: 'draft',
        toStatus: 'published',
        definitionHash: HASH_TWO,
        experimentRevision: 1,
        resumed: false,
      },
    })
  })

  it('publishes a campaign in review directly when approval is off, and drops the review', () => {
    const result = succeeded(run(campaignIn('in_review'), 'publish', { approval: 'off' }))
    expect(result.campaign.status).toBe('published')
    expect('review' in result.campaign).toBe(false)
    expect(result.campaign.live).not.toHaveProperty('approvedBy')
  })

  it('records the goal and the holdout of the revision', () => {
    const goal = { event: { type: 'custom', name: 'purchase' }, window: '7d' } as const
    const definition = makeDefinition({
      goal,
      variants: [makeVariant(VARIANT_A, { allocation: 10_000 }), makeVariant(VARIANT_B, { allocation: 0 })],
    })
    const result = succeeded(run(campaignIn('draft', { definition }), 'publish', { approval: 'off' }))
    expect(result.campaign.revisions[0]).toMatchObject({ holdout: 0, goal })
  })

  it('approval clears the editors, the review and the last rejection', () => {
    const lastRejection = { by: CAROL, at: '2026-03-08T00:00:00.000Z', note: 'Too loud.' }
    const result = succeeded(run(campaignIn('in_review', { lastRejection }), 'approve'))
    expect(result.campaign.editors).toEqual([])
    expect('review' in result.campaign).toBe(false)
    expect('lastRejection' in result.campaign).toBe(false)
    expect(result.audit.action).toBe('campaign.approve')
    expect(result.effects.map((effect) => effect.type)).toEqual([
      'store_live_snapshot',
      'set_live_status',
      'invalidate_decision_cache',
    ])
  })

  it('keeps the experiment revision when the signature is unchanged, and refreshes the arm names', () => {
    const definition = makeDefinition({
      priority: 900,
      variants: [makeVariant(VARIANT_A, { name: 'Renamed' }), makeVariant(VARIANT_B, { name: 'Second' })],
    })
    const campaign = campaignIn('paused', { definition })
    const overrides = { approval: 'off' as const, definitionHash: HASH_TWO }
    const result = succeeded(run(campaign, 'publish', overrides))
    expect(result.campaign.live).toEqual({
      definitionHash: HASH_TWO,
      experimentRevision: 1,
      publishedAt: NOW_TEXT,
      publishedBy: BOB,
    })
    expect(result.campaign.revisions).toHaveLength(1)
    expect(result.campaign.revisions[0]).toEqual({
      ...firstRevision,
      arms: [
        { id: VARIANT_A, name: 'Renamed', allocation: 4000, enabled: true },
        { id: VARIANT_B, name: 'Second', allocation: 4000, enabled: true },
      ],
    })
    expect(result.audit.details).toMatchObject({ experimentRevision: 1, resumed: false })
  })

  it.each([
    [
      'an allocation',
      makeDefinition({ variants: [makeVariant(VARIANT_A, { allocation: 5000 }), makeVariant(VARIANT_B)] }),
    ],
    [
      'a disabled variant',
      makeDefinition({ variants: [makeVariant(VARIANT_A), makeVariant(VARIANT_B, { enabled: false })] }),
    ],
    [
      'a new variant',
      makeDefinition({
        variants: [
          makeVariant(VARIANT_A),
          makeVariant(VARIANT_B, { allocation: 1000 }),
          makeVariant(VARIANT_C, { allocation: 1000 }),
        ],
      }),
    ],
    ['a goal', makeDefinition({ goal: { event: { type: 'page_view' }, window: '1d' } })],
  ])('starts a new experiment revision when %s changed', (_name, definition) => {
    const campaign = campaignIn('paused', { definition })
    const result = succeeded(run(campaign, 'publish', { approval: 'off', definitionHash: HASH_TWO }))
    expect(result.campaign.live?.experimentRevision).toBe(2)
    expect(result.campaign.revisions).toHaveLength(2)
    expect(result.campaign.revisions[0]).toEqual({ ...firstRevision, endedAt: NOW_TEXT })
    expect(result.campaign.revisions[1]).toMatchObject({ revision: 2, startedAt: NOW_TEXT })
    expect(result.campaign.revisions[1]).not.toHaveProperty('endedAt')
    expect(result.audit.details.experimentRevision).toBe(2)
  })

  it('starts a new revision when the previous live signature is unknown', () => {
    const overrides = { approval: 'off' as const, definitionHash: HASH_TWO, previousSignature: null }
    const result = succeeded(run(campaignIn('paused'), 'publish', overrides))
    expect(result.campaign.live?.experimentRevision).toBe(2)
  })

  it('approval of a campaign that was live before updates the revisions the same way', () => {
    const definition = makeDefinition({
      variants: [makeVariant(VARIANT_A, { allocation: 2000 }), makeVariant(VARIANT_B)],
    })
    const changed = succeeded(run(pausedInReview({ definition }), 'approve', { definitionHash: HASH_TWO }))
    expect(changed.campaign.live).toMatchObject({
      experimentRevision: 2,
      definitionHash: HASH_TWO,
      approvedBy: BOB,
    })
    expect(changed.campaign.revisions.map((revision) => revision.revision)).toEqual([1, 2])
    const same = succeeded(run(pausedInReview(), 'approve', { definitionHash: HASH_TWO }))
    expect(same.campaign.live?.experimentRevision).toBe(1)
    expect(same.campaign.revisions).toHaveLength(1)
  })

  it('refuses a publication that would push the live set over forty event keys', () => {
    for (const action of ['publish', 'approve'] as const) {
      const campaign = campaignIn(action === 'approve' ? 'in_review' : 'draft')
      const result = failed(run(campaign, action, { approval: 'off', liveEventKeys: 41 }))
      expect(result).toMatchObject({ status: 409, code: 'limit_exceeded' })
      expect(outcome(run(campaign, action, { approval: 'off', liveEventKeys: 40 }))).toBe('published')
      expect(outcome(run(campaign, action, { approval: 'off', liveEventKeys: Number.NaN }))).toBe(
        '409 limit_exceeded',
      )
    }
  })

  it('refuses a publication beyond one hundred experiment revisions', () => {
    const revisions: RevisionInfo[] = Array.from({ length: 100 }, (_, index) => ({
      ...firstRevision,
      revision: index + 1,
      ...(index < 99 ? { endedAt: '2026-03-03T00:00:00.000Z' } : {}),
    }))
    const live = { ...liveInfo, experimentRevision: 100 }
    const definition = makeDefinition({
      variants: [makeVariant(VARIANT_A, { allocation: 1 }), makeVariant(VARIANT_B)],
    })
    const overrides = { approval: 'off' as const, definitionHash: HASH_TWO }
    const full = campaignIn('paused', { revisions, live, definition })
    expect(failed(run(full, 'publish', overrides))).toMatchObject({ status: 409, code: 'limit_exceeded' })
    const sameExperiment = campaignIn('paused', { revisions, live })
    expect(outcome(run(sameExperiment, 'publish', overrides))).toBe('published')
  })
})

describe('campaignTransition: resume after a pause with an equal hash', () => {
  const soloLive: LiveInfo = { ...liveInfo, approvedBy: ALICE, solo: true }

  it.each(['required', 'off'] as const)('keeps the live information as it was (approval %s)', (approval) => {
    const lastRejection = { by: CAROL, at: '2026-03-08T00:00:00.000Z', note: 'Too loud.' }
    const campaign = campaignIn('paused', { live: soloLive, editors: [CAROL], lastRejection })
    const result = succeeded(run(campaign, 'publish', { approval, definitionHash: HASH_ONE }))
    expect(result.campaign.status).toBe('published')
    expect(result.campaign.live).toEqual(soloLive)
    expect(result.campaign.revisions).toEqual([firstRevision])
    expect(result.campaign.editors).toEqual([])
    expect('lastRejection' in result.campaign).toBe(false)
    expect(result.effects).toEqual([
      { type: 'set_live_status', status: 'published' },
      { type: 'invalidate_decision_cache' },
    ])
    expect(result.audit).toEqual({
      action: 'campaign.publish',
      details: {
        fromStatus: 'paused',
        toStatus: 'published',
        definitionHash: HASH_ONE,
        experimentRevision: 1,
        resumed: true,
      },
    })
  })

  it('does not count against the limits of a new publication', () => {
    const campaign = campaignIn('paused')
    expect(outcome(run(campaign, 'publish', { liveEventKeys: 999, previousSignature: null }))).toBe(
      'published',
    )
  })

  it('still runs the checks before publication', () => {
    expect(outcome(run(campaignIn('paused'), 'publish', { missingSegments: [SEGMENT_A] }))).toBe(
      '400 validation_failed',
    )
  })

  it('does not apply to a paused campaign without a live record', () => {
    const broken = makeCampaign({ status: 'paused' })
    expect(outcome(run(broken, 'publish'))).toBe(APPROVAL)
  })
})

describe('campaignTransition: pause, archive and duplicate', () => {
  it('pause stops delivery through the live entry and the cache', () => {
    const result = succeeded(run(campaignIn('published'), 'pause'))
    expect(result.campaign.status).toBe('paused')
    expect(result.campaign.live).toEqual(liveInfo)
    expect(result.campaign.revisions).toEqual([firstRevision])
    expect(result.effects).toEqual([
      { type: 'set_live_status', status: 'paused' },
      { type: 'invalidate_decision_cache' },
    ])
    expect(result.audit).toEqual({
      action: 'campaign.pause',
      details: { fromStatus: 'published', toStatus: 'paused', definitionHash: HASH_ONE },
    })
  })

  it('archive removes a live campaign from the live set', () => {
    for (const status of ['published', 'paused'] as const) {
      const result = succeeded(run(campaignIn(status), 'archive'))
      expect(result.campaign.status).toBe('archived')
      expect(result.campaign.live).toEqual(liveInfo)
      expect(result.effects).toEqual([
        { type: 'remove_live_entry' },
        { type: 'invalidate_decision_cache' },
        { type: 'move_to_archive' },
      ])
    }
  })

  it('archive of a campaign that was never live only moves the record', () => {
    const result = succeeded(run(campaignIn('in_review'), 'archive'))
    expect(result.effects).toEqual([{ type: 'move_to_archive' }])
    expect('review' in result.campaign).toBe(false)
    expect(result.audit.details).toEqual({
      fromStatus: 'in_review',
      toStatus: 'archived',
      definitionHash: HASH_ONE,
    })
  })

  it('duplicate creates a new draft and leaves the source alone', () => {
    const lastRejection = { by: CAROL, at: '2026-03-08T00:00:00.000Z', note: 'Too loud.' }
    const source = campaignIn('published', { description: 'About spring', editors: [ALICE], lastRejection })
    const result = succeeded(run(source, 'duplicate', { definitionHash: HASH_TWO }))
    expect(result.campaign).toEqual({
      id: OTHER_CAMPAIGN_ID,
      name: 'Spring welcome (copy)',
      description: 'About spring',
      status: 'draft',
      definition: duplicateDefinition(source.definition, NEW_VARIANTS),
      definitionHash: HASH_TWO,
      revisions: [],
      editors: [BOB],
      sanitizer: source.sanitizer,
      warnings: [],
      createdAt: NOW_TEXT,
      updatedAt: NOW_TEXT,
      createdBy: BOB,
      updatedBy: BOB,
      version: 1,
    })
    expect(result.campaign.definition.variants.map((variant) => variant.id)).toEqual(NEW_VARIANTS)
    expect(result.campaign.definition.variants[0]?.content).toEqual(source.definition.variants[0]?.content)
    expect(result.campaign.definition.variants[0]?.content).not.toBe(source.definition.variants[0]?.content)
    expect(result.effects).toEqual([{ type: 'create_campaign' }])
    expect(result.audit).toEqual({
      action: 'campaign.duplicate',
      details: { source: CAMPAIGN_ID, definitionHash: HASH_TWO },
    })
  })

  it('duplicate keeps the name within its limit and never splits a character', () => {
    const long = succeeded(run(campaignIn('draft', { name: 'n'.repeat(120) }), 'duplicate'))
    expect(long.campaign.name).toBe(`${'n'.repeat(113)} (copy)`)
    expect(long.campaign.name).toHaveLength(120)
    const emoji = succeeded(run(campaignIn('draft', { name: `${'n'.repeat(112)}😀tail` }), 'duplicate'))
    expect(emoji.campaign.name).toBe(`${'n'.repeat(112)} (copy)`)
    const spaced = succeeded(run(campaignIn('draft', { name: `${'n'.repeat(110)}   tail` }), 'duplicate'))
    expect(spaced.campaign.name).toBe(`${'n'.repeat(110)} (copy)`)
  })

  it('duplicate refuses ids that are not new or not well formed', () => {
    const campaign = campaignIn('draft')
    const duplicate = (id: string, variantIds: string[]) =>
      campaignTransition(campaign, { type: 'duplicate', id, variantIds }, context())
    expect(() => duplicate(CAMPAIGN_ID, NEW_VARIANTS)).toThrow(TypeError)
    expect(() => duplicate('cmp_x', NEW_VARIANTS)).toThrow(TypeError)
    expect(() => duplicate(OTHER_CAMPAIGN_ID, [NEW_VARIANTS[0]!])).toThrow(TypeError)
    expect(() => duplicate(OTHER_CAMPAIGN_ID, [NEW_VARIANTS[0]!, NEW_VARIANTS[0]!])).toThrow(TypeError)
    expect(() => duplicate(OTHER_CAMPAIGN_ID, [NEW_VARIANTS[0]!, VARIANT_A])).toThrow(TypeError)
    expect(() => duplicate(OTHER_CAMPAIGN_ID, [NEW_VARIANTS[0]!, 'var_x'])).toThrow(TypeError)
  })
})

describe('approvalModeOf', () => {
  it('names the mode the console shows', () => {
    expect(approvalModeOf('off', 5)).toBe('off')
    expect(approvalModeOf('off', 1)).toBe('off')
    expect(approvalModeOf('required', 2)).toBe('two_person')
    expect(approvalModeOf('required', 200)).toBe('two_person')
    expect(approvalModeOf('required', 1)).toBe('solo')
    expect(approvalModeOf('required', 0)).toBe('solo')
    expect(approvalModeOf('required', Number.NaN)).toBe('two_person')
    expect(approvalModeOf('required', 1.5)).toBe('two_person')
  })
})

describe('credentialsRelated', () => {
  const approver = { id: BOB, credentialsIssuedBy: CAROL }

  it('is true when the approver got the current credentials from a counterpart', () => {
    expect(credentialsRelated(approver, [{ id: ALICE }, { id: CAROL }])).toBe(true)
  })

  it('is true when a counterpart got the current credentials from the approver', () => {
    expect(credentialsRelated({ id: BOB }, [{ id: ALICE, credentialsIssuedBy: BOB }])).toBe(true)
  })

  it('is false when the credentials are unrelated or unknown', () => {
    expect(credentialsRelated(approver, [{ id: ALICE, credentialsIssuedBy: CAROL }])).toBe(false)
    expect(credentialsRelated({ id: BOB }, [{ id: ALICE }])).toBe(false)
    expect(credentialsRelated(approver, [])).toBe(false)
  })

  it('ignores the approver among the counterparts', () => {
    expect(
      credentialsRelated({ id: BOB, credentialsIssuedBy: BOB }, [{ id: BOB, credentialsIssuedBy: BOB }]),
    ).toBe(false)
  })
})
