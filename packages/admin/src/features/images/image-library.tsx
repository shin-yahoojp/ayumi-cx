import type { Image, ImageList } from '@ayumi-cx/core'
import { useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { isApiError, useApiClient, useCursorPager } from '../../api/index.js'
import { usePermissions } from '../../app/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import {
  Badge,
  Button,
  ConfirmDialog,
  DataTable,
  Dialog,
  EmptyState,
  ErrorState,
  Menu,
  PageHeader,
  Pagination,
  RelativeTime,
  Skeleton,
  describeError,
  uiMessages,
  useToast,
  type MenuItem,
} from '../../ui/index.js'
import { deleteImage, imageKeys } from './image-api.js'
import { imageMessages, type ImageText } from './messages.js'
import { UploadField } from './upload-field.js'
import { formatBytes, useImagePage, useImageUploads } from './use-images.js'

interface InUse {
  image: Image
  campaigns: readonly string[]
}

export function UsageSummary({ list, m }: { list: ImageList; m: ImageText }) {
  const format = useFormatters()
  return (
    <p role="status" className="text-sm text-muted">
      {interpolate(m.usage, {
        count: format.number(list.usage.count),
        maxCount: format.number(list.limits.maxCount),
        used: formatBytes(list.usage.bytes, m, format),
        total: formatBytes(list.limits.maxTotalBytes, m, format),
        file: formatBytes(list.limits.maxFileBytes, m, format),
        side: format.number(list.limits.maxSide),
      })}
    </p>
  )
}

export function ImageThumbnail({ image }: { image: Image }) {
  return (
    <img
      src={image.url}
      alt={image.name}
      width={image.width}
      height={image.height}
      loading="lazy"
      decoding="async"
      className="h-16 w-16 rounded border border-line bg-subtle object-contain"
    />
  )
}

function InUseDialog({
  inUse,
  canForce,
  m,
  onForce,
  onClose,
}: {
  inUse: InUse
  canForce: boolean
  m: ImageText
  onForce: () => Promise<void>
  onClose: () => void
}) {
  const ui = useMessages(uiMessages)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  return (
    <Dialog
      open
      role="alertdialog"
      onClose={onClose}
      title={interpolate(m.inUseTitle, { name: inUse.image.name })}
      description={m.inUseBody}
      footer={
        <>
          <Button onClick={onClose}>{m.closeAction}</Button>
          {canForce ? (
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                setBusy(true)
                setError(null)
                onForce()
                  .catch((caught: unknown) => {
                    setError(caught)
                  })
                  .finally(() => {
                    setBusy(false)
                  })
              }}
            >
              {m.forceAction}
            </Button>
          ) : null}
        </>
      }
    >
      <ul className="flex flex-col gap-1 text-sm">
        {inUse.campaigns.map((id) => (
          <li key={id}>
            <Link
              to={`/campaigns/${id}`}
              className="font-mono text-accent underline-offset-2 hover:underline"
            >
              {id}
            </Link>
          </li>
        ))}
      </ul>
      {canForce ? <p className="mt-3 text-sm text-ink">{m.forceConsequence}</p> : null}
      {error !== null ? (
        <p role="alert" className="mt-3 text-sm font-semibold text-danger">
          {describeError(error, ui)}
        </p>
      ) : null}
    </Dialog>
  )
}

function useImageRemoval(m: ImageText) {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const toast = useToast()
  return async (image: Image, force: boolean) => {
    try {
      await deleteImage(client, image, force)
      toast.show({ message: m.deleted, tone: 'success' })
    } finally {
      await queryClient.invalidateQueries({ queryKey: imageKeys.all })
    }
  }
}

function rowItems(
  image: Image,
  m: ImageText,
  writable: boolean,
  copy: (image: Image) => void,
  remove: (image: Image) => void,
) {
  const items: MenuItem[] = []
  if (image.state === 'stored')
    items.push({ id: 'copy', label: m.copyAddress, icon: 'copy', onSelect: () => copy(image) })
  if (writable)
    items.push({
      id: 'delete',
      label: m.deleteAction,
      icon: 'trash',
      danger: true,
      onSelect: () => remove(image),
    })
  return items
}

