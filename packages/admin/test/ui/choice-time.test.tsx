import { screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { createFormatters } from '../../src/i18n/index.js'
import { RelativeTime, Segmented, Switch, Tabs } from '../../src/ui/index.js'
import { renderWithApp } from '../support/index.js'

describe('Switch', () => {
  it('states on and off in words as well as by position', async () => {
    const onChange = vi.fn()
    function Harness() {
      const [on, setOn] = useState(false)
      return (
        <Switch
          label="Notify"
          checked={on}
          onChange={(next) => {
            onChange(next)
            setOn(next)
          }}
        />
      )
    }
    const { user } = renderWithApp(<Harness />)
    const control = screen.getByRole('switch', { name: 'Notify' })
    expect(control).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByText('Off')).toBeInTheDocument()
    await user.click(control)
    expect(onChange).toHaveBeenCalledWith(true)
    expect(control).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('On')).toBeInTheDocument()
  })

  it('does not toggle while disabled', async () => {
    const onChange = vi.fn()
    const { user } = renderWithApp(<Switch label="Notify" checked={false} onChange={onChange} disabled />)
    await user.click(screen.getByRole('switch', { name: 'Notify' }))
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('Segmented', () => {
  const options = [
    { value: 'a', label: 'Alpha' },
    { value: 'b', label: 'Beta' },
    { value: 'c', label: 'Gamma', disabled: true },
  ]

  it('is a named radio group with one choice selected', () => {
    renderWithApp(<Segmented label="Range" value="b" options={options} onChange={() => undefined} />)
    const group = screen.getByRole('radiogroup', { name: 'Range' })
    expect(group).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Beta' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Alpha' })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: 'Gamma' })).toBeDisabled()
  })

  it('reports the chosen value', async () => {
    const onChange = vi.fn()
    const { user } = renderWithApp(
      <Segmented label="Range" value="b" options={options} onChange={onChange} />,
    )
    await user.click(screen.getByRole('radio', { name: 'Alpha' }))
    expect(onChange).toHaveBeenCalledWith('a')
  })
})

describe('Tabs', () => {
  it('shows a count beside the label and supports the segmented form', () => {
    renderWithApp(
      <Tabs
        label="State"
        variant="segmented"
        tabs={[
          { id: 'all', label: 'All', content: <p>everything</p>, count: 3 },
          { id: 'none', label: 'None', content: <p>nothing</p>, count: 0 },
        ]}
      />,
    )
    expect(screen.getByRole('tab', { name: 'All 3' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'None 0' })).toBeInTheDocument()
  })
})

describe('relative times', () => {
  const now = Date.parse('2026-12-08T03:00:00.000Z')
  const ago = (ms: number) => new Date(now - ms).toISOString()
  const minutes = (count: number) => count * 60_000
  const hours = (count: number) => count * 3_600_000

  it('writes recent times by their distance from now', () => {
    const format = createFormatters('en', 'UTC', () => now, 'Asia/Tokyo')
    expect(format.relative(ago(20_000))).toBe('now')
    expect(format.relative(ago(minutes(3)))).toBe('3 minutes ago')
    expect(format.relative(ago(hours(2)))).toBe('2 hours ago')
  })

  it('writes yesterday with the time, then the date', () => {
    const format = createFormatters('en', 'UTC', () => now, 'Asia/Tokyo')
    expect(format.relative('2026-12-07T09:42:00.000Z')).toBe('yesterday 6:42 PM')
    expect(format.relative('2026-11-30T09:42:00.000Z')).toBe('Nov 30')
    expect(format.relative('2025-11-30T09:42:00.000Z')).toBe('Nov 30, 2025')
  })

  it('follows the language and the time zone', () => {
    const format = createFormatters('ja', 'UTC', () => now, 'Asia/Tokyo')
    expect(format.relative(ago(minutes(3)))).toBe('3 分前')
    expect(format.relative('2026-12-07T09:42:00.000Z')).toContain('昨日')
    expect(format.relative('2026-11-30T09:42:00.000Z')).toBe('11月30日')
  })

  it('judges today and yesterday in the operator own time zone, not the reporting one', () => {
    const justAfterMidnightInTokyo = Date.parse('2026-12-07T15:30:00.000Z')
    const utc = createFormatters('en', 'UTC', () => justAfterMidnightInTokyo, 'Asia/Tokyo')
    expect(utc.relative('2026-12-07T05:00:00.000Z')).toBe('yesterday 2:00 PM')
    const sameZone = createFormatters('en', 'UTC', () => justAfterMidnightInTokyo, 'UTC')
    expect(sameZone.relative('2026-12-07T05:00:00.000Z')).toBe('10 hours ago')
  })

  it('writes the exact time in the same zone as the relative one, with the name of the zone', () => {
    const justAfterMidnightInTokyo = Date.parse('2026-12-07T15:30:00.000Z')
    const format = createFormatters('en', 'UTC', () => justAfterMidnightInTokyo, 'Asia/Tokyo')
    expect(format.relative('2026-12-07T05:00:00.000Z')).toBe('yesterday 2:00 PM')
    expect(format.exact('2026-12-07T05:00:00.000Z')).toBe('Dec 7, 2026, 2:00 PM GMT+9')
    expect(format.exact(justAfterMidnightInTokyo + minutes(5))).toBe('Dec 8, 2026, 12:35 AM GMT+9')
    expect(format.exact(null)).toBe('—')
  })

  it('does not call a time in the future relative, and shows a dash for no value', () => {
    const format = createFormatters('en', 'UTC', () => now, 'UTC')
    expect(format.relative(new Date(now + minutes(5)).toISOString())).toBe(format.exact(now + minutes(5)))
    expect(format.relative(null)).toBe('—')
    expect(format.relative('not a date')).toBe('—')
  })

  it('keeps the exact time in a time element', () => {
    const instant = new Date(Date.now() - minutes(3)).toISOString()
    renderWithApp(<RelativeTime value={instant} />)
    const element = document.querySelector('time')
    expect(element).toHaveAttribute('datetime', instant)
    expect(element?.textContent).toMatch(/3 minutes ago/)
  })
})
