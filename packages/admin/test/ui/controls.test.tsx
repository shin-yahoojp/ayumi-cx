import { act, fireEvent, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../src/api/index.js'
import {
  Badge,
  Button,
  Checkbox,
  CopyField,
  DataTable,
  EmptyState,
  ErrorState,
  Notice,
  Pagination,
  RateBar,
  RadioGroup,
  SelectField,
  SelectionBar,
  Skeleton,
  Switch,
  Tabs,
  TextAreaField,
  TextField,
  nextSort,
  useToast,
  type SortState,
} from '../../src/ui/index.js'
import { expectAllControlsLabelled, renderWithApp } from '../support/index.js'

describe('Button', () => {
  it('defaults to type button and reports a busy state', async () => {
    const onClick = vi.fn()
    const { rerender, user } = renderWithApp(<Button onClick={onClick}>Save</Button>)
    const button = screen.getByRole('button', { name: 'Save' })
    expect(button).toHaveAttribute('type', 'button')
    await user.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
    rerender(<Button loading>Save</Button>)
    expect(screen.getByRole('button', { name: /Save/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Save/ })).toHaveAttribute('aria-busy', 'true')
  })
})

describe('form fields', () => {
  it('binds the label, hint and error to the control', () => {
    renderWithApp(
      <TextField
        label="Name"
        hint="Shown to operators"
        error="Enter a name."
        required
        value=""
        onChange={() => undefined}
      />,
    )
    const input = screen.getByLabelText(/Name/)
    expect(input).toBeRequired()
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('Shown to operators Enter a name.')
    expect(screen.getByText('(required)')).toBeInTheDocument()
  })

  it('omits the error state when there is no error', () => {
    renderWithApp(<TextAreaField label="Notes" value="" onChange={() => undefined} />)
    const area = screen.getByLabelText('Notes')
    expect(area).not.toHaveAttribute('aria-invalid')
    expect(area).not.toHaveAttribute('aria-describedby')
  })

  it('selects only offered values', async () => {
    const onValueChange = vi.fn()
    const { user } = renderWithApp(
      <SelectField
        label="Kind"
        value="a"
        onValueChange={onValueChange}
        options={[
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta' },
        ]}
      />,
    )
    await user.selectOptions(screen.getByLabelText('Kind'), 'b')
    expect(onValueChange).toHaveBeenCalledWith('b')
  })

  it('labels every control of a form', () => {
    const { container } = renderWithApp(
      <form>
        <TextField label="One" value="" onChange={() => undefined} />
        <Checkbox label="Two" checked={false} onChange={() => undefined} />
        <Switch label="Three" checked={false} onChange={() => undefined} />
      </form>,
    )
    expectAllControlsLabelled(container)
  })
})

describe('Checkbox, RadioGroup and Switch', () => {
  it('toggles a checkbox from the keyboard', async () => {
    function Harness() {
      const [checked, setChecked] = useState(false)
      return (
        <Checkbox label="Include drafts" hint="Also lists drafts" checked={checked} onChange={setChecked} />
      )
    }
    const { user } = renderWithApp(<Harness />)
    const box = screen.getByRole('checkbox', { name: 'Include drafts' })
    expect(box).toHaveAccessibleDescription('Also lists drafts')
    await user.tab()
    expect(box).toHaveFocus()
    await user.keyboard(' ')
    expect(box).toBeChecked()
  })

  it('groups radios under a legend and reports the choice', async () => {
    const onChange = vi.fn()
    const { user } = renderWithApp(
      <RadioGroup
        legend="Audience"
        value="all"
        onChange={onChange}
        options={[
          { value: 'all', label: 'Everyone' },
          { value: 'identified', label: 'Identified users', hint: 'Signed in' },
        ]}
      />,
    )
    expect(screen.getByRole('group', { name: 'Audience' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Everyone' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'Identified users' }))
    expect(onChange).toHaveBeenCalledWith('identified')
  })

  it('exposes a switch with its state and toggles it with Enter and Space', async () => {
    function Harness() {
      const [on, setOn] = useState(false)
      return <Switch label="Negate" checked={on} onChange={setOn} />
    }
    const { user } = renderWithApp(<Harness />)
    const toggle = screen.getByRole('switch', { name: 'Negate' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    toggle.focus()
    await user.keyboard('{Enter}')
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await user.keyboard(' ')
    expect(toggle).toHaveAttribute('aria-checked', 'false')
  })
})

describe('Tabs', () => {
  const tabs = [
    { id: 'one', label: 'First', content: <p>First panel</p> },
    { id: 'two', label: 'Second', content: <p>Second panel</p>, disabled: true },
    { id: 'three', label: 'Third', content: <p>Third panel</p> },
  ]

  it('uses roving focus with arrow keys, Home and End and skips disabled tabs', async () => {
    const { user } = renderWithApp(<Tabs label="Sections" tabs={tabs} />)
    expect(screen.getByRole('tablist', { name: 'Sections' })).toBeInTheDocument()
    const first = screen.getByRole('tab', { name: 'First' })
    expect(first).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Third' })).toHaveAttribute('tabindex', '-1')
    await user.tab()
    expect(first).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Third' })).toHaveFocus()
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Third panel')
    await user.keyboard('{ArrowRight}')
    expect(first).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: 'Third' })).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{Home}')
    expect(first).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'First' })).toHaveTextContent('First panel')
  })
})

