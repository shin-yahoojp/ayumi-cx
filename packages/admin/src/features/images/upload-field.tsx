import { useId, useRef } from 'react'
import { interpolate } from '../../i18n/index.js'
import { Notice, cx } from '../../ui/index.js'
import type { ImageText } from './messages.js'
import type { UploadResult } from './use-images.js'

const ACCEPTED_TYPES = 'image/png,image/jpeg,image/gif,image/webp'

const RESULT_TONES: Readonly<Record<UploadResult['tone'], string>> = {
  success: 'text-ink',
  neutral: 'text-muted',
  danger: 'text-danger font-semibold',
}

export interface UploadFieldProps {
  m: ImageText
  enabled: boolean
  busyName: string | null
  results: readonly UploadResult[]
  onFiles: (files: readonly File[]) => void
}

export function UploadField({ m, enabled, busyName, results, onFiles }: UploadFieldProps) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const hintId = `${id}-hint`
  const noticeId = `${id}-notice`
  if (!enabled) return <Notice tone="neutral">{m.uploadOff}</Notice>
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-[13px] leading-5 font-semibold text-ink">
        {m.uploadLabel}
      </label>
      <p id={hintId} className="text-xs text-muted">
        {m.uploadHint}
      </p>
      <input
        ref={input}
        id={id}
        type="file"
        accept={ACCEPTED_TYPES}
        multiple
        disabled={busyName !== null}
        aria-describedby={`${hintId} ${noticeId}`}
        className="block w-full text-sm text-ink file:mr-3 file:rounded-md file:border file:border-line-strong file:bg-raised file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-ink"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          if (input.current) input.current.value = ''
          if (files.length > 0) onFiles(files)
        }}
      />
      <div id={noticeId} className="flex flex-col gap-1 text-xs text-muted">
        <p>{m.publicNotice}</p>
        <p>{m.locationNotice}</p>
      </div>
      <p role="status" className="text-sm text-muted">
        {busyName === null ? '' : interpolate(m.uploading, { name: busyName })}
      </p>
      <div aria-live="polite">
        {results.length > 0 ? (
          <ul aria-label={m.uploadResults} className="flex flex-col gap-1 text-sm">
            {results.map((result) => (
              <li key={result.key} className={cx(RESULT_TONES[result.tone])}>
                {result.text}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  )
}
