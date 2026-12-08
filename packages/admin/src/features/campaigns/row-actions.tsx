import { actionInputSchema, campaignResponseSchema, campaignWriteResponseSchema } from '@ayumi-cx/core'
import type { CampaignStatus, Permission } from '@ayumi-cx/core'
import { useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiPath, isApiError, useApiClient } from '../../api/index.js'
import { useMessages } from '../../i18n/index.js'
import { ConfirmDialog, useToast } from '../../ui/index.js'
import { campaignMessages } from './messages.js'
import { campaignKeys, refreshAfterLifecycleChange, wantCounts } from './query-keys.js'

const STALE_CODES: ReadonlySet<string> = new Set(['invalid_state', 'version_conflict'])

export type RowAction = 'pause' | 'archive' | 'duplicate'

export interface RowActionTarget {
  action: RowAction
  id: string
  version: number
}

export function rowActionsOffered(status: CampaignStatus, can: (permission: Permission) => boolean) {
  return {
    archive: status !== 'archived' && can('campaign:archive'),
    duplicate: can('campaign:write'),
  }
}

export function useRowActions(): { ask: (target: RowActionTarget) => void; dialog: ReactNode } {
  const m = useMessages(campaignMessages)
  const client = useApiClient()
  const toast = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [pending, setPending] = useState<RowActionTarget | null>(null)

  async function run({ action, id, version }: RowActionTarget) {
    if (action === 'duplicate') {
      const result = await client.request('POST', apiPath`/campaigns/${id}/duplicate`, {
        schema: campaignWriteResponseSchema,
      })
      toast.show({ message: m.done_duplicate, tone: 'success' })
      queryClient.setQueryData(campaignKeys.detail(result.campaign.id), { campaign: result.campaign })
      wantCounts(queryClient)
      void queryClient.invalidateQueries({ queryKey: campaignKeys.lists() })
      void navigate(`/campaigns/${result.campaign.id}`)
      return
    }
    const path = action === 'pause' ? apiPath`/campaigns/${id}/pause` : apiPath`/campaigns/${id}/archive`
    const result = await client
      .post(path, { version }, campaignResponseSchema, { bodySchema: actionInputSchema })
      .catch((error: unknown) => {
        if (isApiError(error) && STALE_CODES.has(error.code)) {
          wantCounts(queryClient)
          void queryClient.invalidateQueries({ queryKey: campaignKeys.lists() })
          void queryClient.invalidateQueries({ queryKey: campaignKeys.detail(id) })
        }
        throw error
      })
    toast.show({ message: m[`done_${action}`], tone: 'success' })
    queryClient.setQueryData(campaignKeys.detail(id), { campaign: result.campaign })
    wantCounts(queryClient)
    void queryClient.invalidateQueries({ queryKey: campaignKeys.lists() })
    refreshAfterLifecycleChange(queryClient, id)
  }

  const dialog = pending ? (
    <ConfirmDialog
      open
      title={m[`confirmTitle_${pending.action}`]}
      consequence={m[`confirm_${pending.action}`]}
      confirmLabel={m[`action_${pending.action}`]}
      tone={pending.action === 'duplicate' ? 'primary' : 'danger'}
      onConfirm={async () => {
        await run(pending)
        setPending(null)
      }}
      onCancel={() => {
        setPending(null)
      }}
    />
  ) : null

  return { ask: setPending, dialog }
}