interface Row {
  id: string
  name: string
  count: number
}

describe('DataTable and Pagination', () => {
  const rows: Row[] = [
    { id: 'a', name: 'Alpha', count: 2 },
    { id: 'b', name: 'Beta', count: 1 },
  ]

  it('cycles the sort direction', () => {
    expect(nextSort(null, 'name')).toEqual({ column: 'name', direction: 'ascending' })
    expect(nextSort({ column: 'name', direction: 'ascending' }, 'name')).toEqual({
      column: 'name',
      direction: 'descending',
    })
    expect(nextSort({ column: 'name', direction: 'descending' }, 'count')).toEqual({
      column: 'count',
      direction: 'ascending',
    })
  })

  it('labels each cell and keeps the table roles when rows become cards below 768 pixels', () => {
    renderWithApp(
      <DataTable<Row>
        caption="Things"
        rows={rows}
        rowKey={(row) => row.id}
        cardsBelowMd
        columns={[
          { id: 'name', header: 'Name', cell: (row) => row.name, rowHeader: true },
          { id: 'count', header: 'Count', cell: (row) => row.count },
          { id: 'actions', header: 'Actions', cell: (row) => `Open ${row.name}`, cardCorner: true },
        ]}
      />,
    )
    const table = screen.getByRole('table', { name: 'Things' })
    expect(table).toHaveAttribute('role', 'table')
    expect(table.className).toContain('max-md:block')
    const [header, alpha] = within(table).getAllByRole('row')
    expect(header).toHaveAttribute('role', 'row')
    expect(within(header!).getAllByRole('columnheader')).toHaveLength(3)
    expect(within(alpha!).getByRole('rowheader', { name: 'Alpha' })).not.toHaveAttribute('data-label')
    const [count, actions] = within(alpha!).getAllByRole('cell')
    expect(count).toHaveAttribute('data-label', 'Count')
    expect(count!.className).toContain('max-md:before:content-[attr(data-label)]')
    expect(actions).toHaveTextContent('Open Alpha')
    expect(actions).not.toHaveAttribute('data-label')
    expect(actions!.className).toContain('max-md:col-start-2')
  })

  it('keeps the plain table without card labels unless asked', () => {
    renderWithApp(
      <DataTable<Row>
        caption="Things"
        rows={rows}
        rowKey={(row) => row.id}
        columns={[
          { id: 'name', header: 'Name', cell: (row) => row.name, rowHeader: true },
          { id: 'count', header: 'Count', cell: (row) => row.count },
        ]}
      />,
    )
    const table = screen.getByRole('table', { name: 'Things' })
    expect(table).not.toHaveAttribute('role')
    expect(table.className).not.toContain('max-md:')
    expect(within(table).getAllByRole('cell')[0]).not.toHaveAttribute('data-label')
  })

  it('renders sortable headers with aria-sort and sorts on activation', async () => {
    function Harness() {
      const [sort, setSort] = useState<SortState | null>(null)
      const sorted = [...rows].sort((a, b) => {
        if (!sort) return 0
        const order = sort.column === 'count' ? a.count - b.count : a.name.localeCompare(b.name)
        return sort.direction === 'ascending' ? order : -order
      })
      return (
        <DataTable<Row>
          caption="Things"
          rows={sorted}
          rowKey={(row) => row.id}
          sort={sort}
          onSortChange={setSort}
          columns={[
            { id: 'name', header: 'Name', cell: (row) => row.name, sortable: true, rowHeader: true },
            { id: 'count', header: 'Count', cell: (row) => row.count, sortable: true, align: 'end' },
          ]}
        />
      )
    }
    const { user } = renderWithApp(<Harness />)
    const table = screen.getByRole('table', { name: 'Things' })
    const countHeader = within(table).getAllByRole('columnheader')[1]!
    expect(countHeader).toHaveAttribute('aria-sort', 'none')
    await user.click(screen.getByRole('button', { name: 'Sort by Count' }))
    expect(countHeader).toHaveAttribute('aria-sort', 'ascending')
    expect(
      within(table)
        .getAllByRole('rowheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Beta', 'Alpha'])
    screen.getByRole('button', { name: 'Sort by Count' }).focus()
    await user.keyboard('{Enter}')
    expect(countHeader).toHaveAttribute('aria-sort', 'descending')
    expect(
      within(table)
        .getAllByRole('rowheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Alpha', 'Beta'])
  })

  it('shows the empty text in an empty table', () => {
    renderWithApp(
      <DataTable<Row>
        caption="Things"
        rows={[]}
        rowKey={(row) => row.id}
        columns={[{ id: 'n', header: 'N', cell: (row) => row.name }]}
      />,
    )
    expect(screen.getByText('Nothing to show.')).toBeInTheDocument()
  })

  it('pages forward and back and disables the ends', async () => {
    const onNext = vi.fn()
    const onPrevious = vi.fn()
    const { user, rerender } = renderWithApp(
      <Pagination pageIndex={0} hasPrevious={false} hasNext onNext={onNext} onPrevious={onPrevious} />,
    )
    expect(screen.getByRole('navigation', { name: 'Pagination' })).toHaveTextContent('Page 1')
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Next page' }))
    expect(onNext).toHaveBeenCalledTimes(1)
    rerender(<Pagination pageIndex={1} hasPrevious hasNext={false} onNext={onNext} onPrevious={onPrevious} />)
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Previous page' }))
    expect(onPrevious).toHaveBeenCalledTimes(1)
  })
})

