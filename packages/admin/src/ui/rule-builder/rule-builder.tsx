import {
  MAX_LIST_OPERANDS,
  MAX_RULE_CONDITIONS,
  MAX_RULE_DEPTH,
  MAX_RULE_GROUPS,
  type Condition,
  type RuleGroup,
} from '@ayumi-cx/core'
import { useId, useMemo } from 'react'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Button, IconButton } from '../button.js'
import { Switch } from '../choice.js'
import { cx } from '../cx.js'
import { Select } from '../field.js'
import { ConditionFields, problemText } from './condition-editor.js'
import { ruleMessages } from './messages.js'
import {
  CONDITION_KINDS,
  appendChild,
  canAddChild,
  canAddGroupAt,
  capacityOf,
  conditionProblems,
  defaultCondition,
  depthOfPath,
  emptyGroup,
  pathKey,
  removeAt,
  updateAt,
  validateRuleGroup,
  withKind,
  type ConditionKind,
  type RulePath,
} from './model.js'

export interface RuleBuilderProps {
  value: RuleGroup
  onChange: (value: RuleGroup) => void
  eventNames?: readonly string[]
  propertyKeys?: readonly string[]
  pseudonymizedKeys?: readonly string[]
  label?: string
  disabled?: boolean
}

interface BuilderContext {
  root: RuleGroup
  onChange: (value: RuleGroup) => void
  eventNames: readonly string[]
  propertyKeys: readonly string[]
  pseudonymizedKeys: readonly string[]
  disabled: boolean
  canAddCondition: boolean
  canAddGroup: boolean
  invalidPaths: ReadonlySet<string>
}

function ConditionRow({
  condition,
  path,
  position,
  join,
  context,
}: {
  condition: Condition
  path: RulePath
  position: number
  join: string | null
  context: BuilderContext
}) {
  const messages = useMessages(ruleMessages)
  const kindId = useId()
  const problems = conditionProblems(condition)
  const schemaInvalid = context.invalidPaths.has(pathKey(path))
  const showGeneric = schemaInvalid && problems.length === 0
  const replace = (next: Condition) => {
    context.onChange(updateAt(context.root, path, () => next))
  }
  return (
    <li
      aria-label={interpolate(messages.conditionLabel, { position })}
      className={cx(
        'relative border-l-2 py-1 pl-3',
        problems.length > 0 || showGeneric ? 'border-danger' : 'border-line-strong',
      )}
    >
      {join ? (
        <span aria-hidden="true" className="mb-1 block text-xs font-semibold text-muted">
          {join}
        </span>
      ) : null}
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor={kindId} className="text-xs text-muted">
            {interpolate(messages.conditionKind, { position })}
          </label>
          <Select<ConditionKind>
            id={kindId}
            value={condition.kind}
            disabled={context.disabled}
            onValueChange={(kind) => {
              replace(withKind(condition, kind))
            }}
            options={CONDITION_KINDS.map((kind) => ({ value: kind, label: messages[`kind_${kind}`] }))}
          />
        </div>
        <ConditionFields
          condition={condition}
          onChange={replace}
          eventNames={context.eventNames}
          propertyKeys={context.propertyKeys}
          pseudonymizedKeys={context.pseudonymizedKeys}
          disabled={context.disabled}
        />
        <IconButton
          icon="trash"
          label={interpolate(messages.removeCondition, { position })}
          className="ml-auto"
          disabled={context.disabled}
          onClick={() => {
            context.onChange(removeAt(context.root, path))
          }}
        />
      </div>
      {problems.length > 0 || showGeneric ? (
        <ul className="mt-2 flex flex-col gap-0.5 text-xs font-semibold text-danger">
          {problems.map((problem) => (
            <li key={problem}>{problemText(messages, problem, MAX_LIST_OPERANDS)}</li>
          ))}
          {showGeneric ? <li>{messages.problem_generic}</li> : null}
        </ul>
      ) : null}
    </li>
  )
}

