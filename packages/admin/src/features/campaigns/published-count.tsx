import type { CampaignCounts } from '@ayumi-cx/core'
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { useApiClient } from '../../api/index.js'
import type { NavigationBadgeProps } from '../../app/index.js'
import { interpolate, useMessages } from '../../i18n/index.js'
import { campaignMessages } from './messages.js'
import { campaignKeys, navigationWantsCounts, refreshCounts } from './query-keys.js'

const LIST_PATH = '/campaigns'

export function PublishedCount({ id, rail }: NavigationBadgeProps) {
  const m = useMessages(campaignMessages)
  const client = useApiClient()
  const queryClient = useQueryClient()
  const { pathname } = useLocation()
  const onList = pathname === LIST_PATH
  const counts = useQuery<CampaignCounts>({ queryKey: campaignKeys.counts(), queryFn: skipToken }).data

  useEffect(() => {
    if (rail || onList || !navigationWantsCounts(queryClient)) return
    void refreshCounts(client, queryClient).catch(() => undefined)
  }, [client, queryClient, onList, rail, pathname])

  if (rail || counts === undefined) return <span id={id} hidden />
  return (
    <span id={id} className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal text-muted">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
      {interpolate(m.navPublished, { count: counts.published })}
    </span>
  )
}
