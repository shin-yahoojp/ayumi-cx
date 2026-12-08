import { EVENT_TYPES, type EventType, type Goal } from '@ayumi-cx/core'
import { useId } from 'react'
import { useMessages } from '../../i18n/index.js'
import { Checkbox, SelectField, TextField } from '../../ui/index.js'
import { FactList } from './controls.js'
import type { SectionProps } from './editor-context.js'
import { campaignMessages } from './messages.js'
import { useEventNameSuggestions } from './references.js'

const WINDOWS = ['session', '1d', '7d', '30d'] as const satisfies readonly Goal['window'][]

export function GoalSection({ draft, update, issues, readOnly }: SectionProps) {
  const m = useMessages(campaignMessages)
  const listId = useId()
  const eventNames = useEventNameSuggestions()
  const goal = draft.definition.goal

  if (readOnly) {
    return (
      <FactList
        facts={[
          [m.goalToggle, goal ? m.valueYes : m.valueNo],
          ...(goal
            ? [
                [m.goalEventType, m[`event_${goal.event.type}`]] as const,
                ...(goal.event.type === 'custom' ? [[m.goalEventName, goal.event.name ?? ''] as const] : []),
                [m.goalWindow, m[`window_${goal.window}`]] as const,
              ]
            : []),
        ]}
      />
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <Checkbox
        label={m.goalToggle}
        checked={goal !== undefined}
        disabled={readOnly}
        onChange={(checked) => {
          update((next) => {
            if (checked) next.definition.goal = { event: { type: 'custom', name: '' }, window: '7d' }
            else delete next.definition.goal
          })
        }}
      />
      {goal ? (
        <div className="grid gap-4 md:grid-cols-3">
          <SelectField<EventType>
            label={m.goalEventType}
            value={goal.event.type}
            disabled={readOnly}
            options={EVENT_TYPES.map((type) => ({ value: type, label: m[`event_${type}`] }))}
            onValueChange={(type) => {
              update((next) => {
                if (!next.definition.goal) return
                next.definition.goal.event = type === 'custom' ? { type, name: '' } : { type }
              })
            }}
          />
          {goal.event.type === 'custom' ? (
            <>
              <TextField
                label={m.goalEventName}
                value={goal.event.name ?? ''}
                list={eventNames.length > 0 ? listId : undefined}
                disabled={readOnly}
                error={issues.get('definition.goal.event.name')}
                onChange={(event) => {
                  const name = event.target.value
                  update((next) => {
                    if (next.definition.goal) next.definition.goal.event = { type: 'custom', name }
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
            </>
          ) : null}
          <SelectField<Goal['window']>
            label={m.goalWindow}
            value={goal.window}
            disabled={readOnly}
            options={WINDOWS.map((window) => ({ value: window, label: m[`window_${window}`] }))}
            onValueChange={(window) => {
              update((next) => {
                if (next.definition.goal) next.definition.goal.window = window
              })
            }}
          />
        </div>
      ) : null}
    </div>
  )
}
