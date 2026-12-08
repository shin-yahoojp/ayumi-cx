import { LOCATION_OPERATORS, MAX_LOCATION_RULES, type LocationRule } from '@ayumi-cx/core'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Button, IconButton, SelectField, TextField } from '../../ui/index.js'
import type { IssueMap } from './issues.js'
import { campaignMessages } from './messages.js'

type Field = LocationRule['field']

export interface LocationRuleListProps<R extends LocationRule> {
  legend: string
  rules: readonly R[]
  fields: readonly R['field'][]
  onChange: (rules: R[]) => void
  issues: IssueMap
  path: string
  readOnly: boolean
}

export function LocationRuleList<R extends LocationRule>({
  legend,
  rules,
  fields,
  onChange,
  issues,
  path,
  readOnly,
}: LocationRuleListProps<R>) {
  const m = useMessages(campaignMessages)
  const firstField = fields[0]
  const full = rules.length >= MAX_LOCATION_RULES

  function replace(index: number, change: Partial<LocationRule>) {
    onChange(rules.map((rule, position) => (position === index ? { ...rule, ...change } : rule)))
  }

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="text-sm font-semibold text-ink">{legend}</legend>
      {rules.length === 0 ? <p className="text-xs text-muted">{m.locationEverywhere}</p> : null}
      {issues.get(path) ? <p className="text-xs font-semibold text-danger">{issues.get(path)}</p> : null}
      <ol className="flex flex-col gap-3 max-md:gap-4">
        {rules.map((rule, index) => {
          const position = index + 1
          return (
            <li key={index}>
              <fieldset className="grid gap-x-3 gap-y-2 md:grid-cols-[1fr_1fr_2fr_auto] md:items-start">
                <legend className="sr-only">{interpolate(m.locationRule, { index: position })}</legend>
                <SelectField<Field>
                  label={m.locationField}
                  value={rule.field}
                  disabled={readOnly}
                  options={fields.map((field) => ({ value: field, label: m[`field_${field}`] }))}
                  onValueChange={(field) => {
                    replace(index, { field })
                  }}
                />
                <SelectField<LocationRule['operator']>
                  label={m.locationOperator}
                  value={rule.operator}
                  disabled={readOnly}
                  options={LOCATION_OPERATORS.map((operator) => ({
                    value: operator,
                    label: m[`op_${operator}`],
                  }))}
                  onValueChange={(operator) => {
                    replace(index, { operator })
                  }}
                />
                <TextField
                  label={m.locationValue}
                  value={rule.value}
                  maxLength={512}
                  disabled={readOnly}
                  hint={rule.operator === 'glob' ? m.hintGlob : undefined}
                  error={issues.get(`${path}.${index}.value`) ?? issues.get(`${path}.${index}`)}
                  onChange={(event) => {
                    replace(index, { value: event.target.value })
                  }}
                />
                {readOnly ? null : (
                  <IconButton
                    icon="trash"
                    label={interpolate(m.removeLocationRule, { index: position })}
                    className="justify-self-end md:mt-[26px]"
                    onClick={() => {
                      onChange(rules.filter((_, other) => other !== index))
                    }}
                  />
                )}
              </fieldset>
            </li>
          )
        })}
      </ol>
      {readOnly || firstField === undefined ? null : (
        <div>
          <Button
            size="sm"
            disabled={full}
            onClick={() => {
              onChange([...rules, { field: firstField, operator: 'starts_with', value: '' } as R])
            }}
          >
            {m.addLocationRule}
          </Button>
          {full ? (
            <p className="mt-1 text-xs text-muted">
              {interpolate(m.locationLimit, { max: MAX_LOCATION_RULES })}
            </p>
          ) : null}
        </div>
      )}
    </fieldset>
  )
}
