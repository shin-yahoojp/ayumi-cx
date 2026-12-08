import {
  MAX_RULE_CONDITIONS,
  MAX_RULE_GROUPS,
  countConditions,
  countGroups,
  ruleGroupSchema,
  type Condition,
  type RuleGroup,
} from '@ayumi-cx/core'
import { screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import {
  RuleBuilder,
  appendChild,
  capacityOf,
  conditionProblems,
  defaultCondition,
  emptyGroup,
  removeAt,
  ruleAt,
  updateAt,
  validateRuleGroup,
  CONDITION_KINDS,
} from '../../src/ui/index.js'
import { expectAllControlsLabelled, expectReachableByTab, renderWithApp } from '../support/index.js'

function nest(depth: number, leaf: Condition): RuleGroup {
  let group: RuleGroup = { kind: 'group', op: 'and', children: [leaf] }
  for (let level = 1; level < depth; level += 1) group = { kind: 'group', op: 'or', children: [group] }
  return group
}

const complexRule: RuleGroup = ruleGroupSchema.parse({
  kind: 'group',
  op: 'and',
  children: [
    {
      kind: 'profile',
      key: 'plan',
      operator: 'in',
      value: ['basic', 'plus', 3, true, { hashed: `k1.${'a'.repeat(43)}` }],
    },
    { kind: 'profile', key: 'email', operator: 'eq', value: { hashed: `k1.${'b'.repeat(43)}` } },
    { kind: 'profile', key: 'age', operator: 'gte', value: 18 },
    { kind: 'profile', key: 'beta', operator: 'exists' },
    {
      kind: 'group',
      op: 'or',
      not: true,
      children: [
        {
          kind: 'event_count',
          event: { type: 'custom', name: 'checkout' },
          operator: 'gte',
          value: 2,
          withinDays: 30,
        },
        { kind: 'last_event', event: { type: 'page_view' }, operator: 'not_within_days', value: 14 },
        {
          kind: 'group',
          op: 'and',
          children: [
            { kind: 'first_seen', operator: 'within_days', value: 3650 },
            { kind: 'last_seen', operator: 'not_within_days', value: 1 },
            {
              kind: 'group',
              op: 'or',
              children: [
                { kind: 'session_count', operator: 'lt', value: 0 },
                { kind: 'identity', value: 'anonymous' },
                { kind: 'platform', value: ['ios', 'android'] },
              ],
            },
          ],
        },
      ],
    },
  ],
})

function Harness({ initial, onValue }: { initial: RuleGroup; onValue?: (value: RuleGroup) => void }) {
  const [value, setValue] = useState(initial)
  return (
    <RuleBuilder
      label="Audience rule"
      value={value}
      eventNames={['checkout', 'signup']}
      propertyKeys={['plan', 'age']}
      pseudonymizedKeys={['email']}
      onChange={(next) => {
        onValue?.(next)
        setValue(next)
      }}
    />
  )
}

function lastValue(values: RuleGroup[]): RuleGroup {
  const value = values[values.length - 1]
  if (!value) throw new Error('no change was emitted')
  return value
}

describe('RuleBuilder model', () => {
  it('updates, appends and removes by path without mutating the input', () => {
    const root = appendChild(appendChild(emptyGroup(), [], defaultCondition('identity')), [], emptyGroup())
    const withChild = appendChild(root, [1], defaultCondition('platform'))
    expect(ruleAt(withChild, [1, 0])).toEqual({ kind: 'platform', value: ['web'] })
    const updated = updateAt(withChild, [0], () => ({ kind: 'identity', value: 'anonymous' }))
    expect(ruleAt(updated, [0])).toEqual({ kind: 'identity', value: 'anonymous' })
    expect(ruleAt(withChild, [0])).toEqual({ kind: 'identity', value: 'identified' })
    expect(removeAt(updated, [1]).children).toHaveLength(1)
    expect(ruleAt(updated, [5])).toBeUndefined()
  })

  it('gives every condition kind a default that Core accepts once completed', () => {
    for (const kind of CONDITION_KINDS) {
      const condition = defaultCondition(kind)
      const completed = condition.kind === 'profile' ? { ...condition, key: 'plan' } : condition
      expect(ruleGroupSchema.safeParse({ kind: 'group', op: 'and', children: [completed] }).success).toBe(
        true,
      )
    }
  })

  it('reports local problems', () => {
    expect(conditionProblems({ kind: 'profile', key: '', operator: 'eq', value: 'a' })).toEqual([
      'key_missing',
    ])
    expect(conditionProblems({ kind: 'profile', key: '9x', operator: 'in', value: [] })).toEqual([
      'key_invalid',
      'list_empty',
    ])
    expect(conditionProblems({ kind: 'profile', key: 'constructor', operator: 'exists' })).toEqual([
      'key_invalid',
    ])
    expect(
      conditionProblems({
        kind: 'last_event',
        event: { type: 'custom', name: 'AyumiThing' },
        operator: 'within_days',
        value: 1,
      }),
    ).toEqual(['event_name_reserved'])
    expect(
      conditionProblems({
        kind: 'event_count',
        event: { type: 'custom', name: '' },
        operator: 'gte',
        value: 1,
      }),
    ).toEqual(['event_name_missing'])
    expect(conditionProblems({ kind: 'platform', value: [] })).toEqual(['platform_empty'])
  })

  it('locates schema problems at the condition that has them', () => {
    const invalid = {
      kind: 'group',
      op: 'and',
      children: [emptyGroup(), { kind: 'first_seen', operator: 'within_days', value: 4000 }],
    } as RuleGroup
    const result = validateRuleGroup(invalid)
    expect(result.valid).toBe(false)
    expect([...result.invalidPaths]).toContain('1')
    expect(validateRuleGroup(complexRule).valid).toBe(true)
  })

  it('counts capacity against the limit of 50 conditions', () => {
    const full: RuleGroup = {
      kind: 'group',
      op: 'and',
      children: Array.from({ length: 50 }, () => defaultCondition('identity')),
    }
    expect(capacityOf(full)).toEqual({ conditions: 50, canAddCondition: false, groups: 1, canAddGroup: true })
    expect(capacityOf(emptyGroup())).toEqual({
      conditions: 0,
      canAddCondition: true,
      groups: 1,
      canAddGroup: true,
    })
  })
})

describe('RuleBuilder', () => {
  it('joins the conditions with a word, removes them with an icon button and does not nest boxes', () => {
    const rule: RuleGroup = {
      kind: 'group',
      op: 'or',
      children: [
        { kind: 'platform', value: ['web'] },
        { kind: 'identity', value: 'identified' },
        { kind: 'group', op: 'and', children: [{ kind: 'platform', value: ['ios'] }] },
      ],
    }
    renderWithApp(<Harness initial={rule} onValue={() => undefined} />)
    expect(screen.getAllByText('or')).toHaveLength(2)
    const second = screen.getByRole('listitem', { name: 'Condition 2' })
    const remove = within(second).getByRole('button', { name: 'Remove condition 2' })
    expect(remove.textContent).toBe('')
    expect(remove.querySelector('svg')).not.toBeNull()
    const nested = screen.getByRole('group', { name: 'Group at level 2' })
    expect(nested).not.toHaveClass('bg-subtle')
    expect(within(nested).queryByText('and')).not.toBeInTheDocument()
  })

  it('builds every condition kind from the keyboard-accessible controls', async () => {
    const values: RuleGroup[] = []
    const { user, container } = renderWithApp(
      <Harness initial={emptyGroup()} onValue={(value) => values.push(value)} />,
    )
    expect(screen.getByRole('region', { name: 'Audience rule' })).toBeInTheDocument()
    expect(screen.getByText('An empty group with “all” always matches.')).toBeInTheDocument()
    for (const [index, kind] of CONDITION_KINDS.entries()) {
      await user.click(screen.getAllByRole('button', { name: 'Add condition' })[0]!)
      await user.selectOptions(screen.getByLabelText(`Condition ${index + 1} type`), kind)
    }
    expectAllControlsLabelled(container)
    const profileRow = screen.getByRole('listitem', { name: 'Condition 1' })
    await user.type(within(profileRow).getByLabelText('Property key'), 'plan')
    await user.type(within(profileRow).getByLabelText('Value'), 'gold')
    const countRow = screen.getByRole('listitem', { name: 'Condition 2' })
    await user.selectOptions(within(countRow).getByLabelText('Event type'), 'custom')
    await user.type(within(countRow).getByLabelText('Custom event name'), 'checkout')
    await user.click(within(countRow).getByRole('checkbox', { name: 'Only count the last days' }))
    const result = lastValue(values)
    expect(result.children.map((child) => child.kind)).toEqual([...CONDITION_KINDS])
    expect(result.children[0]).toEqual({ kind: 'profile', key: 'plan', operator: 'eq', value: 'gold' })
    expect(result.children[1]).toEqual({
      kind: 'event_count',
      event: { type: 'custom', name: 'checkout' },
      operator: 'gte',
      value: 1,
      withinDays: 7,
    })
    expect(ruleGroupSchema.safeParse(result).success).toBe(true)
    expect(screen.queryByText('The rule has entries that need attention.')).not.toBeInTheDocument()
  })

  it('edits operators, list values and typed operands', async () => {
    const values: RuleGroup[] = []
    const { user } = renderWithApp(
      <Harness
        initial={{
          kind: 'group',
          op: 'and',
          children: [{ kind: 'profile', key: 'plan', operator: 'eq', value: '' }],
        }}
        onValue={(value) => values.push(value)}
      />,
    )
    const row = screen.getByRole('listitem', { name: 'Condition 1' })
    await user.selectOptions(within(row).getByLabelText('Operator'), 'in')
    expect(screen.getByText('Add at least one value.')).toBeInTheDocument()
    await user.type(within(row).getByLabelText('Values'), 'basic{Enter}plus{Enter}')
    expect(lastValue(values).children[0]).toEqual({
      kind: 'profile',
      key: 'plan',
      operator: 'in',
      value: ['basic', 'plus'],
    })
    await user.selectOptions(within(row).getByLabelText('Operator'), 'exists')
    expect(lastValue(values).children[0]).toEqual({ kind: 'profile', key: 'plan', operator: 'exists' })
    await user.selectOptions(within(row).getByLabelText('Operator'), 'gt')
    await user.selectOptions(within(row).getByLabelText('Value type'), 'number')
    const number = within(row).getByLabelText('Value')
    await user.clear(number)
    await user.type(number, '42.5')
    expect(lastValue(values).children[0]).toEqual({
      kind: 'profile',
      key: 'plan',
      operator: 'gt',
      value: 42.5,
    })
    await user.selectOptions(within(row).getByLabelText('Value type'), 'boolean')
    await user.selectOptions(within(row).getByLabelText('Value'), 'false')
    expect(lastValue(values).children[0]).toEqual({
      kind: 'profile',
      key: 'plan',
      operator: 'gt',
      value: false,
    })
  })

  it('enforces the day bounds of event windows and visits', async () => {
    const values: RuleGroup[] = []
    const { user } = renderWithApp(
      <Harness
        initial={{
          kind: 'group',
          op: 'and',
          children: [
            { kind: 'last_event', event: { type: 'page_view' }, operator: 'within_days', value: 7 },
            { kind: 'first_seen', operator: 'within_days', value: 30 },
          ],
        }}
        onValue={(value) => values.push(value)}
      />,
    )
    const eventRow = screen.getByRole('listitem', { name: 'Condition 1' })
    const days = within(eventRow).getByLabelText('Days')
    await user.clear(days)
    await user.type(days, '31')
    expect(within(eventRow).getByText('Enter a whole number from 1 to 30.')).toBeInTheDocument()
    expect(values.some((value) => (value.children[0] as { value: number }).value === 31)).toBe(false)
    await user.clear(days)
    await user.type(days, '30')
    expect((lastValue(values).children[0] as { value: number }).value).toBe(30)
    const seenRow = screen.getByRole('listitem', { name: 'Condition 2' })
    const seenDays = within(seenRow).getByLabelText('Days')
    await user.clear(seenDays)
    await user.type(seenDays, '3651')
    expect(within(seenRow).getByText('Enter a whole number from 1 to 3650.')).toBeInTheDocument()
    await user.clear(seenDays)
    await user.type(seenDays, '3650')
    expect((lastValue(values).children[1] as { value: number }).value).toBe(3650)
    await user.clear(seenDays)
    await user.type(seenDays, '0')
    expect(within(seenRow).getByText('Enter a whole number from 1 to 3650.')).toBeInTheDocument()
  })

  it('nests groups up to depth 4 and no further', async () => {
    const values: RuleGroup[] = []
    const { user } = renderWithApp(<Harness initial={emptyGroup()} onValue={(value) => values.push(value)} />)
    for (let level = 0; level < 3; level += 1) {
      await user.click(screen.getAllByRole('button', { name: 'Add group' })[0]!)
    }
    expect(screen.getByRole('group', { name: 'Group at level 4' })).toBeInTheDocument()
    const deepest = screen.getByRole('group', { name: 'Group at level 4' })
    expect(within(deepest).getByRole('button', { name: 'Add group' })).toBeDisabled()
    expect(within(deepest).getByText('Groups can be nested at most 4 levels deep.')).toBeInTheDocument()
    await user.click(within(deepest).getByRole('button', { name: 'Add condition' }))
    await user.selectOptions(within(deepest).getByLabelText('Condition 1 type'), 'identity')
    expect(ruleGroupSchema.safeParse(lastValue(values)).success).toBe(true)
    await user.click(within(deepest).getByRole('button', { name: 'Remove group' }))
    expect(screen.queryByRole('group', { name: 'Group at level 4' })).not.toBeInTheDocument()
  })

  it('stops adding conditions at 50', () => {
    const full: RuleGroup = {
      kind: 'group',
      op: 'and',
      children: Array.from({ length: MAX_RULE_CONDITIONS }, () => defaultCondition('identity')),
    }
    renderWithApp(<Harness initial={full} />)
    expect(screen.getByText('50 of 50 conditions')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add condition' })).toBeDisabled()
    expect(screen.getByText('A rule holds at most 50 conditions.')).toBeInTheDocument()
  })

  it('stops adding groups at the group limit of Core instead of failing on save', async () => {
    const branch = (): RuleGroup => ({ kind: 'group', op: 'and', children: [emptyGroup(), emptyGroup()] })
    const full: RuleGroup = { kind: 'group', op: 'and', children: Array.from({ length: 33 }, branch) }
    expect(countGroups(full)).toBe(MAX_RULE_GROUPS)
    expect(ruleGroupSchema.safeParse(full).success).toBe(true)
    const values: RuleGroup[] = []
    const { user } = renderWithApp(<Harness initial={full} onValue={(value) => values.push(value)} />)
    expect(screen.getByText('A rule holds at most 100 groups.')).toBeInTheDocument()
    for (const button of screen.getAllByRole('button', { name: 'Add group' })) expect(button).toBeDisabled()
    const [firstRemove] = screen.getAllByRole('button', { name: 'Remove group' })
    await user.click(firstRemove as HTMLElement)
    expect(screen.queryByText('A rule holds at most 100 groups.')).not.toBeInTheDocument()
    expect(countGroups(lastValue(values))).toBeLessThan(MAX_RULE_GROUPS)
    expect(screen.getAllByRole('button', { name: 'Add group' })[0]).toBeEnabled()
  })

  it('limits list operands to 50', () => {
    const many = Array.from({ length: 50 }, (_, index) => `v${index}`)
    renderWithApp(
      <Harness
        initial={{
          kind: 'group',
          op: 'and',
          children: [{ kind: 'profile', key: 'plan', operator: 'in', value: many }],
        }}
      />,
    )
    expect(screen.getByLabelText('Values')).toBeDisabled()
  })

  it('shows problems inline and in a summary', async () => {
    const { user } = renderWithApp(<Harness initial={emptyGroup()} />)
    await user.click(screen.getByRole('button', { name: 'Add condition' }))
    expect(screen.getByText('Enter a property key.')).toBeInTheDocument()
    expect(screen.getByText('The rule has entries that need attention.')).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Condition 1 type'), 'last_event')
    await user.selectOptions(screen.getByLabelText('Event type'), 'custom')
    await user.type(screen.getByLabelText('Custom event name'), 'ayumi_internal')
    expect(screen.getByText('Names starting with “ayumi” are reserved.')).toBeInTheDocument()
  })

  it("round-trips a complex rule through Core's schema unchanged", async () => {
    const values: RuleGroup[] = []
    const { user } = renderWithApp(<Harness initial={complexRule} onValue={(value) => values.push(value)} />)
    expect(countConditions(complexRule)).toBe(11)
    expect(screen.getAllByText('Pseudonymized value').length).toBeGreaterThanOrEqual(2)
    expect(
      screen.getByText('Values for this key are pseudonymized by the server when the rule is saved.'),
    ).toBeInTheDocument()
    const negate = screen.getAllByRole('switch', { name: /Invert this group/ })[1]!
    expect(negate).toHaveAttribute('aria-checked', 'true')
    await user.click(negate)
    await user.click(negate)
    const output = lastValue(values)
    expect(output).toEqual(complexRule)
    expect(ruleGroupSchema.parse(JSON.parse(JSON.stringify(output)))).toEqual(complexRule)
  })

  it('accepts a rule nested to the maximum depth', () => {
    const deep = nest(4, { kind: 'identity', value: 'identified' })
    expect(ruleGroupSchema.safeParse(deep).success).toBe(true)
    renderWithApp(<Harness initial={deep} />)
    expect(screen.getByRole('group', { name: 'Group at level 4' })).toBeInTheDocument()
  })

  it('reaches the add buttons with Tab and toggles the group operator', async () => {
    const values: RuleGroup[] = []
    const { user } = renderWithApp(<Harness initial={emptyGroup()} onValue={(value) => values.push(value)} />)
    await expectReachableByTab(user, screen.getByRole('button', { name: 'Add condition' }))
    await user.keyboard('{Enter}')
    expect(lastValue(values).children).toHaveLength(1)
    await user.selectOptions(screen.getByLabelText('How the conditions combine'), 'or')
    expect(lastValue(values).op).toBe('or')
    await user.click(screen.getByRole('button', { name: 'Remove condition 1' }))
    expect(lastValue(values).children).toHaveLength(0)
    expect(screen.getByText('An empty group with “any” never matches.')).toBeInTheDocument()
  })

  it('is read-only when disabled', () => {
    renderWithApp(<RuleBuilder value={complexRule} onChange={() => undefined} disabled />)
    expect(
      screen
        .getAllByRole('button', { name: 'Add condition' })
        .every((button) => button.hasAttribute('disabled')),
    ).toBe(true)
    expect(screen.getAllByRole('combobox').every((select) => select.hasAttribute('disabled'))).toBe(true)
  })

  it('is translated', () => {
    renderWithApp(<Harness initial={complexRule} />, { language: 'ja' })
    expect(screen.getAllByRole('button', { name: '条件を追加' }).length).toBeGreaterThan(0)
    expect(screen.getAllByText('伏せた値').length).toBeGreaterThan(0)
  })
})
