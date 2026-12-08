import { campaignSummaryPageSchema, type CampaignCounts } from '@ayumi-cx/core'
import type { QueryClient } from '@tanstack/react-query'
import type { ApiClient } from '../../api/index.js'

export const campaignKeys = {
  all: () => ['campaigns'] as const,
  lists: () => ['campaigns', 'list'] as const,
  list: (status: string, search: string, cursor: string | null) =>
    ['campaigns', 'list', status, search, cursor] as const,
  counts: () => ['campaigns', 'counts'] as const,
  detail: (id: string) => ['campaigns', 'detail', id] as const,
  live: (id: string) => ['campaigns', 'live', id] as const,
}

export function refreshAfterLifecycleChange(queryClient: QueryClient, campaignId: string): void {
  void queryClient.resetQueries({ queryKey: ['analytics', 'campaigns'] })
  void queryClient.resetQueries({ queryKey: ['analytics', 'campaign', campaignId] })
  void queryClient.resetQueries({ queryKey: campaignKeys.live(campaignId) })
  void queryClient.invalidateQueries({ queryKey: ['installation'] })
}

export function countsWanted(queryClient: QueryClient): boolean {
  const state = queryClient.getQueryState(campaignKeys.counts())
  return state?.data === undefined || state.isInvalidated
}

export function navigationWantsCounts(queryClient: QueryClient): boolean {
  const state = queryClient.getQueryState(campaignKeys.counts())
  if (!state) return true
  if (state.fetchStatus !== 'idle') return false
  if (state.dataUpdateCount === 0 && state.errorUpdateCount === 0) return true
  return state.status === 'success' && state.isInvalidated
}

export function wantCounts(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: campaignKeys.counts(), refetchType: 'none' })
}

export function keepCounts(queryClient: QueryClient, counts: CampaignCounts): void {
  queryClient.setQueryData(campaignKeys.counts(), counts)
}

export function refreshCounts(client: ApiClient, queryClient: QueryClient): Promise<CampaignCounts> {
  return queryClient.query({
    queryKey: campaignKeys.counts(),
    queryFn: async ({ signal }) => {
      const page = await client.get('/campaigns', campaignSummaryPageSchema, {
        query: { limit: 1, counts: true },
        signal,
      })
      if (!page.counts) throw new Error('The answer carries no counts.')
      return page.counts
    },
    staleTime: 0,
    retry: false,
  })
}
