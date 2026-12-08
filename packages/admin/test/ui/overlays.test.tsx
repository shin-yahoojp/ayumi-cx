import { screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../src/api/index.js'
import {
  Button,
  ConfirmDialog,
  DateRangePicker,
  Dialog,
  TagInput,
  addDays,
  lastDays,
  rangeProblem,
  type DateRange,
} from '../../src/ui/index.js'
import { renderWithApp } from '../support/index.js'

function DialogHarness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true)
        }}
      >
        Open settings
      </Button>
      <p data-testid="outside">Page content</p>
      <Dialog
        open={open}
        onClose={() => {
          onClose?.()
          setOpen(false)
        }}
        title="Settings"
        description="Change how this works."
        footer={<Button>Apply</Button>}
        footerNote="Applies to this environment only."
      >
        <label>
          First field
          <input />
        </label>
      </Dialog>
    </>
  )
}

describe('Dialog', () => {
  it('writes the footer note next to the footer actions', async () => {
    const { user } = renderWithApp(<DialogHarness />)
    await user.click(screen.getByRole('button', { name: 'Open settings' }))
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(within(dialog).getByText('Applies to this environment only.')).toBeInTheDocument()
  })

  it('moves focus inside, labels itself, traps Tab and restores focus on Escape', async () => {
    const onClose = vi.fn()
    const { user } = renderWithApp(<DialogHarness onClose={onClose} />)
    const opener = screen.getByRole('button', { name: 'Open settings' })
    await user.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAccessibleDescription('Change how this works.')
    const close = within(dialog).getByRole('button', { name: 'Close' })
    expect(close).toHaveFocus()
    await user.tab()
    expect(within(dialog).getByRole('textbox', { name: 'First field' })).toHaveFocus()
    await user.tab()
    expect(within(dialog).getByRole('button', { name: 'Apply' })).toHaveFocus()
    await user.tab()
    expect(close).toHaveFocus()
    await user.tab({ shift: true })
    expect(within(dialog).getByRole('button', { name: 'Apply' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
  })

  it('makes the rest of the page inert while open, except the notification region', async () => {
    const { user, container } = renderWithApp(<DialogHarness />)
    await user.click(screen.getByRole('button', { name: 'Open settings' }))
    expect(container).toHaveAttribute('inert')
    expect(screen.getByRole('region', { name: 'Notifications' })).not.toHaveAttribute('inert')
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(container).not.toHaveAttribute('inert')
  })
})

describe('ConfirmDialog', () => {
  it('names the consequence and confirms', async () => {
    const onConfirm = vi.fn(() => Promise.resolve())
    const onCancel = vi.fn()
    const { user } = renderWithApp(
      <ConfirmDialog
        open
        title="Archive campaign?"
        consequence="Visitors stop seeing it and it can no longer be edited."
        confirmLabel="Archive"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    )
    const dialog = screen.getByRole('alertdialog', { name: 'Archive campaign?' })
    expect(dialog).toHaveAccessibleDescription('Visitors stop seeing it and it can no longer be edited.')
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('requires the exact word before erasing', async () => {
    const onConfirm = vi.fn(() => Promise.resolve())
    const { user } = renderWithApp(
      <ConfirmDialog
        open
        title="Erase profile?"
        consequence="All stored data of this profile is deleted for good."
        confirmLabel="Erase"
        confirmWord="ERASE"
        onConfirm={onConfirm}
        onCancel={() => undefined}
      />,
    )
    const confirm = screen.getByRole('button', { name: 'Erase' })
    expect(confirm).toBeDisabled()
    const input = screen.getByLabelText('Type ERASE to confirm')
    await user.type(input, 'erase')
    expect(screen.getByText('The text does not match.')).toBeInTheDocument()
    expect(confirm).toBeDisabled()
    await user.clear(input)
    await user.type(input, 'ERASE{Enter}')
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('shows the failure and stays open', async () => {
    const onConfirm = vi.fn(() =>
      Promise.reject(
        new ApiError({ status: 409, code: 'invalid_state', message: 'The campaign is not paused.' }),
      ),
    )
    const { user } = renderWithApp(
      <ConfirmDialog
        open
        title="Publish?"
        consequence="Visitors start seeing it."
        confirmLabel="Publish"
        tone="primary"
        onConfirm={onConfirm}
        onCancel={() => undefined}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Publish' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Publish?' })
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The campaign is not paused.')
    expect(within(dialog).getByRole('button', { name: 'Publish' })).toBeEnabled()
  })

  it('draws no empty band between the consequence and the buttons when there is nothing else to say', async () => {
    const onConfirm = vi.fn(() =>
      Promise.reject(new ApiError({ status: 409, code: 'invalid_state', message: 'Not now.' })),
    )
    const { user } = renderWithApp(
      <ConfirmDialog
        open
        title="Submit for review?"
        consequence="The content is frozen until it is approved or rejected."
        confirmLabel="Submit"
        tone="primary"
        onConfirm={onConfirm}
        onCancel={() => undefined}
      />,
    )
    const dialog = screen.getByRole('alertdialog', { name: 'Submit for review?' })
    expect(Array.from(dialog.children).filter((part) => part.textContent === '')).toEqual([])
    expect(dialog.children).toHaveLength(2)
    await user.click(within(dialog).getByRole('button', { name: 'Submit' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Not now.')
    expect(dialog.children).toHaveLength(3)
  })

  it('keeps the details between the consequence and the buttons', () => {
    renderWithApp(
      <ConfirmDialog
        open
        title="Publish now?"
        consequence="Visitors start seeing it."
        confirmLabel="Publish"
        tone="primary"
        details={<p>Everyone on the shop pages</p>}
        onConfirm={() => undefined}
        onCancel={() => undefined}
      />,
    )
    const dialog = screen.getByRole('alertdialog', { name: 'Publish now?' })
    expect(dialog.children).toHaveLength(3)
    expect(dialog.children[1]).toHaveTextContent('Everyone on the shop pages')
  })

  it('cancels with Escape', async () => {
    const onCancel = vi.fn()
    const { user } = renderWithApp(
      <ConfirmDialog
        open
        title="Revoke key?"
        consequence="Requests with it fail."
        confirmLabel="Revoke"
        onConfirm={() => undefined}
        onCancel={onCancel}
      />,
    )
    await user.keyboard('{Escape}')
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})

describe('TagInput', () => {
  function Harness({ max, validate }: { max?: number; validate?: (value: string) => string | null }) {
    const [values, setValues] = useState<string[]>(['alpha'])
    return (
      <TagInput
        label="Event names"
        values={values}
        onChange={setValues}
        suggestions={['alpha', 'beta']}
        {...(max !== undefined ? { maxTags: max } : {})}
        {...(validate ? { validate } : {})}
      />
    )
  }

  it('adds with Enter and comma, refuses duplicates and removes with Backspace or the button', async () => {
    const { user } = renderWithApp(<Harness />)
    const input = screen.getByLabelText('Event names')
    await user.type(input, 'beta{Enter}')
    await user.type(input, 'gamma,')
    const list = screen.getByRole('list', { name: 'Event names: Values' })
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.firstChild?.textContent),
    ).toEqual(['alpha', 'beta', 'gamma'])
    await user.type(input, 'alpha{Enter}')
    expect(screen.getByText('This value is already in the list.')).toBeInTheDocument()
    await user.clear(input)
    await user.keyboard('{Backspace}')
    expect(screen.queryByText('gamma')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remove alpha' }))
    expect(screen.queryByText('alpha')).not.toBeInTheDocument()
  })

  it('enforces the maximum and the validator', async () => {
    const { user } = renderWithApp(
      <Harness max={2} validate={(value) => (value.startsWith('x') ? 'No x.' : null)} />,
    )
    const input = screen.getByLabelText('Event names')
    await user.type(input, 'xray{Enter}')
    expect(screen.getByText('No x.')).toBeInTheDocument()
    expect(input).toHaveAttribute('aria-invalid', 'true')
    await user.clear(input)
    await user.type(input, 'beta{Enter}')
    expect(input).toBeDisabled()
  })
})

describe('DateRangePicker', () => {
  it('computes ranges and problems', () => {
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(lastDays('2026-12-04', 7)).toEqual({ from: '2026-11-28', to: '2026-12-04' })
    expect(rangeProblem({ from: '2026-01-01', to: '2026-04-03' }, 92)).toBeNull()
    expect(rangeProblem({ from: '2026-01-01', to: '2026-04-04' }, 92)).toBe('invalid')
    expect(rangeProblem({ from: '2026-02-02', to: '2026-02-01' }, 92)).toBe('invalid')
    expect(rangeProblem({ from: '2026-02-30', to: '2026-03-01' }, 92)).toBe('invalid')
    expect(rangeProblem({ from: '2026-12-01', to: '2026-12-05' }, 92, '2026-12-04')).toBe('future')
  })

  function Harness({ onChange }: { onChange: (range: DateRange) => void }) {
    const [range, setRange] = useState<DateRange>({ from: '2026-11-28', to: '2026-12-04' })
    return (
      <>
        <DateRangePicker
          label="Period"
          value={range}
          max="2026-12-04"
          onChange={(next) => {
            onChange(next)
            setRange(next)
          }}
        />
        <output>{`${range.from}..${range.to}`}</output>
      </>
    )
  }

  it('emits only valid ranges and explains invalid ones', async () => {
    const onChange = vi.fn()
    const { user } = renderWithApp(<Harness onChange={onChange} />)
    expect(screen.getByRole('group', { name: 'Period' })).toBeInTheDocument()
    const from = screen.getByLabelText('From')
    await user.clear(from)
    await user.type(from, '2026-12-10')
    expect(await screen.findByText(/must not be after the end/)).toBeInTheDocument()
    expect(from).toHaveAttribute('aria-invalid', 'true')
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ from: '2026-12-10' }))
    await user.click(screen.getByRole('button', { name: 'Last 30 days' }))
    expect(onChange).toHaveBeenLastCalledWith({ from: '2026-11-05', to: '2026-12-04' })
    await waitFor(() => {
      expect(screen.queryByText(/must not be after the end/)).not.toBeInTheDocument()
    })
    expect(screen.getByText('2026-11-05..2026-12-04')).toBeInTheDocument()
  })
})
