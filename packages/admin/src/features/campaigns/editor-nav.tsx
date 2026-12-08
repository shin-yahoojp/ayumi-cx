import { useId, useState } from 'react'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Icon, cx } from '../../ui/index.js'
import { campaignMessages } from './messages.js'
import type { DefinitionSection } from './model.js'
import { sectionLabel } from './review-panel.js'
import type { SectionMark, SectionNote, SectionRow } from './section-summary.js'

const NOTE_CLASSES: Record<Exclude<SectionNote, null>, string> = {
  problems: 'text-danger',
  differs: 'text-warning',
  changed: 'text-accent',
  unset: 'text-danger',
  unsetOptional: 'text-muted',
}

function MarkIcon({ mark }: { mark: SectionMark }) {
  if (mark === 'done') {
    return (
      <span className="mt-[3px] grid size-4 shrink-0 place-items-center rounded-full bg-ink text-canvas">
        <Icon name="check" size={12} />
      </span>
    )
  }
  if (mark === 'error') {
    return (
      <span className="mt-[3px] grid size-4 shrink-0 place-items-center rounded-full border-[1.5px] border-danger text-[11px] leading-none font-semibold text-danger">
        !
      </span>
    )
  }
  return (
    <span className="mt-[3px] size-4 shrink-0 rounded-full border-[1.5px] border-dashed border-line-strong" />
  )
}

function RowBody({ row, label }: { row: SectionRow; label: string }) {
  return (
    <>
      <MarkIcon mark={row.mark} />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2">
          <span className="text-sm leading-[22px]">{label}</span>
          {row.note && row.noteText ? (
            <span className={cx('text-xs leading-4 font-semibold', NOTE_CLASSES[row.note])}>
              {row.note === 'changed' ? '● ' : ''}
              {row.noteText}
            </span>
          ) : null}
        </span>
        {row.summary ? (
          <span className="block truncate text-xs leading-4 font-normal text-muted">{row.summary}</span>
        ) : null}
      </span>
    </>
  )
}

export interface EditorNavProps {
  rows: readonly SectionRow[]
  current: DefinitionSection
  onJump: (section: DefinitionSection) => void
  onFix: (section: DefinitionSection) => void
  showReadiness: boolean
  missing: readonly DefinitionSection[]
}

export function EditorNav({ rows, current, onJump, onFix, showReadiness, missing }: EditorNavProps) {
  const m = useMessages(campaignMessages)
  const listId = useId()
  const [open, setOpen] = useState(false)
  const currentRow = rows.find((row) => row.section === current) ?? rows[0]
  const done = rows.filter((row) => row.mark === 'done').length

  return (
    <nav
      aria-label={m.sectionsNav}
      className="relative border-b border-line bg-canvas md:overflow-y-auto md:border-r md:border-b-0 md:px-3 md:py-4"
    >
      {currentRow ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => {
            setOpen(!open)
          }}
          className="flex min-h-14 w-full items-center gap-2 px-4 py-1.5 text-left md:hidden"
        >
          <RowBody row={currentRow} label={sectionLabel(currentRow.section, m)} />
          <Icon name="chevDown" size={16} className={cx('text-muted', open && 'rotate-180')} />
        </button>
      ) : null}
      <p className="mb-1.5 px-2 text-xs leading-5 text-muted max-md:hidden">{m.sectionsNav}</p>
      <ol id={listId} className={cx('grid gap-0.5', !open && 'max-md:hidden')}>
        {rows.map((row) => {
          const active = row.section === current
          return (
            <li key={row.section}>
              <button
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => {
                  setOpen(false)
                  onJump(row.section)
                }}
                className={cx(
                  'flex w-full items-start gap-2 rounded-lg px-2 py-[7px] text-left max-md:min-h-11 max-md:px-4',
                  active
                    ? 'bg-raised font-semibold shadow-[0_0_0_1px_var(--color-line)]'
                    : 'font-normal hover:bg-subtle',
                )}
              >
                <RowBody row={row} label={sectionLabel(row.section, m)} />
              </button>
            </li>
          )
        })}
      </ol>
      <div className="max-md:hidden">
        <p className="mx-2 mt-3 border-t border-line pt-3 text-[13px]">
          {interpolate(m.sectionsProgress, { done, total: rows.length })}
        </p>
        {showReadiness ? <Readiness missing={missing} onFix={onFix} /> : null}
      </div>
    </nav>
  )
}

function Readiness({
  missing,
  onFix,
}: {
  missing: readonly DefinitionSection[]
  onFix: (section: DefinitionSection) => void
}) {
  const m = useMessages(campaignMessages)
  if (missing.length === 0) {
    return (
      <div className="mt-3 rounded-lg bg-success-soft px-3 py-2.5 text-[13px] leading-5">
        <p className="flex items-center gap-1.5 font-semibold text-success">
          <Icon name="check" size={14} />
          {m.readyTitle}
        </p>
        <p>{m.readyBody}</p>
      </div>
    )
  }
  return (
    <div className="mt-3 rounded-lg bg-warning-soft px-3 py-2.5 text-[13px] leading-5">
      <p className="flex items-center gap-1.5 font-semibold text-warning">
        <Icon name="alert" size={14} />
        {interpolate(m.notReadyTitle, { count: missing.length })}
      </p>
      <ul>
        {missing.map((section) => (
          <li key={section}>
            <button
              type="button"
              onClick={() => {
                onFix(section)
              }}
              className="inline-flex min-h-6 items-center text-ink underline"
            >
              {sectionLabel(section, m)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
