import { MAX_TARGET_SEGMENTS } from '@ayumi-cx/core'
import { useId, useState } from 'react'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Button, Checkbox, Icon, IconButton, Skeleton, cx } from '../../ui/index.js'
import type { CampaignText } from './issues.js'
import { campaignMessages } from './messages.js'
import type { SegmentChoices } from './references.js'

export interface SegmentPickerProps {
  legend: string
  hint?: string
  selected: readonly string[]
  choices: SegmentChoices
  onChange: (ids: string[]) => void
  readOnly: boolean
  error: string | undefined
}

interface ChipText {
  label: string
  removeName: string
  missing: boolean
}

function chipText(id: string, choices: SegmentChoices, m: CampaignText): ChipText {
  const name = choices.segments.find((segment) => segment.id === id)?.name
  if (name !== undefined) return { label: name, removeName: name, missing: false }
  const missing = choices.readable && !choices.isPending
  return { label: missing ? interpolate(m.segmentMissing, { id }) : id, removeName: id, missing }
}

function SegmentChip({
  text,
  onRemove,
  m,
}: {
  text: ChipText
  onRemove: (() => void) | null
  m: CampaignText
}) {
  return (
    <li
      className={cx(
        'inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border pl-2.5 text-[13px] leading-5',
        text.missing ? 'border-danger text-danger' : 'border-line-strong bg-raised text-ink',
        onRemove ? 'pr-0.5' : 'pr-2.5',
      )}
    >
      <Icon name="segment" size={14} />
      <span className="min-w-0 break-words">{text.label}</span>
      {onRemove ? (
        <IconButton
          icon="x"
          label={interpolate(m.removeSegment, { name: text.removeName })}
          className="rounded-full"
          onClick={onRemove}
        />
      ) : null}
    </li>
  )
}

export function SegmentPicker({
  legend,
  hint,
  selected,
  choices,
  onChange,
  readOnly,
  error,
}: SegmentPickerProps) {
  const m = useMessages(campaignMessages)
  const listId = useId()
  const [open, setOpen] = useState(false)
  const full = selected.length >= MAX_TARGET_SEGMENTS
  const canChoose = !readOnly && choices.readable && !choices.isError

  function remove(id: string) {
    onChange(selected.filter((other) => other !== id))
  }

  return (
    <fieldset className="flex flex-col gap-2" aria-invalid={error ? true : undefined}>
      <legend className="text-sm font-semibold text-ink">{legend}</legend>
      {hint ? <p className="text-xs text-muted">{hint}</p> : null}
      {choices.isPending ? <Skeleton lines={1} /> : null}
      {choices.isError ? <p className="text-xs text-danger">{m.segmentsLoadFailed}</p> : null}
      {!choices.readable ? <p className="text-xs text-muted">{m.segmentsUnavailable}</p> : null}
      {selected.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {selected.map((id) => (
            <SegmentChip
              key={id}
              text={chipText(id, choices, m)}
              m={m}
              onRemove={
                readOnly
                  ? null
                  : () => {
                      remove(id)
                    }
              }
            />
          ))}
        </ul>
      ) : null}
      {canChoose && !choices.isPending ? (
        <div>
          <Button
            size="sm"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => {
              setOpen((current) => !current)
            }}
          >
            {m.chooseSegments}
          </Button>
          {open ? (
            <div id={listId} className="mt-2 flex flex-col gap-1 rounded-md border border-line p-2">
              {choices.segments.length === 0 ? <p className="text-xs text-muted">{m.noSegments}</p> : null}
              {choices.segments.map((segment) => {
                const checked = selected.includes(segment.id)
                return (
                  <Checkbox
                    key={segment.id}
                    label={segment.name}
                    checked={checked}
                    disabled={!checked && full}
                    onChange={(next) => {
                      onChange(next ? [...selected, segment.id] : selected.filter((id) => id !== segment.id))
                    }}
                  />
                )
              })}
            </div>
          ) : null}
        </div>
      ) : null}
      {full && !readOnly ? (
        <p className="text-xs text-muted">{interpolate(m.segmentsLimit, { max: MAX_TARGET_SEGMENTS })}</p>
      ) : null}
      {error ? <p className="text-xs font-semibold text-danger">{error}</p> : null}
    </fieldset>
  )
}
