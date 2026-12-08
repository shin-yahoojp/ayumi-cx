import {
  MAX_TRIGGER_CONDITIONS,
  PROPERTY_CONDITION_OPERATORS,
  type Frequency,
  type PropertyCondition,
  type Trigger,
} from '@ayumi-cx/core'
import { useId, type ReactNode } from 'react'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Button, Checkbox, RadioGroup, SelectField, TextField } from '../../ui/index.js'
import { FactList, NumberField } from './controls.js'
import type { DraftUpdater, SectionProps } from './editor-context.js'
import type { CampaignText, IssueMap } from './issues.js'
import { campaignMessages } from './messages.js'
import { useEventNameSuggestions } from './references.js'

type TriggerType = Trigger['type']
type ValueType = 'string' | 'number' | 'boolean'
type ConditionOperator = PropertyCondition['operator']

const FREQUENCY_FIELDS = [
  ['maxImpressionsTotal', 1000],
  ['maxImpressionsPerDay', 100],
  ['maxImpressionsPerSession', 100],
  ['minIntervalSeconds', 2_592_000],
  ['stopAfterClicks', 100],
  ['stopAfterDismissals', 100],
] as const satisfies readonly (readonly [keyof Frequency, number])[]

type LimitField = (typeof FREQUENCY_FIELDS)[number][0]

function withLimit(frequency: Frequency, field: LimitField, value: number | undefined): Frequency {
  const next: Frequency = { stopAfterConversion: frequency.stopAfterConversion }
  for (const [key] of FREQUENCY_FIELDS) {
    const current = key === field ? value : frequency[key]
    if (current !== undefined) next[key] = current
  }
  return next
}

function defaultTrigger(type: TriggerType): Trigger {
  switch (type) {
    case 'immediate':
      return { type }
    case 'dwell':
      return { type, seconds: 10 }
    case 'scroll':
      return { type, percent: 50 }
    case 'event':
      return { type, name: '' }
  }
}

function valueTypeOf(value: PropertyCondition['value']): ValueType {
  if (typeof value === 'number') return 'number'
  if (typeof value === 'boolean') return 'boolean'
  return 'string'
}

function needsValue(operator: ConditionOperator): boolean {
  return operator !== 'exists' && operator !== 'not_exists'
}

function initialValue(type: ValueType): PropertyCondition['value'] {
  if (type === 'number') return 0
  if (type === 'boolean') return true
  return ''
}

function ConditionRow({
  condition,
  index,
  m,
  issues,
  readOnly,
  onChange,
  onRemove,
}: {
  condition: PropertyCondition
  index: number
  m: CampaignText
  issues: IssueMap
  readOnly: boolean
  onChange: (condition: PropertyCondition) => void
  onRemove: () => void
}) {
  const path = `definition.trigger.conditions.${index}`
  const valueType = valueTypeOf(condition.value)
  const position = index + 1
  return (
    <li className="rounded-md border border-line p-3">
      <fieldset className="grid gap-3 md:grid-cols-2 lg:grid-cols-4 lg:items-end">
        <legend className="sr-only">{interpolate(m.condition, { index: position })}</legend>
        <TextField
          label={m.conditionProperty}
          value={condition.property}
          disabled={readOnly}
          error={issues.get(`${path}.property`)}
          onChange={(event) => {
            onChange({ ...condition, property: event.target.value })
          }}
        />
        <SelectField<ConditionOperator>
          label={m.conditionOperator}
          value={condition.operator}
          disabled={readOnly}
          options={PROPERTY_CONDITION_OPERATORS.map((operator) => ({
            value: operator,
            label: m[`cop_${operator}`],
          }))}
          onValueChange={(operator) => {
            if (!needsValue(operator)) {
              onChange({ property: condition.property, operator })
              return
            }
            onChange({ ...condition, operator, value: condition.value ?? '' })
          }}
        />
        {needsValue(condition.operator) ? (
          <>
            <SelectField<ValueType>
              label={m.conditionValueType}
              value={valueType}
              disabled={readOnly}
              options={(['string', 'number', 'boolean'] as const).map((type) => ({
                value: type,
                label: m[`valueType_${type}`],
              }))}
              onValueChange={(type) => {
                onChange({ ...condition, value: initialValue(type) })
              }}
            />
            {valueType === 'boolean' ? (
              <SelectField<'true' | 'false'>
                label={m.conditionValue}
                value={condition.value === true ? 'true' : 'false'}
                disabled={readOnly}
                options={[
                  { value: 'true', label: m.booleanTrue },
                  { value: 'false', label: m.booleanFalse },
                ]}
                onValueChange={(choice) => {
                  onChange({ ...condition, value: choice === 'true' })
                }}
              />
            ) : valueType === 'number' ? (
              <NumberField
                label={m.conditionValue}
                value={typeof condition.value === 'number' ? condition.value : undefined}
                disabled={readOnly}
                error={issues.get(`${path}.value`)}
                onChange={(value) => {
                  onChange({ ...condition, value: value ?? Number.NaN })
                }}
              />
            ) : (
              <TextField
                label={m.conditionValue}
                value={typeof condition.value === 'string' ? condition.value : ''}
                disabled={readOnly}
                error={issues.get(`${path}.value`)}
                onChange={(event) => {
                  onChange({ ...condition, value: event.target.value })
                }}
              />
            )}
          </>
        ) : null}
      </fieldset>
      {readOnly ? null : (
        <Button variant="ghost" size="sm" className="mt-2" onClick={onRemove}>
          {interpolate(m.removeCondition, { index: position })}
        </Button>
      )}
    </li>
  )
}

