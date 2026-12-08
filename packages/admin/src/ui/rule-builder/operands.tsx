import { MAX_LIST_OPERANDS, type Operand } from '@ayumi-cx/core'
import { useId } from 'react'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Badge } from '../badge.js'
import { Select, TextInput } from '../field.js'
import { TagInput } from '../tag-input.js'
import { ruleMessages } from './messages.js'
import { BoundedNumberInput } from './number-input.js'

export type OperandType = 'string' | 'number' | 'boolean'
type Hashed = { hashed: string }
type PlainOperand = string | number | boolean

const MAX_OPERAND_UNITS = 256

function isHashed(operand: Operand): operand is Hashed {
  return typeof operand === 'object'
}

export function operandTypeOf(operand: Operand | undefined): OperandType {
  if (typeof operand === 'number') return 'number'
  if (typeof operand === 'boolean') return 'boolean'
  return 'string'
}

export function defaultOperand(type: OperandType): Operand {
  return type === 'number' ? 0 : type === 'boolean' ? true : ''
}

export function parseOperand(text: string, type: OperandType): Operand | null {
  if (type === 'string') return text.length <= MAX_OPERAND_UNITS ? text : null
  if (type === 'boolean') return text === 'true' ? true : text === 'false' ? false : null
  const value = Number(text.trim())
  return text.trim().length > 0 && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER
    ? value
    : null
}

function TypeSelect({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string
  value: OperandType
  onChange: (type: OperandType) => void
  disabled?: boolean
}) {
  const messages = useMessages(ruleMessages)
  const id = useId()
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted">
        {label}
      </label>
      <Select
        id={id}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        options={[
          { value: 'string', label: messages.typeText },
          { value: 'number', label: messages.typeNumber },
          { value: 'boolean', label: messages.typeBoolean },
        ]}
      />
    </div>
  )
}

export function SingleOperandEditor({
  value,
  onChange,
  disabled,
}: {
  value: Operand
  onChange: (value: Operand) => void
  disabled?: boolean
}) {
  const messages = useMessages(ruleMessages)
  const id = useId()
  const type = operandTypeOf(value)
  const typeSelect = (
    <TypeSelect
      label={messages.valueType}
      value={type}
      disabled={disabled}
      onChange={(next) => {
        onChange(defaultOperand(next))
      }}
    />
  )
  if (isHashed(value)) {
    return (
      <div className="flex flex-wrap items-end gap-2">
        {typeSelect}
        <div className="flex flex-col gap-1" title={messages.pseudonymizedHint}>
          <span className="text-xs text-muted">{messages.value}</span>
          <Badge tone="accent">{messages.pseudonymized}</Badge>
        </div>
      </div>
    )
  }
  return (
    <div className="flex flex-wrap items-end gap-2">
      {typeSelect}
      {type === 'number' && typeof value === 'number' ? (
        <BoundedNumberInput
          label={messages.value}
          value={value}
          min={-Number.MAX_SAFE_INTEGER}
          max={Number.MAX_SAFE_INTEGER}
          integer={false}
          disabled={disabled}
          onChange={onChange}
        />
      ) : type === 'boolean' ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={id} className="text-xs text-muted">
            {messages.value}
          </label>
          <Select
            id={id}
            value={value === false ? 'false' : 'true'}
            disabled={disabled}
            onValueChange={(next) => {
              onChange(next === 'true')
            }}
            options={[
              { value: 'true', label: messages.booleanTrue },
              { value: 'false', label: messages.booleanFalse },
            ]}
          />
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          <label htmlFor={id} className="text-xs text-muted">
            {messages.value}
          </label>
          <TextInput
            id={id}
            value={typeof value === 'string' ? value : ''}
            maxLength={MAX_OPERAND_UNITS}
            disabled={disabled}
            onChange={(event) => {
              onChange(event.target.value)
            }}
          />
        </div>
      )}
    </div>
  )
}

export function OperandListEditor({
  values,
  onChange,
  disabled,
}: {
  values: readonly Operand[]
  onChange: (values: Operand[]) => void
  disabled?: boolean
}) {
  const messages = useMessages(ruleMessages)
  const hashed = values.filter(isHashed)
  const plain = values.filter((operand): operand is PlainOperand => !isHashed(operand))
  const type = operandTypeOf(plain[0])
  const room = MAX_LIST_OPERANDS - hashed.length

  function changePlain(texts: string[]) {
    const parsed = texts.map((text) => parseOperand(text, type)).filter((operand) => operand !== null)
    onChange([...hashed, ...parsed])
  }

  return (
    <div className="flex flex-col gap-2">
      <TypeSelect
        label={messages.valueType}
        value={type}
        disabled={disabled}
        onChange={(next) => {
          onChange([
            ...hashed,
            ...plain
              .map((operand) => parseOperand(String(operand), next))
              .filter((operand) => operand !== null),
          ])
        }}
      />
      {hashed.length > 0 ? (
        <ul aria-label={messages.pseudonymized} className="flex flex-wrap gap-1.5">
          {hashed.map((operand, index) => (
            <li key={`${operand.hashed}-${index}`} className="flex items-center gap-1">
              <Badge tone="accent">{messages.pseudonymized}</Badge>
              <button
                type="button"
                disabled={disabled}
                className="rounded px-1 text-xs text-muted hover:text-ink"
                onClick={() => {
                  onChange(values.filter((entry) => entry !== operand))
                }}
              >
                {interpolate(messages.removePseudonymized, { position: index + 1 })}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <TagInput
        label={messages.values}
        values={plain.map(String)}
        onChange={changePlain}
        maxTags={Math.max(0, room)}
        disabled={disabled}
        validate={(text) =>
          parseOperand(text, type) === null
            ? type === 'number'
              ? messages.numberInvalid
              : messages.problem_generic
            : null
        }
      />
    </div>
  )
}
