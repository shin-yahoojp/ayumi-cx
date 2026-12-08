import { useId, type ReactNode } from 'react'
import { useMessages } from '../i18n/index.js'
import { cx } from './cx.js'
import { uiMessages } from './messages.js'

const CHOICE_BASE = cx(
  'mt-1 size-4 shrink-0 appearance-none border border-line-strong bg-raised',
  'checked:border-accent checked:bg-accent',
  "relative checked:after:absolute checked:after:content-['']",
  'disabled:cursor-not-allowed disabled:border-transparent disabled:bg-subtle',
)
const CHECKBOX_CLASSES = cx(
  CHOICE_BASE,
  'rounded-[4px]',
  'checked:after:top-px checked:after:left-[4px] checked:after:h-[9px] checked:after:w-[5px]',
  'checked:after:rotate-45 checked:after:border-r-2 checked:after:border-b-2 checked:after:border-on-accent',
)
const RADIO_CLASSES = cx(
  CHOICE_BASE,
  'rounded-full',
  'checked:after:top-1/2 checked:after:left-1/2 checked:after:size-1.5 checked:after:-translate-1/2',
  'checked:after:rounded-full checked:after:bg-on-accent',
)
const LABEL_CLASSES = 'inline-block min-h-6 text-sm leading-6 text-ink max-md:min-h-11 max-md:leading-[44px]'

export interface CheckboxProps {
  label: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  hint?: ReactNode
  disabled?: boolean
  name?: string
}

export function Checkbox({ label, checked, onChange, hint, disabled, name }: CheckboxProps) {
  const id = useId()
  return (
    <div className="flex items-start gap-2">
      <input
        id={id}
        type="checkbox"
        name={name}
        checked={checked}
        disabled={disabled}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => {
          onChange(event.target.checked)
        }}
        className={CHECKBOX_CLASSES}
      />
      <div>
        <label htmlFor={id} className={LABEL_CLASSES}>
          {label}
        </label>
        {hint ? (
          <p id={`${id}-hint`} className="text-xs text-muted">
            {hint}
          </p>
        ) : null}
      </div>
    </div>
  )
}

export interface RadioOption<V extends string> {
  value: V
  label: ReactNode
  hint?: ReactNode
  disabled?: boolean
}

export interface RadioGroupProps<V extends string> {
  legend: ReactNode
  value: V
  options: readonly RadioOption<V>[]
  onChange: (value: V) => void
  name?: string
  inline?: boolean
  disabled?: boolean
}

export function RadioGroup<V extends string>({
  legend,
  value,
  options,
  onChange,
  name,
  inline = false,
  disabled,
}: RadioGroupProps<V>) {
  const generated = useId()
  const groupName = name ?? `radio-${generated}`
  return (
    <fieldset disabled={disabled} className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-semibold text-ink">{legend}</legend>
      <div className={cx('flex gap-x-4 gap-y-2', inline ? 'flex-row flex-wrap' : 'flex-col')}>
        {options.map((option) => {
          const id = `${groupName}-${option.value}`
          return (
            <div key={option.value} className="flex items-start gap-2">
              <input
                id={id}
                type="radio"
                name={groupName}
                value={option.value}
                checked={option.value === value}
                disabled={option.disabled}
                onChange={() => {
                  onChange(option.value)
                }}
                className={RADIO_CLASSES}
              />
              <div>
                <label htmlFor={id} className={LABEL_CLASSES}>
                  {option.label}
                </label>
                {option.hint ? <p className="text-xs text-muted">{option.hint}</p> : null}
              </div>
            </div>
          )
        })}
      </div>
    </fieldset>
  )
}

export interface SwitchProps {
  label: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}

export function Switch({ label, checked, onChange, disabled }: SwitchProps) {
  const id = useId()
  const messages = useMessages(uiMessages)
  return (
    <div className="flex items-center gap-2.5">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => {
          onChange(!checked)
        }}
        className={cx(
          'relative inline-flex h-[18px] w-[30px] shrink-0 items-center rounded-full border',
          "max-md:before:absolute max-md:before:-inset-3.5 max-md:before:content-['']",
          'motion-safe:transition-colors',
          'disabled:cursor-not-allowed disabled:border-transparent disabled:bg-subtle',
          checked ? 'border-accent bg-accent' : 'border-line-strong bg-raised',
        )}
      >
        <span
          aria-hidden="true"
          className={cx(
            'inline-block size-3 rounded-full motion-safe:transition-transform',
            checked ? 'translate-x-[14px] bg-on-accent' : 'translate-x-[2px] bg-line-strong',
          )}
        />
      </button>
      <label htmlFor={id} className="text-sm text-ink max-md:flex max-md:min-h-11 max-md:items-center">
        {label}
      </label>
      <span aria-hidden="true" className="text-xs text-muted">
        {checked ? messages.switchOn : messages.switchOff}
      </span>
    </div>
  )
}

export interface SegmentedOption<V extends string> {
  value: V
  label: ReactNode
  disabled?: boolean
}

export interface SegmentedProps<V extends string> {
  label: string
  value: V
  options: readonly SegmentedOption<V>[]
  onChange: (value: V) => void
  name?: string
  disabled?: boolean
}

export function Segmented<V extends string>({
  label,
  value,
  options,
  onChange,
  name,
  disabled,
}: SegmentedProps<V>) {
  const generated = useId()
  const groupName = name ?? `segmented-${generated}`
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-[7px] bg-subtle p-0.5"
    >
      {options.map((option) => (
        <label
          key={option.value}
          className={cx(
            'inline-flex h-[26px] cursor-pointer items-center rounded-[5px] px-3 text-[13px] whitespace-nowrap max-md:h-11',
            'text-muted has-[:checked]:bg-raised has-[:checked]:font-semibold has-[:checked]:text-ink',
            'has-[:checked]:[box-shadow:0_0_0_1px_var(--ay-line),0_1px_2px_rgb(28_27_24/0.1)]',
            'has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus',
            'has-[:disabled]:cursor-not-allowed has-[:disabled]:text-faint',
          )}
        >
          <input
            type="radio"
            name={groupName}
            value={option.value}
            checked={option.value === value}
            disabled={disabled === true || option.disabled === true}
            onChange={() => {
              onChange(option.value)
            }}
            className="sr-only"
          />
          {option.label}
        </label>
      ))}
    </div>
  )
}
