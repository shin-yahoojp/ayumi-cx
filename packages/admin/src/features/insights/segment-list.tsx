import { segmentPageSchema, type Segment } from '@ayumi-cx/core'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { apiPath, isApiError, pageQuery, useApiClient, useCursorPager } from '../../api/index.js'
import { usePermissions } from '../../app/index.js'
import { interpolate, useMessages } from '../../i18n/index.js'
import {
  Button,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorState,
  Icon,
  Menu,
  PageHeader,
  Pagination,
  RelativeTime,
  Skeleton,
  TextInput,
  buttonClasses,
  useToast,
  type MenuItem,
} from '../../ui/index.js'
import { insightMessages, type InsightText } from './messages.js'
import { ruleOutline, segmentKeys } from './segment-model.js'

const MAX_SEARCH_UNITS = 120
const SEARCH_DELAY_MS = 250

function SearchForm({
  text,
  onText,
  onSubmit,
  messages,
}: {
  text: string
  onText: (text: string) => void
  onSubmit: () => void
  messages: InsightText
}) {
  return (
    <form
      role="search"
      aria-label={messages.segmentFilters}
      className="relative mb-3 w-[220px] max-md:w-full"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <Icon
        name="search"
        size={14}
        className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint"
      />
      <TextInput
        type="search"
        aria-label={messages.segmentSearch}
        placeholder={messages.segmentSearch}
        value={text}
        maxLength={MAX_SEARCH_UNITS}
        className="pl-8 max-md:h-11"
        onChange={(event) => {
          onText(event.target.value)
        }}
      />
    </form>
  )
}

function ruleSummary(segment: Segment, messages: InsightText): string {
  const outline = ruleOutline(segment.rule)
  if (outline.kinds.length === 0) return messages.segmentSummaryEmpty
  const mode = outline.op === 'and' ? messages.segmentModeAll : messages.segmentModeAny
  const kinds = outline.kinds.map((kind) => messages[`segmentKind_${kind}`])
  return `${mode}: ${kinds.join(', ')}`
}

function useSegmentRemoval(messages: InsightText) {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: (segment: Segment) =>
      client.requestNoContent('DELETE', apiPath`/segments/${segment.id}`, {
        query: { version: segment.version },
      }),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: segmentKeys.all })
      toast.show({ message: messages.segmentDeleted, tone: 'success' })
    },
    onError: (error) => {
      const message = isApiError(error, 'segment_in_use')
        ? messages.segmentInUseTitle
        : isApiError(error, 'version_conflict')
          ? messages.segmentConflictTitle
          : messages.segmentSaveFailed
      void queryClient.invalidateQueries({ queryKey: segmentKeys.all })
      toast.show({ message, tone: 'danger' })
    },
  })
}