describe('status widgets', () => {
  it('writes badge text and notices with the right role', () => {
    renderWithApp(
      <>
        <Badge tone="success">Published</Badge>
        <Notice tone="danger" urgent title="Stopped">
          Details
        </Notice>
        <Notice>Calm</Notice>
      </>,
    )
    expect(screen.getByText('Published')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('StoppedDetails')
    expect(screen.getByText('Calm').closest('[role="status"]')).not.toBeNull()
  })

  it('shows empty, loading and error states', async () => {
    const onRetry = vi.fn()
    const error = new ApiError({ status: 404, code: 'not_found', message: 'Not found.', requestId: 'req_9' })
    const { user } = renderWithApp(
      <>
        <EmptyState title="Nothing here" description="Create one." />
        <Skeleton lines={2} />
        <ErrorState error={error} onRetry={onRetry} />
      </>,
    )
    expect(screen.getByText('Nothing here')).toBeInTheDocument()
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('This item does not exist or was removed.')
    expect(alert).toHaveTextContent('Request ID: req_9')
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalled()
  })

  it('maps error codes to readable text in both languages', () => {
    const errors = [
      new ApiError({ status: 429, code: 'rate_limited', message: 'x', retryAfterSeconds: 12 }),
      new ApiError({ status: 0, code: 'network_error', message: 'x' }),
      new ApiError({ status: 403, code: 'forbidden', message: 'x' }),
      new ApiError({
        status: 409,
        code: 'self_approval',
        message: 'You cannot approve your own submission.',
      }),
      new Error('boom'),
    ]
    renderWithApp(
      <>
        {errors.map((error, index) => (
          <ErrorState key={index} error={error} />
        ))}
      </>,
      { language: 'ja' },
    )
    const texts = screen.getAllByRole('alert').map((alert) => alert.textContent)
    expect(texts[0]).toContain('12 秒後')
    expect(texts[1]).toContain('サーバーに接続できません')
    expect(texts[2]).toContain('権限がありません')
    expect(texts[3]).toContain('You cannot approve your own submission.')
    expect(texts[4]).toContain('想定外のエラー')
  })
})

describe('RateBar and SelectionBar', () => {
  it('draws the filled part from the ratio and never writes a width that is not a number', () => {
    const widths = (ratio: number) => {
      const { container, unmount } = renderWithApp(<RateBar ratio={ratio} />)
      const found = [...container.querySelectorAll('rect')].map((rect) => rect.getAttribute('width'))
      unmount()
      return found
    }
    expect(widths(0.5)).toEqual(['72', '36'])
    expect(widths(2)).toEqual(['72', '72'])
    expect(widths(-1)).toEqual(['72', '0'])
    expect(widths(Number.NaN)).toEqual(['72', '0'])
    expect(widths(Number.POSITIVE_INFINITY)).toEqual(['72', '0'])
  })

  it('says how many are selected, clears on request and is absent with none', async () => {
    const onClear = vi.fn()
    const { user, rerender } = renderWithApp(
      <SelectionBar count={3} onClear={onClear}>
        <span>Extra</span>
      </SelectionBar>,
    )
    expect(screen.getByText('3 selected')).toBeInTheDocument()
    expect(screen.getByText('Extra')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(onClear).toHaveBeenCalledTimes(1)
    rerender(<SelectionBar count={0} onClear={onClear} />)
    expect(screen.queryByText(/selected/)).toBeNull()
  })

  it('fixes the table layout and applies the width class only when a column asks for one', () => {
    const rows = [{ id: 'a', name: 'Alpha' }]
    const view = renderWithApp(
      <DataTable
        caption="Widths"
        rows={rows}
        rowKey={(row) => row.id}
        columns={[
          { id: 'name', header: 'Name', widthClass: 'w-40', cell: (row) => row.name },
          { id: 'other', header: 'Other', cell: () => 'x' },
        ]}
      />,
    )
    expect(screen.getByRole('table')).toHaveClass('table-fixed')
    expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveClass('w-40')
    expect(screen.getByRole('columnheader', { name: 'Other' })).not.toHaveClass('w-40')
    view.unmount()
    renderWithApp(
      <DataTable
        caption="Plain"
        rows={rows}
        rowKey={(row) => row.id}
        columns={[{ id: 'name', header: 'Name', cell: (row) => row.name }]}
      />,
    )
    expect(screen.getByRole('table')).not.toHaveClass('table-fixed')
  })
})

describe('toasts', () => {
  it('keeps a failure on screen in an alert region and removes the others after four seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      function Trigger() {
        const toast = useToast()
        return (
          <button
            type="button"
            onClick={() => {
              toast.show({ message: 'Failed to sign out.', tone: 'danger' })
              toast.show({ message: 'Saved.', tone: 'success' })
            }}
          >
            Notify
          </button>
        )
      }
      renderWithApp(<Trigger />)
      fireEvent.click(screen.getByRole('button', { name: 'Notify' }))
      const region = screen.getByRole('region', { name: 'Notifications' })
      expect(within(within(region).getByRole('alert')).getByText('Failed to sign out.')).toBeInTheDocument()
      expect(within(within(region).getByRole('status')).getByText('Saved.')).toBeInTheDocument()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_900)
      })
      expect(within(region).getByText('Saved.')).toBeInTheDocument()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(within(region).queryByText('Saved.')).toBeNull()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(within(region).getByText('Failed to sign out.')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('announces messages politely and removes them after a while', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      function Trigger() {
        const toast = useToast()
        return (
          <button
            type="button"
            onClick={() => {
              toast.show({ message: 'Saved.', tone: 'success' })
            }}
          >
            Notify
          </button>
        )
      }
      renderWithApp(<Trigger />)
      fireEvent.click(screen.getByRole('button', { name: 'Notify' }))
      const region = screen.getByRole('region', { name: 'Notifications' })
      const live = within(region).getByRole('status')
      expect(live).toHaveAttribute('aria-live', 'polite')
      expect(live).toHaveTextContent('Saved.')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_500)
      })
      expect(live).not.toHaveTextContent('Saved.')
    } finally {
      vi.useRealTimers()
    }
  })

  it('can be dismissed', async () => {
    function Trigger() {
      const toast = useToast()
      return (
        <button
          type="button"
          onClick={() => {
            toast.show({ message: 'Copied.' })
          }}
        >
          Notify
        </button>
      )
    }
    const { user } = renderWithApp(<Trigger />)
    await user.click(screen.getByRole('button', { name: 'Notify' }))
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('Copied.')).not.toBeInTheDocument()
  })
})

describe('CopyField', () => {
  it('copies the value and announces the result', async () => {
    const { user } = renderWithApp(
      <CopyField
        label="Invitation link"
        value="https://console.example.com/admin/#/redeem/abc"
        hint="Shown once"
      />,
    )
    const writeText = vi.spyOn(window.navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    expect(screen.getByLabelText('Invitation link')).toHaveAttribute('readonly')
    expect(screen.getByLabelText('Invitation link')).toHaveAccessibleDescription('Shown once')
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith('https://console.example.com/admin/#/redeem/abc')
    expect(await screen.findByText('Copied to the clipboard.')).toBeInTheDocument()
  })

  it('explains a failed copy', async () => {
    const { user } = renderWithApp(<CopyField label="Secret" value="s" multiline />)
    vi.spyOn(window.navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(await screen.findByText(/Copying failed/)).toBeInTheDocument()
  })
})
