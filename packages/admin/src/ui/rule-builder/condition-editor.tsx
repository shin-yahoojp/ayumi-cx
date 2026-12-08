import {
  EVENT_TYPES,
  MAX_EVENT_WINDOW_DAYS,
  MAX_SEEN_WINDOW_DAYS,
  NUMERIC_OPERATORS,
  VALUE_OPERATORS,
  platformSchema,
  type Condition,
  type EventSelector,
  type NumericOperator,
  type RecencyOperator,
  type ValueOperator,
} from '@ayumi-cx/core'
import { useId, type ReactNode } from 'react'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Checkbox } from '../choice.js'
import { Select, TextInput } from '../field.js'
import { ruleMessages } from './messages.js'
import { LIST_OPERATORS, operandsForOperator, selectorWithType } from './model.js'
import { BoundedNumberInput } from './number-input.js'
import { OperandListEditor, SingleOperandEditor } from './operands.js'

type Messages = ReturnType<typeof useMessages<(typeof ruleMessages)['en']>>

export interface ConditionEditorProps {
  condition: Condition
  onChange: (condition: Condition) => void
  eventNames: readonly string[]
  propertyKeys: readonly string[]
  pseudonymizedKeys: readonly string[]
  disabled?: boolean
}

const RECENCY_OPERATORS: readonly RecencyOperator[] = ['within_days', 'not_within_days']
const MAX_COUNT = Number.MAX_SAFE_INTEGER

function LabeledControl({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId()
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted">
        {label}
      </label>
      {children(id)}
    </div>
  )
}

function operatorLabel(messages: Messages, operator: string): string {
  const key = `op_${operator}` as keyof Messages
  return messages[key]
}

function OperatorSelect<V extends string>({
  operators,
  value,
  onChange,
  disabled,
}: {
  operators: readonly V[]
  value: V
  onChange: (value: V) => void
  disabled?: boolean | undefined
}) {
  const messages = useMessages(ruleMessages)
  return (
    <LabeledControl label={messages.operator}>
      {(id) => (
        <Select
          id={id}
          value={value}
          disabled={disabled}
          onValueChange={onChange}
          options={operators.map((operator) => ({
            value: operator,
            label: operatorLabel(messages, operator),
          }))}
        />
      )}
    </LabeledControl>
  )
}

function EventSelectorEditor({
  selector,
  onChange,
  eventNames,
  disabled,
}: {
  selector: EventSelector
  onChange: (selector: EventSelector) => void
  eventNames: readonly string[]
  disabled?: boolean | undefined
}) {
  const messages = useMessages(ruleMessages)
  const listId = useId()
  return (
    <>
      <LabeledControl label={messages.eventType}>
        {(id) => (
          <Select
            id={id}
            value={selector.type}
            disabled={disabled}
            onValueChange={(type) => {
              onChange(selectorWithType(selector, type))
            }}
            options={EVENT_TYPES.map((type) => ({ value: type, label: type }))}
          />
        )}
      </LabeledControl>
      {selector.type === 'custom' ? (
        <LabeledControl label={messages.eventName}>
          {(id) => (
            <>
              <TextInput
                id={id}
                value={selector.name ?? ''}
                list={eventNames.length > 0 ? listId : undefined}
                autoComplete="off"
                disabled={disabled}
                onChange={(event) => {
                  onChange({ type: 'custom', name: event.target.value })
                }}
              />
              {eventNames.length > 0 ? (
                <datalist id={listId}>
                  {eventNames.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              ) : null}
            </>
          )}
        </LabeledControl>
      ) : null}
    </>
  )
}

function ProfileEditor({
  condition,
  onChange,
  propertyKeys,
  pseudonymizedKeys,
  disabled,
}: Omit<ConditionEditorProps, 'condition' | 'eventNames'> & {
  condition: Extract<Condition, { kind: 'profile' }>
}) {
  const messages = useMessages(ruleMessages)
  const listId = useId()
  const isList = LIST_OPERATORS.includes(condition.operator)
  const value = condition.value
  return (
    <>
      <LabeledControl label={messages.propertyKey}>
        {(id) => (
          <>
            <TextInput
              id={id}
              value={condition.key}
              list={propertyKeys.length > 0 ? listId : undefined}
              maxLength={64}
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              onChange={(event) => {
                onChange({ ...condition, key: event.target.value })
              }}
            />
            {propertyKeys.length > 0 ? (
              <datalist id={listId}>
                {propertyKeys.map((key) => (
                  <option key={key} value={key} />
                ))}
              </datalist>
            ) : null}
            {pseudonymizedKeys.includes(condition.key) ? (
              <p className="text-xs text-muted">{messages.pseudonymizedKeyHint}</p>
            ) : null}
          </>
        )}
      </LabeledControl>
      <OperatorSelect<ValueOperator>
        operators={VALUE_OPERATORS}
        value={condition.operator}
        disabled={disabled}
        onChange={(operator) => {
          const nextValue = operandsForOperator(operator, condition.value)
          const { value: _previous, ...rest } = condition
          onChange(nextValue === undefined ? { ...rest, operator } : { ...rest, operator, value: nextValue })
        }}
      />
      {isList ? (
        <OperandListEditor
          values={Array.isArray(value) ? value : []}
          disabled={disabled}
          onChange={(values) => {
            onChange({ ...condition, value: values })
          }}
        />
      ) : value !== undefined && !Array.isArray(value) ? (
        <SingleOperandEditor
          value={value}
          disabled={disabled}
          onChange={(next) => {
            onChange({ ...condition, value: next })
          }}
        />
      ) : null}
    </>
  )
}

function EventCountEditor({
  condition,
  onChange,
  eventNames,
  disabled,
}: Pick<ConditionEditorProps, 'onChange' | 'eventNames' | 'disabled'> & {
  condition: Extract<Condition, { kind: 'event_count' }>
}) {
  const messages = useMessages(ruleMessages)
  return (
    <>
      <EventSelectorEditor
        selector={condition.event}
        eventNames={eventNames}
        disabled={disabled}
        onChange={(event) => {
          onChange({ ...condition, event })
        }}
      />
      <OperatorSelect<NumericOperator>
        operators={NUMERIC_OPERATORS}
        value={condition.operator}
        disabled={disabled}
        onChange={(operator) => {
          onChange({ ...condition, operator })
        }}
      />
      <BoundedNumberInput
        label={messages.count}
        value={condition.value}
        min={0}
        max={MAX_COUNT}
        disabled={disabled}
        onChange={(value) => {
          onChange({ ...condition, value })
        }}
      />
      <div className="flex flex-col justify-end gap-2">
        <Checkbox
          label={messages.limitWindow}
          checked={condition.withinDays !== undefined}
          disabled={disabled}
          onChange={(checked) => {
            const { withinDays: _previous, ...rest } = condition
            onChange(checked ? { ...rest, withinDays: 7 } : rest)
          }}
        />
        {condition.withinDays !== undefined ? (
          <BoundedNumberInput
            label={messages.withinDays}
            value={condition.withinDays}
            min={1}
            max={MAX_EVENT_WINDOW_DAYS}
            disabled={disabled}
            onChange={(withinDays) => {
              onChange({ ...condition, withinDays })
            }}
          />
        ) : null}
      </div>
    </>
  )
}

function RecencyEditor({
  operator,
  value,
  max,
  onChange,
  disabled,
}: {
  operator: RecencyOperator
  value: number
  max: number
  onChange: (operator: RecencyOperator, value: number) => void
  disabled?: boolean | undefined
}) {
  const messages = useMessages(ruleMessages)
  return (
    <>
      <OperatorSelect<RecencyOperator>
        operators={RECENCY_OPERATORS}
        value={operator}
        disabled={disabled}
        onChange={(next) => {
          onChange(next, value)
        }}
      />
      <BoundedNumberInput
        label={messages.days}
        value={value}
        min={1}
        max={max}
        disabled={disabled}
        onChange={(next) => {
          onChange(operator, next)
        }}
      />
    </>
  )
}

function PlatformEditor({
  condition,
  onChange,
  disabled,
}: Pick<ConditionEditorProps, 'onChange' | 'disabled'> & {
  condition: Extract<Condition, { kind: 'platform' }>
}) {
  const messages = useMessages(ruleMessages)
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-xs text-muted">{messages.platforms}</legend>
      <div className="flex flex-wrap gap-4">
        {platformSchema.options.map((platform) => (
          <Checkbox
            key={platform}
            label={platform}
            checked={condition.value.includes(platform)}
            disabled={disabled}
            onChange={(checked) => {
              const value = checked
                ? platformSchema.options.filter(
                    (entry) => entry === platform || condition.value.includes(entry),
                  )
                : condition.value.filter((entry) => entry !== platform)
              onChange({ ...condition, value })
            }}
          />
        ))}
      </div>
    </fieldset>
  )
}