function EventTriggerFields({
  trigger,
  update,
  issues,
  readOnly,
  m,
}: {
  trigger: Extract<Trigger, { type: 'event' }>
  update: DraftUpdater
  issues: IssueMap
  readOnly: boolean
  m: CampaignText
}) {
  const listId = useId()
  const eventNames = useEventNameSuggestions()
  const conditions = trigger.conditions ?? []

  function setConditions(next: PropertyCondition[]) {
    update((draft) => {
      if (draft.definition.trigger.type !== 'event') return
      if (next.length === 0) delete draft.definition.trigger.conditions
      else draft.definition.trigger.conditions = next
    })
  }

  return (
    <div className="flex flex-col gap-3">
      <TextField
        label={m.eventName}
        value={trigger.name}
        list={eventNames.length > 0 ? listId : undefined}
        disabled={readOnly}
        error={issues.get('definition.trigger.name')}
        onChange={(event) => {
          const name = event.target.value
          update((draft) => {
            if (draft.definition.trigger.type === 'event') draft.definition.trigger.name = name
          })
        }}
      />
      {eventNames.length > 0 ? (
        <datalist id={listId}>
          {eventNames.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      ) : null}
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-semibold text-ink">{m.conditions}</legend>
        <p className="text-xs text-muted">{interpolate(m.conditionsHint, { max: MAX_TRIGGER_CONDITIONS })}</p>
        {issues.get('definition.trigger.conditions') ? (
          <p className="text-xs font-semibold text-danger">{issues.get('definition.trigger.conditions')}</p>
        ) : null}
        <ol className="flex flex-col gap-2">
          {conditions.map((condition, index) => (
            <ConditionRow
              key={index}
              condition={condition}
              index={index}
              m={m}
              issues={issues}
              readOnly={readOnly}
              onChange={(changed) => {
                setConditions(conditions.map((item, position) => (position === index ? changed : item)))
              }}
              onRemove={() => {
                setConditions(conditions.filter((_, position) => position !== index))
              }}
            />
          ))}
        </ol>
        {readOnly ? null : (
          <div>
            <Button
              size="sm"
              disabled={conditions.length >= MAX_TRIGGER_CONDITIONS}
              onClick={() => {
                setConditions([...conditions, { property: '', operator: 'exists' }])
              }}
            >
              {m.addCondition}
            </Button>
          </div>
        )}
      </fieldset>
    </div>
  )
}

function conditionText(condition: PropertyCondition, m: CampaignText): string {
  const operator = m[`cop_${condition.operator}`]
  if (!needsValue(condition.operator)) return `${condition.property} ${operator}`
  return `${condition.property} ${operator} ${String(condition.value)}`
}

function triggerDetail(trigger: Trigger, m: CampaignText): (readonly [string, ReactNode])[] {
  switch (trigger.type) {
    case 'immediate':
      return []
    case 'dwell':
      return [[m.dwellSeconds, String(trigger.seconds)]]
    case 'scroll':
      return [[m.scrollPercent, String(trigger.percent)]]
    case 'event': {
      const conditions = trigger.conditions ?? []
      return [
        [m.eventName, trigger.name],
        [
          m.conditions,
          conditions.length === 0 ? (
            m.valueNone
          ) : (
            <ul className="flex flex-col gap-0.5">
              {conditions.map((condition, index) => (
                <li key={index}>{conditionText(condition, m)}</li>
              ))}
            </ul>
          ),
        ],
      ]
    }
  }
}

export function TriggerSection({ draft, update, issues, readOnly }: SectionProps) {
  const m = useMessages(campaignMessages)
  const trigger = draft.definition.trigger
  const frequency = draft.definition.frequency
  const webOnly = draft.definition.targeting.platforms.every((platform) => platform === 'web')

  if (readOnly) {
    return (
      <FactList
        facts={[
          [m.triggerType, m[`trigger_${trigger.type}`]],
          ...triggerDetail(trigger, m),
          ...FREQUENCY_FIELDS.map(([field]) => [m[field], frequency[field] ?? m.valueUnlimited] as const),
          [m.stopAfterConversion, frequency.stopAfterConversion ? m.valueYes : m.valueNo],
        ]}
      />
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <RadioGroup<TriggerType>
        legend={m.triggerType}
        value={trigger.type}
        disabled={readOnly}
        options={(['immediate', 'dwell', 'scroll', 'event'] as const).map((type) => ({
          value: type,
          label: m[`trigger_${type}`],
          hint: m[`triggerHint_${type}`],
          disabled: type === 'scroll' && !webOnly && trigger.type !== 'scroll',
        }))}
        onChange={(type) => {
          update((next) => {
            next.definition.trigger = defaultTrigger(type)
          })
        }}
      />
      {trigger.type === 'dwell' ? (
        <NumberField
          label={m.dwellSeconds}
          min={1}
          max={3600}
          value={trigger.seconds}
          disabled={readOnly}
          error={issues.get('definition.trigger.seconds')}
          onChange={(value) => {
            update((next) => {
              if (next.definition.trigger.type === 'dwell')
                next.definition.trigger.seconds = value ?? Number.NaN
            })
          }}
        />
      ) : null}
      {trigger.type === 'scroll' ? (
        <NumberField
          label={m.scrollPercent}
          min={1}
          max={100}
          value={trigger.percent}
          disabled={readOnly}
          error={issues.get('definition.trigger.percent')}
          onChange={(value) => {
            update((next) => {
              if (next.definition.trigger.type === 'scroll')
                next.definition.trigger.percent = value ?? Number.NaN
            })
          }}
        />
      ) : null}
      {trigger.type === 'event' ? (
        <EventTriggerFields trigger={trigger} update={update} issues={issues} readOnly={readOnly} m={m} />
      ) : null}
      <fieldset className="flex flex-col gap-3">
        <legend className="text-sm font-semibold text-ink">{m.frequencyTitle}</legend>
        <p className="text-xs text-muted">{m.frequencyHint}</p>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {FREQUENCY_FIELDS.map(([field, max]) => (
            <NumberField
              key={field}
              label={m[field]}
              optional
              min={1}
              max={max}
              value={frequency[field]}
              disabled={readOnly}
              error={issues.get(`definition.frequency.${field}`)}
              onChange={(value) => {
                update((next) => {
                  next.definition.frequency = withLimit(next.definition.frequency, field, value)
                })
              }}
            />
          ))}
        </div>
        <Checkbox
          label={m.stopAfterConversion}
          checked={frequency.stopAfterConversion}
          disabled={readOnly}
          onChange={(checked) => {
            update((next) => {
              next.definition.frequency.stopAfterConversion = checked
            })
          }}
        />
      </fieldset>
    </div>
  )
}
