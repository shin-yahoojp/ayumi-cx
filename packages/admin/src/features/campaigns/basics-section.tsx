import { useMessages } from '../../i18n/index.js'
import { RadioGroup, TextAreaField, TextField } from '../../ui/index.js'
import { FactList, NumberField } from './controls.js'
import type { SectionProps } from './editor-context.js'
import { campaignMessages } from './messages.js'

export function BasicsSection({
  draft,
  update,
  issues,
  readOnly,
  basicsReadOnly,
}: SectionProps & { basicsReadOnly: boolean }) {
  const m = useMessages(campaignMessages)
  return (
    <div className="flex flex-col gap-4">
      <TextField
        label={m.fieldName}
        required
        maxLength={120}
        value={draft.name}
        disabled={basicsReadOnly}
        error={issues.get('name')}
        onChange={(event) => {
          const value = event.target.value
          update((next) => {
            next.name = value
          })
        }}
      />
      <TextAreaField
        label={m.fieldDescription}
        maxLength={500}
        value={draft.description}
        disabled={basicsReadOnly}
        error={issues.get('description')}
        onChange={(event) => {
          const value = event.target.value
          update((next) => {
            next.description = value
          })
        }}
      />
      {readOnly ? (
        <FactList
          facts={[
            [m.fieldPriority, String(draft.definition.priority)],
            [m.coexistence, m[`coexistence_${draft.definition.coexistence}`]],
          ]}
        />
      ) : (
        <>
          <div className="max-w-xs">
            <NumberField
              label={m.fieldPriority}
              hint={m.hintPriority}
              min={0}
              max={1000}
              value={draft.definition.priority}
              error={issues.get('definition.priority')}
              onChange={(value) => {
                update((next) => {
                  next.definition.priority = value ?? Number.NaN
                })
              }}
            />
          </div>
          <RadioGroup
            legend={m.coexistence}
            value={draft.definition.coexistence}
            inline
            options={[
              { value: 'exclusive', label: m.coexistence_exclusive, hint: m.coexistenceHint_exclusive },
              { value: 'parallel', label: m.coexistence_parallel, hint: m.coexistenceHint_parallel },
            ]}
            onChange={(value) => {
              update((next) => {
                next.definition.coexistence = value
              })
            }}
          />
        </>
      )}
    </div>
  )
}
