import { eventNamesResponseSchema, segmentPageSchema, type Segment } from '@ayumi-cx/core'
import { useQuery } from '@tanstack/react-query'
import { collectPages, pageQuery, useApiClient } from '../../api/index.js'
import { usePermissions } from '../../app/index.js'

const SEGMENT_PAGE_LIMIT = 100
const MAX_SEGMENT_PAGES = 5

export interface SegmentChoices {
  readable: boolean
  segments: readonly Segment[]
  isPending: boolean
  isError: boolean
}

export function useSegmentChoices(): SegmentChoices {
  const client = useApiClient()
  const { can } = usePermissions()
  const readable = can('segment:read')
  const query = useQuery({
    queryKey: ['campaigns', 'segment-choices'],
    enabled: readable,
    queryFn: ({ signal }) =>
      collectPages(
        (cursor, pageSignal) =>
          client.get('/segments', segmentPageSchema, {
            query: pageQuery(cursor, SEGMENT_PAGE_LIMIT),
            signal: pageSignal,
          }),
        { signal, maxPages: MAX_SEGMENT_PAGES },
      ),
  })
  return {
    readable,
    segments: query.data?.items ?? [],
    isPending: readable && query.isPending,
    isError: query.isError,
  }
}

export function useEventNameSuggestions(): readonly string[] {
  const client = useApiClient()
  const { can } = usePermissions()
  const query = useQuery({
    queryKey: ['campaigns', 'event-names'],
    enabled: can('segment:read'),
    queryFn: ({ signal }) => client.get('/event-names', eventNamesResponseSchema, { signal }),
  })
  return query.data?.items.map((item) => item.name) ?? []
}
