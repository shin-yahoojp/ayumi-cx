import { isApiError } from '../../api/index.js'
import { interpolate } from '../../i18n/index.js'
import type { campaignMessages } from './messages.js'
import type { DefinitionSection, DraftIssue } from './model.js'

export type CampaignText = { readonly [K in keyof (typeof campaignMessages)['en']]: string }

export type IssueMap = ReadonlyMap<string, string>

function customMessage(path: string, m: CampaignText): string {
  if (path.endsWith('.layout.closeButton')) return m.issueModalExit
  if (path === 'definition.variants') return m.issueAllocationTotal
  if (path === 'definition.schedule.endAt') return m.issueScheduleOrder
  if (/^definition\.schedule\.weekly\.windows\.\d+\.end$/.test(path)) return m.issueWindowOrder
  if (path === 'definition.goal.event.name') return m.issueGoalName
  return m.issueDuplicate
}

export function describeIssue(issue: DraftIssue, m: CampaignText): string {
  switch (issue.code) {
    case 'custom':
      return customMessage(issue.path, m)
    case 'too_small':
      if (issue.origin === 'string' && issue.minimum === 1) return m.issueRequired
      if (issue.origin === 'array') return interpolate(m.issueMinItems, { min: issue.minimum ?? 1 })
      return interpolate(m.issueMin, { min: issue.minimum ?? 0 })
    case 'too_big':
      if (issue.origin === 'string') return interpolate(m.issueMaxLength, { max: issue.maximum ?? 0 })
      if (issue.origin === 'array') return interpolate(m.issueMaxItems, { max: issue.maximum ?? 0 })
      return interpolate(m.issueMax, { max: issue.maximum ?? 0 })
    case 'invalid_format':
      return m.issueFormat
    case 'invalid_type':
      return issue.path.length > 0 ? m.issueInteger : m.issueInvalid
    default:
      return m.issueInvalid
  }
}

export function namesUnsavedImage(error: unknown): boolean {
  return isApiError(error, 'validation_failed') && error.details.some((detail) => detail.path === 'images')
}

export function issueMap(issues: readonly DraftIssue[], m: CampaignText): Map<string, string> {
  const map = new Map<string, string>()
  for (const issue of issues) {
    if (!map.has(issue.path)) map.set(issue.path, describeIssue(issue, m))
  }
  return map
}

export function issuesUnder(issues: IssueMap, prefix: string): number {
  let count = 0
  for (const path of issues.keys()) {
    if (path === prefix || path.startsWith(`${prefix}.`)) count += 1
  }
  return count
}

const SECTION_PREFIX: Record<DefinitionSection, readonly string[]> = {
  basics: ['name', 'description', 'definition.priority', 'definition.coexistence'],
  audience: ['definition.targeting'],
  trigger: ['definition.trigger', 'definition.frequency'],
  schedule: ['definition.schedule'],
  variants: ['definition.variants'],
  goal: ['definition.goal'],
}

export function countIssues(issues: IssueMap, section: DefinitionSection): number {
  return SECTION_PREFIX[section].reduce((sum, prefix) => sum + issuesUnder(issues, prefix), 0)
}
