import type { Image } from '@ayumi-cx/core'
import { useState } from 'react'
import { useCursorPager } from '../../api/index.js'
import { usePermissions } from '../../app/index.js'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Button, Dialog, ErrorState, Pagination, Skeleton, TextField } from '../../ui/index.js'
import { ImageThumbnail, UsageSummary } from './image-library.js'
import { altProblem, imageSnippet, MAX_ALT_UNITS } from './image-snippet.js'
import { imageMessages, type ImageText } from './messages.js'
import { UploadField } from './upload-field.js'
import { useImagePage, useImageUploads } from './use-images.js'

export interface ImagePickerProps {
  onInsert: (snippet: string) => boolean
  onClose: () => void
}

function altError(alt: string, m: ImageText): string | null {
  const problem = altProblem(alt)
  return problem === null ? null : interpolate(m[`alt_${problem}`], { max: MAX_ALT_UNITS })
}

function ImageChoices({
  images,
  m,
  onChoose,
}: {
  images: readonly Image[]
  m: ImageText
  onChoose: (image: Image) => void
}) {
  if (images.length === 0) return <p className="text-sm text-muted">{m.pickerEmpty}</p>
  return (
    <ul aria-label={m.pickerList} className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-3">
      {images.map((image) => (
        <li key={image.id}>
          <button
            type="button"
            aria-label={interpolate(m.pickerChoose, { name: image.name })}
            className="flex w-full flex-col items-center gap-1 rounded-md border border-line p-2 text-xs text-muted hover:border-accent focus-visible:outline-3 focus-visible:outline-focus"
            onClick={() => {
              onChoose(image)
            }}
          >
            <ImageThumbnail image={image} />
            <span className="w-full truncate">{image.name}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

export function ImagePicker({ onInsert, onClose }: ImagePickerProps) {
  const m = useMessages(imageMessages)
  const pager = useCursorPager()
  const { can } = usePermissions()
  const [alt, setAlt] = useState('')
  const [failed, setFailed] = useState(false)
  const query = useImagePage(pager)
  const uploads = useImageUploads(m)
  const problem = altError(alt, m)

  const choose = (image: Image) => {
    if (problem !== null) return
    if (onInsert(imageSnippet(image, alt))) {
      onClose()
      return
    }
    setFailed(true)
  }

  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={m.pickerTitle}
      description={m.pickerDescription}
      footer={<Button onClick={onClose}>{m.closeAction}</Button>}
    >
      <div className="flex flex-col gap-4">
        <TextField
          label={m.altLabel}
          hint={m.altHint}
          value={alt}
          maxLength={MAX_ALT_UNITS + 1}
          error={problem}
          onChange={(event) => {
            setAlt(event.target.value)
          }}
        />
        {failed ? (
          <p role="alert" className="text-sm font-semibold text-danger">
            {m.insertFailed}
          </p>
        ) : null}
        {query.isPending ? (
          <Skeleton lines={3} />
        ) : query.isError ? (
          <ErrorState
            error={query.error}
            onRetry={() => {
              void query.refetch()
            }}
          />
        ) : (
          <>
            <ImageChoices
              images={query.data.items.filter((image) => image.state === 'stored')}
              m={m}
              onChoose={choose}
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
            {can('campaign:write') ? (
              <>
                <UsageSummary list={query.data} m={m} />
                <UploadField
                  m={m}
                  enabled={query.data.limits.maxTotalBytes > 0}
                  busyName={uploads.busyName}
                  results={uploads.results}
                  onFiles={(files) => {
                    void uploads.upload(files)
                  }}
                />
              </>
            ) : null}
          </>
        )}
        <p className="text-xs text-muted">{m.deviceNote}</p>
      </div>
    </Dialog>
  )
}
