import type { PushCampaignStatus, PushCampaignSummary } from '@ayumi-cx/core'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useApiClient, useCursorPager } from '../../api/index.js'
import { usePermissions } from '../../app/index.js'
import { useFormatters, useMessages } from '../../i18n/index.js'
import {
  Badge,
  DataTable,
  EmptyState,
  ErrorState,
  PageHeader,
  Pagination,
  Segmented,
  Skeleton,
  buttonClasses,
  type Tone,
} from '../../ui/index.js'
import { pushMessages, type PushText } from './messages.js'
import { listPush, pushKeys } from './push-api.js'

const STATUS_TONES: Record<PushCampaignStatus, Tone> = {
  draft: 'neutral',
  in_review: 'warning',
  scheduled: 'accent',
  sending: 'accent',
  sent: 'success',
  stopped: 'neutral',
  failed: 'danger',
  archived: 'neutral',
}

export function PushStatusBadge({ status, messages }: { status: PushCampaignStatus; messages: PushText }) {
  return <Badge tone={STATUS_TONES[status]}>{messages[`status_${status}`]}</Badge>
}

export function PushList() {
  const messages = useMessages(pushMessages)
  const format = useFormatters()
  const client = useApiClient()
  const pager = useCursorPager()
  const { can } = usePermissions()
  const [archived, setArchived] = useState(false)
  const query = useQuery({
    queryKey: pushKeys.list(archived, pager.cursor),
    queryFn: ({ signal }) => listPush(client, archived, pager.cursor, signal),
    placeholderData: keepPreviousData,
  })
  const columns = [
    {
      id: 'name',
      header: messages.columnName,
      rowHeader: true,
      cell: (row: PushCampaignSummary) => (
        <Link to={`/push/${row.id}`} className="font-medium text-accent-strong hover:underline">
          {row.name}
        </Link>
      ),
    },
    {
      id: 'status',
      header: messages.columnStatus,
      cell: (row: PushCampaignSummary) => <PushStatusBadge status={row.status} messages={messages} />,
    },
    {
      id: 'platforms',
      header: messages.columnPlatforms,
      cell: (row: PushCampaignSummary) =>
        row.platforms.map((platform) => messages[`platform_${platform}`]).join(', '),
    },
    { id: 'due', header: messages.columnDue, cell: (row: PushCampaignSummary) => format.dateTime(row.dueAt) },
    {
      id: 'updated',
      header: messages.columnUpdated,
      cell: (row: PushCampaignSummary) => format.dateTime(row.updatedAt),
    },
  ]
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={messages.title}
        description={messages.description}
        actions={
          can('campaign:write') ? (
            <Link to="/push/new" className={buttonClasses('primary')}>
              {messages.newPush}
            </Link>
          ) : null
        }
      />
      <Segmented
        label={messages.columnStatus}
        value={archived ? 'archived' : 'active'}
        options={[
          { value: 'active', label: messages.title },
          { value: 'archived', label: messages.status_archived },
        ]}
        onChange={(value) => {
          setArchived(value === 'archived')
          pager.reset()
        }}
      />
      {query.isPending ? (
        <Skeleton />
      ) : query.isError ? (
        <ErrorState title={messages.loadFailed} error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <DataTable
            caption={messages.title}
            captionHidden
            columns={columns}
            rows={query.data.items}
            rowKey={(row) => row.id}
            empty={<EmptyState title={messages.emptyTitle} description={messages.emptyBody} />}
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
    </div>
  )
}
