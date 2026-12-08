import type { ContentPolicy } from '@ayumi-cx/core'
import type { IssueMap } from './issues.js'
import type { CampaignDraft, DefinitionSection } from './model.js'

export type DraftUpdater = (mutate: (draft: CampaignDraft) => void) => void

export interface SectionProps {
  draft: CampaignDraft
  update: DraftUpdater
  issues: IssueMap
  readOnly: boolean
}

export interface VariantSectionProps extends SectionProps {
  policy: ContentPolicy
  selected: number
  onSelect: (index: number) => void
}

export function sectionAnchor(section: DefinitionSection): string {
  return `section-${section}`
}
