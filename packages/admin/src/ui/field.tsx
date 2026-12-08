import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import { useMessages } from '../i18n/index.js'
import { cx } from './cx.js'
import { Icon } from './icon.js'
import { uiMessages } from './messages.js'

export interface ControlProps {
  id: string
  'aria-describedby'?: string
  'aria-invalid'?: true
  required?: boolean
}

export interface FieldProps {
  label: ReactNode
  hint?: ReactNode
  error?: string | null | undefined
  required?: boolean
  id?: string
  className?: string
  children: (control: ControlProps) => ReactNode
}

export const controlClasses = cx(
  'block w-full rounded-md border border-line-strong bg-raised px-[9px] py-1.5 text-sm text-ink',
  'placeholder:text-muted disabled:cursor-not-allowed disabled:border-transparent disabled:bg-subtle disabled:text-faint',
  'aria-[invalid=true]:border-danger',
)

export function Field({ label, hint, error, required = false, id, className, children }: FieldProps) {
  const messages = useMessages(uiMessages)
  const generated = useId()
  const controlId = id ?? `field-${generated}`
  const hintId = hint ? `${controlId}-hint` : undefined
  const errorId = error ? `${controlId}-error` : undefined
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined
  return (
    <div className={cx('flex flex-col gap-1', className)}>
      <label htmlFor={controlId} className="text-[13px] leading-5 font-semibold text-ink">
        {label}
        {required ? <span className="ml-1 text-xs font-normal text-muted">({messages.required})</span> : null}
      </label>
      {hint ? (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {children({
        id: controlId,
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        ...(error ? { 'aria-invalid': true as const } : {}),
        ...(required ? { required: true } : {}),
      })}
      {error ? (
        <p id={errorId} className="flex items-start gap-1 text-xs font-semibold text-danger">
          <Icon name="alert" size={12} className="mt-0.5" />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  )
}

export function TextInput({
  className,
  ref,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input ref={ref} {...rest} className={cx(controlClasses, 'h-8', className)} />
}

export function TextArea({
  className,
  ref,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  return <textarea ref={ref} {...rest} className={cx(controlClasses, 'min-h-20', className)} />
}

export interface SelectOption<V extends string = string> {
  value: V
  label: string
  disabled?: boolean
}

export interface SelectProps<V extends string> extends Omit<
  SelectHTMLAttributes<HTMLSelectElement>,
  'onChange' | 'value'
> {
  value: V
  options: readonly SelectOption<V>[]
  onValueChange: (value: V) => void
}

export function Select<V extends string>({
  value,
  options,
  onValueChange,
  className,
  ...rest
}: SelectProps<V>) {
  return (
    <span className="relative flex w-full has-[select.w-auto]:w-auto">
      <select
        {...rest}
        value={value}
        onChange={(event) => {
          const chosen = options.find((option) => option.value === event.target.value)
          if (chosen) onValueChange(chosen.value)
        }}
        className={cx(controlClasses, 'h-8 appearance-none py-0 pr-8', className)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      <Icon
        name="chevDown"
        className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-muted"
      />
    </span>
  )
}

type FieldShellProps = Omit<FieldProps, 'children'>

export function TextField({
  label,
  hint,
  error,
  required,
  id,
  className,
  ...input
}: FieldShellProps &
  Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'className' | 'required'> & {
    ref?: Ref<HTMLInputElement>
  }) {
  return (
    <Field {...{ label, hint, error, required, id, className }}>
      {(control) => <TextInput {...input} {...control} />}
    </Field>
  )
}

export function TextAreaField({
  label,
  hint,
  error,
  required,
  id,
  className,
  ...input
}: FieldShellProps & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id' | 'className' | 'required'>) {
  return (
    <Field {...{ label, hint, error, required, id, className }}>
      {(control) => <TextArea {...input} {...control} />}
    </Field>
  )
}

export function SelectField<V extends string>({
  label,
  hint,
  error,
  required,
  id,
  className,
  ...select
}: FieldShellProps & Omit<SelectProps<V>, 'id' | 'className' | 'required'>) {
  return (
    <Field {...{ label, hint, error, required, id, className }}>
      {(control) => <Select {...select} {...control} />}
    </Field>
  )
}
