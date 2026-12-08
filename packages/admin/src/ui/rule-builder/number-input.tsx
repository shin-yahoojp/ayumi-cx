import { useId, useState } from 'react'
import { interpolate, useMessages } from '../../i18n/index.js'
import { TextInput } from '../field.js'
import { ruleMessages } from './messages.js'

export interface BoundedNumberInputProps {
  label: string
  value: number
  onChange: (value: number) => void
  min: number
  max: number
  integer?: boolean
  disabled?: boolean
}

export function parseBounded(text: string, min: number, max: number, integer: boolean): number | null {
  const trimmed = text.trim()
  if (trimmed.length === 0) return null
  const value = Number(trimmed)
  if (!Number.isFinite(value) || (integer && !Number.isInteger(value))) return null
  return value >= min && value <= max ? value : null
}

export function BoundedNumberInput({
  label,
  value,
  onChange,
  min,
  max,
  integer = true,
  disabled,
}: BoundedNumberInputProps) {
  const messages = useMessages(ruleMessages)
  const id = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const draftValue = draft === null ? null : parseBounded(draft, min, max, integer)
  const invalid = draft !== null && draftValue === null
  const shown = draft !== null && (invalid || draftValue === value) ? draft : String(value)
  const bounded = max < Number.MAX_SAFE_INTEGER
  const problem = !integer
    ? messages.numberInvalid
    : bounded
      ? interpolate(messages.numberRange, { min, max })
      : interpolate(messages.numberMin, { min })
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted">
        {label}
      </label>
      <TextInput
        id={id}
        inputMode={integer ? 'numeric' : 'decimal'}
        value={shown}
        disabled={disabled}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        className="w-28"
        onChange={(event) => {
          const parsed = parseBounded(event.target.value, min, max, integer)
          setDraft(event.target.value)
          if (parsed !== null) onChange(parsed)
        }}
        onBlur={() => {
          if (!invalid) setDraft(null)
        }}
      />
      {invalid ? (
        <p id={`${id}-error`} className="text-xs font-semibold text-danger">
          {problem}
        </p>
      ) : null}
    </div>
  )
}