export function ConditionFields(props: ConditionEditorProps) {
  const messages = useMessages(ruleMessages)
  const { condition, onChange, disabled } = props
  switch (condition.kind) {
    case 'profile':
      return <ProfileEditor {...props} condition={condition} />
    case 'event_count':
      return <EventCountEditor {...props} condition={condition} />
    case 'last_event':
      return (
        <>
          <EventSelectorEditor
            selector={condition.event}
            eventNames={props.eventNames}
            disabled={disabled}
            onChange={(event) => {
              onChange({ ...condition, event })
            }}
          />
          <RecencyEditor
            operator={condition.operator}
            value={condition.value}
            max={MAX_EVENT_WINDOW_DAYS}
            disabled={disabled}
            onChange={(operator, value) => {
              onChange({ ...condition, operator, value })
            }}
          />
        </>
      )
    case 'first_seen':
    case 'last_seen':
      return (
        <RecencyEditor
          operator={condition.operator}
          value={condition.value}
          max={MAX_SEEN_WINDOW_DAYS}
          disabled={disabled}
          onChange={(operator, value) => {
            onChange({ ...condition, operator, value })
          }}
        />
      )
    case 'session_count':
      return (
        <>
          <OperatorSelect<NumericOperator>
            operators={NUMERIC_OPERATORS}
            value={condition.operator}
            disabled={disabled}
            onChange={(operator) => {
              onChange({ ...condition, operator })
            }}
          />
          <BoundedNumberInput
            label={messages.count}
            value={condition.value}
            min={0}
            max={MAX_COUNT}
            disabled={disabled}
            onChange={(value) => {
              onChange({ ...condition, value })
            }}
          />
        </>
      )
    case 'identity':
      return (
        <LabeledControl label={messages.identityValue}>
          {(id) => (
            <Select
              id={id}
              value={condition.value}
              disabled={disabled}
              onValueChange={(value) => {
                onChange({ ...condition, value })
              }}
              options={[
                { value: 'anonymous', label: messages.identityAnonymous },
                { value: 'identified', label: messages.identityIdentified },
              ]}
            />
          )}
        </LabeledControl>
      )
    case 'platform':
      return <PlatformEditor condition={condition} onChange={onChange} disabled={disabled} />
  }
}

export function problemText(messages: Messages, problem: string, max: number): string {
  const key = `problem_${problem}` as keyof Messages
  return interpolate(messages[key], { max })
}
