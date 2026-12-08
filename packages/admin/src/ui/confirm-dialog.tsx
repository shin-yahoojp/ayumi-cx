import { useId, useRef, useState, type ReactNode } from 'react'
import { interpolate, useMessages } from '../i18n/index.js'
import { Button } from './button.js'
import { Dialog } from './dialog.js'
import { describeError } from './errors.js'
import { TextInput } from './field.js'
import { uiMessages } from './messages.js'

export interface ConfirmDialogProps {
  open: boolean
  title: ReactNode
  consequence: ReactNode
  confirmLabel: string
  cancelLabel?: string
  tone?: 'danger' | 'primary'
  confirmWord?: string
  details?: ReactNode
  footerNote?: ReactNode
  onConfirm: () => unknown
  onCancel: () => void
}

function ConfirmBody({
  title,
  consequence,
  confirmLabel,
  cancelLabel,
  tone = 'danger',
  confirmWord,
  details,
  footerNote,
  onConfirm,
  onCancel,
}: Omit<ConfirmDialogProps, 'open'>) {
  const messages = useMessages(uiMessages)
  const inputId = useId()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const wordMatches = confirmWord === undefined || typed.trim() === confirmWord
  const hasBody = (details !== undefined && details !== null) || confirmWord !== undefined || error !== null

  async function confirm() {
    if (!wordMatches || busy) return
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
    } catch (caught) {
      setError(caught)
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      role="alertdialog"
      onClose={() => {
        if (!busy) onCancel()
      }}
      dismissible={!busy}
      initialFocusRef={tone === 'danger' ? cancelRef : undefined}
      title={title}
      description={consequence}
      footerNote={footerNote}
      footer={
        <>
          <Button ref={cancelRef} onClick={onCancel} disabled={busy}>
            {cancelLabel ?? messages.cancel}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            solid={tone === 'danger'}
            loading={busy}
            disabled={!wordMatches}
            onClick={() => {
              void confirm()
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {hasBody ? (
        <>
          {details}
          {confirmWord !== undefined ? (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                void confirm()
              }}
              className="flex flex-col gap-1"
            >
              <label htmlFor={inputId} className="text-sm font-semibold text-ink">
                {interpolate(messages.typeToConfirm, { word: confirmWord })}
              </label>
              <TextInput
                id={inputId}
                value={typed}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={typed.length > 0 && !wordMatches ? true : undefined}
                onChange={(event) => {
                  setTyped(event.target.value)
                }}
              />
              {typed.length > 0 && !wordMatches ? (
                <p className="text-xs text-danger">{messages.typeMismatch}</p>
              ) : null}
            </form>
          ) : null}
          {error !== null ? (
            <p role="alert" className="mt-3 text-sm font-semibold text-danger">
              {messages.actionFailed} {describeError(error, messages)}
            </p>
          ) : null}
        </>
      ) : null}
    </Dialog>
  )
}

export function ConfirmDialog({ open, ...rest }: ConfirmDialogProps) {
  if (!open) return null
  return <ConfirmBody {...rest} />
}
