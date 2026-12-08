import { useId, useState } from 'react'
import { useMessages } from '../i18n/index.js'
import { Button } from './button.js'
import { TextArea, TextInput } from './field.js'
import { uiMessages } from './messages.js'

export interface CopyFieldProps {
  label: string
  value: string
  multiline?: boolean
  hint?: string
}

type CopyStatus = 'idle' | 'copied' | 'failed'

export function CopyField({ label, value, multiline = false, hint }: CopyFieldProps) {
  const messages = useMessages(uiMessages)
  const id = useId()
  const [status, setStatus] = useState<CopyStatus>('idle')

  async function copy() {
    try {
      await window.navigator.clipboard.writeText(value)
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
  }

  const control = {
    id,
    value,
    readOnly: true,
    spellCheck: false,
    autoComplete: 'off',
    'aria-describedby': hint ? `${id}-hint` : undefined,
    onFocus: (event: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
      event.currentTarget.select()
    },
    className: 'font-mono text-xs',
  }

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[13px] leading-5 font-semibold text-ink">
        {label}
      </label>
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      <div className="flex items-start gap-2">
        {multiline ? <TextArea {...control} rows={6} /> : <TextInput {...control} />}
        <Button
          className="shrink-0 whitespace-nowrap"
          onClick={() => {
            void copy()
          }}
        >
          {messages.copy}
        </Button>
      </div>
      <p role="status" className="text-xs text-muted">
        {status === 'copied' ? messages.copied : status === 'failed' ? messages.copyFailed : ''}
      </p>
    </div>
  )
}