export function ImageLibrary() {
  const m = useMessages(imageMessages)
  const format = useFormatters()
  const toast = useToast()
  const pager = useCursorPager()
  const { can } = usePermissions()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [removing, setRemoving] = useState<Image | null>(null)
  const [inUse, setInUse] = useState<InUse | null>(null)
  const query = useImagePage(pager)
  const uploads = useImageUploads(m)
  const remove = useImageRemoval(m)
  const writable = can('campaign:write')

  const copy = (image: Image) => {
    navigator.clipboard
      .writeText(image.url)
      .then(() => toast.show({ message: m.addressCopied, tone: 'success' }))
      .catch(() => toast.show({ message: m.copyFailed, tone: 'danger' }))
  }

  return (
    <>
      <PageHeader title={m.title} description={m.description} headingRef={headingRef} />
      {query.isPending ? (
        <Skeleton lines={5} />
      ) : query.isError ? (
        <ErrorState
          error={query.error}
          onRetry={() => {
            void query.refetch()
          }}
        />
      ) : (
        <div className="flex flex-col gap-6">
          <UsageSummary list={query.data} m={m} />
          {writable ? (
            <UploadField
              m={m}
              enabled={query.data.limits.maxTotalBytes > 0}
              busyName={uploads.busyName}
              results={uploads.results}
              onFiles={(files) => {
                void uploads.upload(files)
              }}
            />
          ) : null}
          {query.data.items.length === 0 && pager.pageIndex === 0 ? (
            <EmptyState title={m.emptyTitle} description={m.emptyBody} />
          ) : (
            <div>
              <DataTable<Image>
                caption={m.title}
                captionHidden
                rows={query.data.items}
                rowKey={(row) => row.id}
                columns={[
                  {
                    id: 'preview',
                    header: m.columnPreview,
                    cell: (row) =>
                      row.state === 'stored' ? (
                        <ImageThumbnail image={row} />
                      ) : (
                        <Badge tone="warning">{m.notReady}</Badge>
                      ),
                  },
                  {
                    id: 'name',
                    header: m.columnName,
                    rowHeader: true,
                    cell: (row) => <span className="break-all">{row.name}</span>,
                  },
                  {
                    id: 'size',
                    header: m.columnSize,
                    cell: (row) =>
                      interpolate(m.sizeValue, {
                        type: row.type.toUpperCase(),
                        width: format.number(row.width),
                        height: format.number(row.height),
                      }),
                  },
                  { id: 'file', header: m.columnFile, cell: (row) => formatBytes(row.bytes, m, format) },
                  {
                    id: 'uploaded',
                    header: m.columnUploaded,
                    cell: (row) => <RelativeTime value={row.createdAt} />,
                  },
                  {
                    id: 'actions',
                    header: m.columnActions,
                    align: 'end',
                    cell: (row) => {
                      const items = rowItems(row, m, writable, copy, setRemoving)
                      return items.length === 0 ? null : (
                        <Menu label={interpolate(m.rowActions, { name: row.name })} items={items} />
                      )
                    },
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
            </div>
          )}
        </div>
      )}
      {removing ? (
        <ConfirmDialog
          open
          title={interpolate(m.deleteTitle, { name: removing.name })}
          consequence={m.deleteConsequence}
          confirmLabel={m.deleteAction}
          onConfirm={async () => {
            const target = removing
            try {
              await remove(target, false)
              setRemoving(null)
              headingRef.current?.focus()
            } catch (error) {
              if (!isApiError(error, 'image_in_use')) throw error
              setRemoving(null)
              setInUse({ image: target, campaigns: error.details.map((detail) => detail.message) })
            }
          }}
          onCancel={() => setRemoving(null)}
        />
      ) : null}
      {inUse ? (
        <InUseDialog
          inUse={inUse}
          canForce={can('campaign:archive')}
          m={m}
          onClose={() => setInUse(null)}
          onForce={async () => {
            await remove(inUse.image, true)
            setInUse(null)
            headingRef.current?.focus()
          }}
        />
      ) : null}
    </>
  )
}
