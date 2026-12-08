import type { ApprovalMode, Campaign, Permission } from '@ayumi-cx/core'

export const LIFECYCLE_ACTIONS = [
  'submit',
  'withdraw',
  'approve',
  'reject',
  'publish',
  'pause',
  'archive',
  'duplicate',
] as const
export type LifecycleAction = (typeof LIFECYCLE_ACTIONS)[number]

export type BlockReason = 'unsaved' | 'self_approval' | 'needs_approval'

export interface ActionOffer {
  action: LifecycleAction
  blockedBy: BlockReason | null
}

export interface LifecycleInput {
  campaign: Pick<Campaign, 'status' | 'review' | 'editors' | 'live' | 'definitionHash'>
  approval: 'required' | 'off'
  approvalMode: ApprovalMode
  operatorId: string
  permissions: ReadonlySet<Permission>
  unsaved: boolean
}

const REQUIRED_PERMISSION: Record<Exclude<LifecycleAction, 'withdraw'>, Permission> = {
  submit: 'campaign:submit',
  approve: 'campaign:approve',
  reject: 'campaign:approve',
  publish: 'campaign:publish',
  pause: 'campaign:publish',
  archive: 'campaign:archive',
  duplicate: 'campaign:write',
}

const NEEDS_SAVED_STATE: ReadonlySet<LifecycleAction> = new Set(['submit', 'approve', 'publish'])

function statusActions(input: LifecycleInput): LifecycleAction[] {
  const required = input.approval === 'required'
  switch (input.campaign.status) {
    case 'draft':
      return required ? ['submit', 'archive', 'duplicate'] : ['publish', 'archive', 'duplicate']
    case 'paused':
      return required ? ['submit', 'publish', 'archive', 'duplicate'] : ['publish', 'archive', 'duplicate']
    case 'in_review':
      return required
        ? ['approve', 'reject', 'withdraw', 'archive', 'duplicate']
        : ['approve', 'reject', 'publish', 'withdraw', 'archive', 'duplicate']
    case 'published':
      return ['pause', 'archive', 'duplicate']
    case 'archived':
      return ['duplicate']
  }
}

function isPermitted(action: LifecycleAction, input: LifecycleInput): boolean {
  if (action === 'withdraw') {
    return (
      input.permissions.has('campaign:approve') || input.campaign.review?.submittedBy === input.operatorId
    )
  }
  return input.permissions.has(REQUIRED_PERMISSION[action])
}

export function isOwnWork(input: Pick<LifecycleInput, 'campaign' | 'operatorId'>): boolean {
  return (
    input.campaign.review?.submittedBy === input.operatorId ||
    input.campaign.editors.includes(input.operatorId)
  )
}

function blockReason(action: LifecycleAction, input: LifecycleInput): BlockReason | null {
  if (input.unsaved && NEEDS_SAVED_STATE.has(action)) return 'unsaved'
  if (action === 'approve' && input.approvalMode !== 'solo' && isOwnWork(input)) return 'self_approval'
  if (
    action === 'publish' &&
    input.approval === 'required' &&
    input.campaign.status === 'paused' &&
    input.campaign.live?.definitionHash !== input.campaign.definitionHash
  ) {
    return 'needs_approval'
  }
  return null
}

export function lifecycleOffers(input: LifecycleInput): ActionOffer[] {
  return statusActions(input)
    .filter((action) => isPermitted(action, input))
    .map((action) => ({ action, blockedBy: blockReason(action, input) }))
}

export function isSoloApproval(
  input: Pick<LifecycleInput, 'approvalMode' | 'campaign' | 'operatorId'>,
): boolean {
  return input.approvalMode === 'solo' && isOwnWork(input)
}
