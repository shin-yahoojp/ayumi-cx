import { useId, useState, type ReactNode } from 'react'
import { Checkbox, TextField } from '../../ui/index.js'

const INTEGER_PATTERN = /^-?\d{1,10}$/

function textOf(value: number | undefined): string {
  return value === undefined || Number.isNaN(value) ? '' : String(value)
}

export function parseInteger(text: string): number {
  const trimmed = text.trim()
  return INTEGER_PATTERN.test(trimmed) ? Number(trimmed) : Number.NaN
}

export interface NumberFieldProps {
  label: string
  value: number | undefined
  onChange: (value: number | undefined) => void
  optional?: boolean
  min?: number
  max?: number
  hint?: string
  error?: string | undefined
  disabled?: boolean
  required?: boolean
}

export function NumberField({
  label,
  value,
  onChange,
  optional = false,
  min,
  max,
  hint,
  error,
  disabled,
  required,
}: NumberFieldProps) {
  const [text, setText] = useState(() => textOf(value))
  const agrees = Object.is(parseInteger(text), value) || (value === undefined && text.trim() === '')
  const shown = agrees ? text : textOf(value)
  return (
    <TextField
      label={label}
      hint={hint}
      error={error}
      required={required}
      disabled={disabled}
      inputMode="numeric"
      min={min}
      max={max}
      value={shown}
      onChange={(event) => {
        const next = event.target.value
        setText(next)
        onChange(optional && next.trim() === '' ? undefined : parseInteger(next))
      }}
    />
  )
}

export interface CheckboxGroupProps<V extends string> {
  legend: ReactNode
  values: readonly V[]
  options: readonly { value: V; label: string }[]
  onChange: (values: V[]) => void
  disabled?: boolean
  error?: string | undefined
  hint?: ReactNode
}

export function CheckboxGroup<V extends string>({
  legend,
  values,
  options,
  onChange,
  disabled,
  error,
  hint,
}: CheckboxGroupProps<V>) {
  const id = useId()
  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ')
  return (
    <fieldset
      disabled={disabled}
      aria-describedby={describedBy || undefined}
      aria-invalid={error ? true : undefined}
      className="flex flex-col gap-2"
    >
      <legend className="mb-1 text-sm font-semibold text-ink">{legend}</legend>
      <div className="flex flex-row flex-wrap gap-x-4 gap-y-2">
        {options.map((option) => (
          <Checkbox
            key={option.value}
            label={option.label}
            checked={values.includes(option.value)}
            disabled={disabled}
            onChange={(checked) => {
              const next = checked
                ? options
                    .map((item) => item.value)
                    .filter((item) => item === option.value || values.includes(item))
                : values.filter((item) => item !== option.value)
              onChange(next)
            }}
          />
        ))}
      </div>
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
    </fieldset>
  )
}

export function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null
  return <p className="text-xs font-semibold text-danger">{message}</p>
}

export function FactList({ facts }: { facts: readonly (readonly [label: string, value: ReactNode])[] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,160px)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
      {facts.map(([label, value], index) => (
        <div key={`${index}-${label}`} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 break-words text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  )
}