export function SegmentList() {
  const messages = useMessages(insightMessages)
  const client = useApiClient()
  const navigate = useNavigate()
  const pager = useCursorPager()
  const { can } = usePermissions()
  const [removing, setRemoving] = useState<Segment | null>(null)
  const [searchText, setSearchText] = useState('')
  const [search, setSearch] = useState('')
  const headingRef = useRef<HTMLHeadingElement>(null)
  const removal = useSegmentRemoval(messages)
  const query = useQuery({
    queryKey: segmentKeys.list(search, pager.cursor),
    queryFn: ({ signal }) =>
      client.get('/segments', segmentPageSchema, {
        query: pageQuery(pager.cursor, undefined, { q: search === '' ? undefined : search }),
        signal,
      }),
    placeholderData: keepPreviousData,
  })

  const applySearch = (text: string) => {
    const next = text.trim().slice(0, MAX_SEARCH_UNITS)
    if (next === search) return
    setSearch(next)
    pager.reset()
  }
  useEffect(() => {
    const next = searchText.trim().slice(0, MAX_SEARCH_UNITS)
    if (next === search) return undefined
    const timer = setTimeout(() => {
      setSearch(next)
      pager.reset()
    }, SEARCH_DELAY_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [searchText, search, pager])
  const noSegments = query.data !== undefined && query.data.items.length === 0 && pager.pageIndex === 0
  const writable = can('segment:write')
  const createAction = writable ? (
    <Link to="/segments/new" className={buttonClasses('primary')}>
      {messages.segmentNew}
    </Link>
  ) : null

  const rowItems = (row: Segment): MenuItem[] => [
    {
      id: 'open',
      label: messages.segmentOpen,
      icon: 'segment',
      onSelect: () => {
        void navigate(`/segments/${row.id}`)
      },
    },
    ...(writable
      ? [
          {
            id: 'delete',
            label: messages.segmentDelete,
            icon: 'trash' as const,
            danger: true,
            onSelect: () => setRemoving(row),
          },
        ]
      : []),
  ]

  return (
    <>
      <PageHeader
        title={messages.segmentsTitle}
        description={messages.segmentsDescription}
        actions={createAction}
        headingRef={headingRef}
      />
      {query.isPending || query.isError || (search === '' && searchText === '' && noSegments) ? null : (
        <SearchForm
          text={searchText}
          onText={setSearchText}
          onSubmit={() => {
            applySearch(searchText)
          }}
          messages={messages}
        />
      )}
      {query.isPending ? (
        <Skeleton lines={5} />
      ) : query.isError ? (
        <ErrorState
          error={query.error}
          onRetry={() => {
            void query.refetch()
          }}
        />
      ) : noSegments && search !== '' ? (
        <EmptyState
          title={messages.segmentsNoMatchTitle}
          description={messages.segmentsNoMatchBody}
          action={
            <Button
              onClick={() => {
                setSearchText('')
                applySearch('')
              }}
            >
              {messages.segmentClearSearch}
            </Button>
          }
        />
      ) : noSegments ? (
        <EmptyState
          title={messages.segmentsEmptyTitle}
          description={messages.segmentsEmptyBody}
          action={createAction}
        />
      ) : (
        <>
          <DataTable<Segment>
            caption={messages.segmentsTitle}
            captionHidden
            rows={query.data.items}
            rowKey={(row) => row.id}
            columns={[
              {
                id: 'name',
                header: messages.segmentName,
                rowHeader: true,
                cell: (row) => (
                  <span className="flex min-w-0 flex-col">
                    <Link
                      to={`/segments/${row.id}`}
                      className="font-semibold text-accent underline-offset-2 hover:underline"
                    >
                      {row.name}
                    </Link>
                    {row.description ? (
                      <span className="truncate text-xs text-muted">{row.description}</span>
                    ) : null}
                  </span>
                ),
              },
              {
                id: 'rule',
                header: messages.segmentConditions,
                cell: (row) => <span className="text-muted">{ruleSummary(row, messages)}</span>,
              },
              {
                id: 'updated',
                header: messages.segmentUpdated,
                cell: (row) => <RelativeTime value={row.updatedAt} />,
              },
              {
                id: 'actions',
                header: messages.segmentMoreActions,
                align: 'end',
                cell: (row) => (
                  <Menu
                    label={interpolate(messages.segmentRowActions, { name: row.name })}
                    items={rowItems(row)}
                  />
                ),
              },
            ]}
          />
          <Pagination
            pageIndex={pager.pageIndex}
            hasPrevious={pager.hasPrevious}
            hasNext={query.data.nextCursor !== null}
            busy={query.isFetching}
            onPrevious={pager.previous}
            onNext={() => {
              pager.next(query.data.nextCursor)
            }}
          />
        </>
      )}
      {removing ? (
        <ConfirmDialog
          open
          title={interpolate(messages.segmentDeleteTitle, { name: removing.name })}
          consequence={messages.segmentDeleteConsequence}
          confirmLabel={messages.segmentDelete}
          onConfirm={async () => {
            const target = removing
            setRemoving(null)
            await removal
              .mutateAsync(target)
              .then(() => headingRef.current?.focus())
              .catch(() => undefined)
          }}
          onCancel={() => setRemoving(null)}
        />
      ) : null}
    </>
  )
}