function GroupEditor({
  group,
  path,
  context,
}: {
  group: RuleGroup
  path: RulePath
  context: BuilderContext
}) {
  const messages = useMessages(ruleMessages)
  const operatorId = useId()
  const depth = depthOfPath(path)
  const isRoot = path.length === 0
  const roomForChild = canAddChild(group)
  const roomForGroup = canAddGroupAt(path)
  const update = (next: RuleGroup) => {
    context.onChange(updateAt(context.root, path, () => next))
  }
  const legend = isRoot ? messages.rootGroup : interpolate(messages.nestedGroup, { depth })
  return (
    <fieldset
      className={cx(
        'flex flex-col gap-3',
        isRoot ? 'rounded-lg border border-line bg-canvas p-3' : 'border-l-2 border-line-strong py-1 pl-4',
      )}
    >
      <legend className="px-1 text-sm font-semibold text-ink">{legend}</legend>
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex flex-col gap-1">
          <label htmlFor={operatorId} className="text-xs text-muted">
            {messages.groupOperator}
          </label>
          <Select<'and' | 'or'>
            id={operatorId}
            value={group.op}
            disabled={context.disabled}
            onValueChange={(op) => {
              update({ ...group, op })
            }}
            options={[
              { value: 'and', label: messages.opAnd },
              { value: 'or', label: messages.opOr },
            ]}
          />
        </div>
        <Switch
          label={messages.negate}
          checked={group.not === true}
          disabled={context.disabled}
          onChange={(not) => {
            const { not: _previous, ...rest } = group
            update(not ? { ...rest, not: true } : rest)
          }}
        />
        {!isRoot ? (
          <IconButton
            icon="trash"
            label={messages.removeGroup}
            className="ml-auto"
            disabled={context.disabled}
            onClick={() => {
              context.onChange(removeAt(context.root, path))
            }}
          />
        ) : null}
      </div>
      {group.children.length === 0 ? (
        <p className="text-xs text-muted">
          {group.op === 'and' ? messages.emptyGroupAnd : messages.emptyGroupOr}
        </p>
      ) : (
        <ol className="flex flex-col gap-2">
          {group.children.map((child, index) => {
            const childPath = [...path, index]
            const join = index === 0 ? null : group.op === 'and' ? messages.joinAnd : messages.joinOr
            return child.kind === 'group' ? (
              <li key={pathKey(childPath)}>
                {join ? (
                  <span aria-hidden="true" className="mb-1 block text-xs font-semibold text-muted">
                    {join}
                  </span>
                ) : null}
                <GroupEditor group={child} path={childPath} context={context} />
              </li>
            ) : (
              <ConditionRow
                key={pathKey(childPath)}
                condition={child}
                path={childPath}
                position={index + 1}
                join={join}
                context={context}
              />
            )
          })}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={context.disabled || !context.canAddCondition || !roomForChild}
          onClick={() => {
            context.onChange(appendChild(context.root, path, defaultCondition('profile')))
          }}
        >
          {messages.addCondition}
        </Button>
        <Button
          size="sm"
          disabled={context.disabled || !roomForGroup || !roomForChild || !context.canAddGroup}
          onClick={() => {
            context.onChange(appendChild(context.root, path, emptyGroup()))
          }}
        >
          {messages.addGroup}
        </Button>
        {!roomForGroup ? (
          <span className="text-xs text-muted">
            {interpolate(messages.maxDepth, { max: MAX_RULE_DEPTH })}
          </span>
        ) : null}
        {!roomForChild ? (
          <span className="text-xs text-muted">
            {interpolate(messages.maxChildren, { max: MAX_RULE_CONDITIONS })}
          </span>
        ) : null}
      </div>
    </fieldset>
  )
}

export function RuleBuilder({
  value,
  onChange,
  eventNames = [],
  propertyKeys = [],
  pseudonymizedKeys = [],
  label,
  disabled = false,
}: RuleBuilderProps) {
  const messages = useMessages(ruleMessages)
  const capacity = capacityOf(value)
  const validation = useMemo(() => validateRuleGroup(value), [value])
  const context: BuilderContext = {
    root: value,
    onChange,
    eventNames,
    propertyKeys,
    pseudonymizedKeys,
    disabled,
    canAddCondition: capacity.canAddCondition,
    canAddGroup: capacity.canAddGroup,
    invalidPaths: validation.invalidPaths,
  }
  return (
    <section aria-label={label ?? messages.builderLabel} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span aria-live="polite">
          {interpolate(messages.conditionCount, { count: capacity.conditions, max: MAX_RULE_CONDITIONS })}
        </span>
        {!capacity.canAddCondition ? (
          <span>{interpolate(messages.maxConditions, { max: MAX_RULE_CONDITIONS })}</span>
        ) : null}
        {!capacity.canAddGroup ? (
          <span>{interpolate(messages.maxGroups, { max: MAX_RULE_GROUPS })}</span>
        ) : null}
      </div>
      <GroupEditor group={value} path={[]} context={context} />
      {!validation.valid ? (
        <p role="status" className="text-xs font-semibold text-danger">
          {messages.invalidRule}
        </p>
      ) : null}
    </section>
  )
}
