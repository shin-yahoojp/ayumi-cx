import { useId, useState, type KeyboardEvent } from 'react'
import { interpolate, useMessages } from '../i18n/index.js'
import { Button } from './button.js'
import { TextInput } from './field.js'
import { Icon } from './icon.js'
import { uiMessages } from './messages.js'

export interface TagInputProps {
  label: string
  values: readonly string[]
  onChange: (values: string[]) => void
  suggestions?: readonly string[]
  maxTags?: number
  validate?: (value: string) => string | null
  hint?: string
  placeholder?: string
  disabled?: boolean
}

export function TagInput({
  label,
  values,
  onChange,
  suggestions = [],
  maxTags = Number.POSITIVE_INFINITY,
  validate,
  hint,
  placeholder,
  disabled = false,
}: TagInputProps) {
  const messages = useMessages(uiMessages)
  const id = useId()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const full = values.length >= maxTags

  function add() {
    const value = draft.trim()
    if (value.length === 0) return
    if (values.includes(value)) {
      setError(messages.tagDuplicate)
      return
    }
    if (full) {
      setError(interpolate(messages.tagLimit, { max: maxTags }))
      return
    }
    const problem = validate?.(value) ?? null
    if (problem) {
      setError(problem)
      return
    }
    setError(null)
    setDraft('')
    onChange([...values, value])
  }

  function remove(value: string) {
    onChange(values.filter((entry) => entry !== value))
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault()
      add()
      return
    }
    const last = values[values.length - 1]
    if (event.key === 'Backspace' && draft.length === 0 && last !== undefined) {
      event.preventDefault()
      remove(last)
    }
  }

  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ')
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold text-ink">
        {label}
      </label>
      {values.length > 0 ? (
        <ul aria-label={`${label}: ${messages.tagsAdded}`} className="flex flex-wrap gap-1.5">
          {values.map((value) => (
            <li
              key={value}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-subtle py-0.5 pr-1 pl-2.5 text-xs text-ink"
            >
              <span className="break-all">{value}</span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  remove(value)
                }}
                aria-label={interpolate(messages.removeTag, { tag: value })}
                className="relative inline-flex size-6 items-center justify-center rounded-full text-muted hover:text-ink max-md:size-7 max-md:before:absolute max-md:before:-inset-2 max-md:before:content-['']"
              >
                <Icon name="x" size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex gap-2">
        <TextInput
          id={id}
          value={draft}
          disabled={disabled || full}
          placeholder={placeholder}
          list={suggestions.length > 0 ? `${id}-suggestions` : undefined}
          autoComplete="off"
          aria-describedby={describedBy || undefined}
          aria-invalid={error ? true : undefined}
          onChange={(event) => {
            setDraft(event.target.value)
            setError(null)
          }}
          onKeyDown={onKeyDown}
        />
        <Button onClick={add} disabled={disabled || full || draft.trim().length === 0}>
          {messages.addTag}
        </Button>
      </div>
      {suggestions.length > 0 ? (
        <datalist id={`${id}-suggestions`}>
          {suggestions
            .filter((suggestion) => !values.includes(suggestion))
            .map((suggestion) => (
              <option key={suggestion} value={suggestion} />
            ))}
        </datalist>
      ) : null}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-xs font-semibold text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
