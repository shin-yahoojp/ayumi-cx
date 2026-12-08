import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Button,
  ICON_NAMES,
  buttonClasses,
  Icon,
  IconButton,
  Menu,
  Steps,
  StepsArt,
  Tooltip,
} from '../../src/ui/index.js'
import { renderWithApp } from '../support/index.js'

describe('Icon', () => {
  it('is decorative and draws every named icon', () => {
    expect(ICON_NAMES.length).toBeGreaterThanOrEqual(47)
    for (const name of ICON_NAMES) {
      const { container, unmount } = render(<Icon name={name} />)
      const svg = container.querySelector('svg')
      expect(svg).toHaveAttribute('aria-hidden', 'true')
      expect(svg?.children.length).toBeGreaterThan(0)
      unmount()
    }
  })
})

describe('IconButton', () => {
  it('is named by its required label and keeps the icon out of the name', async () => {
    const onClick = vi.fn()
    const { user } = renderWithApp(<IconButton icon="x" label="Close" onClick={onClick} />)
    const button = screen.getByRole('button', { name: 'Close' })
    expect(button).toHaveAttribute('type', 'button')
    await user.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('Button states', () => {
  it('does not fade a disabled button and keeps danger outlined unless solid', () => {
    renderWithApp(
      <>
        <Button disabled>Off</Button>
        <Button variant="danger">Archive</Button>
        <Button variant="danger" solid>
          Delete
        </Button>
      </>,
    )
    expect(screen.getByRole('button', { name: 'Off' }).className).not.toContain('opacity-50')
    expect(screen.getByRole('button', { name: 'Archive' }).className).not.toContain('bg-danger')
    expect(screen.getByRole('button', { name: 'Delete' }).className).toContain('bg-danger')
  })
})

describe('Button classes', () => {
  const colors = (name: string) =>
    name.split(' ').filter((entry) => /^text-(ink|danger|muted|on-accent|raised)$/.test(entry))
  const weights = (name: string) => name.split(' ').filter((entry) => /^font-(normal|semibold)$/.test(entry))

  it('gives every variant one text color and one weight so the later stylesheet rule cannot win', () => {
    const expected = {
      primary: ['text-on-accent', 'font-semibold'],
      secondary: ['text-ink', 'font-semibold'],
      danger: ['text-danger', 'font-semibold'],
      ghost: ['text-muted', 'font-normal'],
    } as const
    for (const variant of ['primary', 'secondary', 'danger', 'ghost'] as const) {
      const className = buttonClasses(variant)
      expect([colors(className), weights(className)]).toEqual([
        [expected[variant][0]],
        [expected[variant][1]],
      ])
    }
    const solid = buttonClasses('danger', 'md', true)
    expect([colors(solid), weights(solid)]).toEqual([['text-raised'], ['font-semibold']])
  })
})

describe('Menu', () => {
  function renderMenu(onArchive = vi.fn(), onRename = vi.fn()) {
    const view = renderWithApp(
      <Menu
        label="Row actions"
        items={[
          { id: 'archive', label: 'Archive', onSelect: onArchive, danger: true },
          { id: 'rename', label: 'Rename', onSelect: onRename },
          { id: 'copy', label: 'Copy', onSelect: vi.fn() },
        ]}
      />,
    )
    return { ...view, onArchive, onRename }
  }

  it('opens from the keyboard, moves with arrows and puts danger last', async () => {
    const { user } = renderMenu()
    const trigger = screen.getByRole('button', { name: 'Row actions' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: 'Row actions' })
    const items = within(menu).getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual(['Rename', 'Copy', 'Archive'])
    expect(items[0]).toHaveFocus()
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(items[2]).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(items[0]).toHaveFocus()
    await user.keyboard('{End}')
    expect(items[2]).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(items[1]).toHaveFocus()
  })

  it('opens in the top layer next to its button, so that no scrolling box around it cuts it off', async () => {
    const shown: Element[] = []
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover')
    Object.defineProperty(HTMLElement.prototype, 'showPopover', {
      configurable: true,
      value: function showPopover(this: HTMLElement) {
        shown.push(this)
      },
    })
    vi.stubGlobal('CSS', { supports: (condition: string) => condition === 'position-area: bottom' })
    try {
      const { user } = renderMenu()
      const trigger = screen.getByRole('button', { name: 'Row actions' })
      expect(trigger.className).not.toMatch(/anchor-name/)
      await user.click(trigger)
      const menu = screen.getByRole('menu', { name: 'Row actions' })
      expect(menu).toHaveAttribute('popover', 'manual')
      expect(shown).toEqual([menu])
      expect(trigger.className).toMatch(/\[anchor-name:--ay-menu\]/)
      expect(menu.className).toMatch(/\[position-anchor:--ay-menu\]/)
      expect(menu.className).toMatch(/\[position-try-fallbacks:flip-block\]/)
      expect(within(menu).getAllByRole('menuitem')[0]).toHaveFocus()
    } finally {
      vi.unstubAllGlobals()
      if (original) Object.defineProperty(HTMLElement.prototype, 'showPopover', original)
      else Reflect.deleteProperty(HTMLElement.prototype, 'showPopover')
    }
  })

  describe('where the browser cannot anchor it', () => {
    const VIEWPORT_HEIGHT = 800
    const shown: Element[] = []
    const showPopover = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover')

    beforeEach(() => {
      shown.length = 0
      Object.defineProperty(HTMLElement.prototype, 'showPopover', {
        configurable: true,
        value: function record(this: HTMLElement) {
          shown.push(this)
        },
      })
      Object.defineProperty(document.documentElement, 'clientHeight', {
        configurable: true,
        get: () => VIEWPORT_HEIGHT,
      })
      vi.stubGlobal('CSS', { supports: () => false })
    })

    afterEach(() => {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      Reflect.deleteProperty(document.documentElement, 'clientHeight')
      if (showPopover) Object.defineProperty(HTMLElement.prototype, 'showPopover', showPopover)
      else Reflect.deleteProperty(HTMLElement.prototype, 'showPopover')
    })

    function openAt(top: number, menuHeight = 120) {
      const view = renderMenu()
      const trigger = screen.getByRole('button', { name: 'Row actions' })
      vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(900, top, 32, 32))
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(menuHeight)
      return { ...view, trigger }
    }

    it('places itself next to its button in the top layer', async () => {
      const { user, trigger } = openAt(300)
      await user.click(trigger)
      const menu = screen.getByRole('menu', { name: 'Row actions' })
      expect(menu).toHaveAttribute('popover', 'manual')
      expect(shown).toEqual([menu])
      expect(trigger.className).not.toMatch(/anchor-name/)
      expect(menu.className).not.toMatch(/position-anchor|position-area/)
      expect(menu.style.top).toBe('336px')
      expect(menu.style.right).toBe(`${document.documentElement.clientWidth - 932}px`)
      expect(within(menu).getAllByRole('menuitem')[0]).toHaveFocus()
      fireEvent.scroll(document)
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    })

    it('opens above its button where the space below is too short', async () => {
      const { user, trigger } = openAt(VIEWPORT_HEIGHT - 40)
      await user.click(trigger)
      const menu = screen.getByRole('menu', { name: 'Row actions' })
      expect(menu.style.top).toBe(`${VIEWPORT_HEIGHT - 40 - 4 - 120}px`)
    })

    it('fits into the taller side and scrolls inside where neither side holds every item', async () => {
      const { user, trigger } = openAt(500, 900)
      await user.click(trigger)
      const menu = screen.getByRole('menu', { name: 'Row actions' })
      const room = 500 - 2 * 4
      expect(menu.style.maxHeight).toBe(`${room}px`)
      expect(menu.style.top).toBe(`${500 - 4 - room}px`)
      expect(menu).toHaveClass('overflow-y-auto')
      fireEvent.scroll(menu)
      expect(screen.getByRole('menu')).toBeInTheDocument()
      expect(within(menu).getAllByRole('menuitem')[0]).toHaveFocus()
    })

    it('moves with arrows and returns focus to the button on Escape', async () => {
      const { user, trigger } = openAt(300)
      trigger.focus()
      await user.keyboard('{ArrowDown}')
      const items = within(screen.getByRole('menu')).getAllByRole('menuitem')
      expect(items[0]).toHaveFocus()
      await user.keyboard('{ArrowDown}')
      expect(items[1]).toHaveFocus()
      await user.keyboard('{ArrowUp}{ArrowUp}')
      expect(items[2]).toHaveFocus()
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      expect(trigger).toHaveFocus()
    })

    it('closes on an outside press', async () => {
      const { user, trigger } = openAt(300)
      await user.click(trigger)
      await user.click(document.body)
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    })

    it('closes when the window is resized and gives focus back to the button', async () => {
      const { user, trigger } = openAt(300)
      await user.click(trigger)
      expect(within(screen.getByRole('menu')).getAllByRole('menuitem')[0]).toHaveFocus()
      fireEvent(window, new Event('resize'))
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      expect(trigger).toHaveFocus()
    })

    it('gives focus back to the button when the page scrolls away under it', async () => {
      const { user, trigger } = openAt(300)
      await user.click(trigger)
      fireEvent.scroll(document)
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      expect(trigger).toHaveFocus()
    })

    it('leaves focus where it is when it closes while focus is elsewhere', async () => {
      const { user, trigger } = openAt(300)
      await user.click(trigger)
      const outside = document.createElement('input')
      document.body.append(outside)
      try {
        outside.focus()
        fireEvent.scroll(document)
        expect(screen.queryByRole('menu')).not.toBeInTheDocument()
        expect(outside).toHaveFocus()
      } finally {
        outside.remove()
      }
    })
  })

  it('limits its height to the taller side where the browser anchors it', async () => {
    vi.stubGlobal('CSS', { supports: (condition: string) => condition === 'position-area: bottom' })
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, get: () => 300 })
    try {
      const { user } = renderMenu()
      const trigger = screen.getByRole('button', { name: 'Row actions' })
      vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(900, 100, 32, 32))
      await user.click(trigger)
      expect(screen.getByRole('menu').style.maxHeight).toBe(`${300 - 132 - 8}px`)
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      Reflect.deleteProperty(document.documentElement, 'clientHeight')
    }
  })

  it('closes with Escape and returns focus to the button', async () => {
    const { user } = renderMenu()
    const trigger = screen.getByRole('button', { name: 'Row actions' })
    await user.click(trigger)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('closes on an outside press and runs the chosen item once', async () => {
    const { user, onRename } = renderMenu()
    await user.click(screen.getByRole('button', { name: 'Row actions' }))
    await user.click(document.body)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Row actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
    expect(onRename).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
})

describe('Tooltip', () => {
  it('shows on focus, describes the control and hides on Escape', async () => {
    const { user } = renderWithApp(
      <Tooltip text="Opens the panel">
        <button type="button">Open</button>
      </Tooltip>,
    )
    await user.tab()
    const tip = screen.getByRole('tooltip')
    expect(tip).toHaveTextContent('Opens the panel')
    expect(screen.getByRole('button', { name: 'Open' })).toHaveAccessibleDescription('Opens the panel')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('lines up with the start of its control when asked, and is centred otherwise', () => {
    renderWithApp(
      <>
        <Tooltip text="Centred">
          <button type="button">One</button>
        </Tooltip>
        <Tooltip text="At the start" align="start">
          <button type="button">Two</button>
        </Tooltip>
      </>,
    )
    const [centred, start] = screen.getAllByRole('tooltip', { hidden: true })
    expect(centred).toHaveClass('left-1/2', '-translate-x-1/2')
    expect(start).toHaveClass('left-0')
    expect(start).not.toHaveClass('left-1/2')
  })

  it('keeps the Escape that hides it from what is behind, and lets the next one through', async () => {
    const seen: boolean[] = []
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') seen.push(event.defaultPrevented)
    }
    document.addEventListener('keydown', onKey)
    const { user } = renderWithApp(
      <Tooltip text="Opens the panel">
        <button type="button">Open</button>
      </Tooltip>,
    )
    await user.tab()
    await user.keyboard('{Escape}')
    await user.keyboard('{Escape}')
    document.removeEventListener('keydown', onKey)
    expect(seen).toEqual([true, false])
  })
})

describe('Tooltip description', () => {
  it('keeps the description of the child and refers to the tooltip even while it is hidden', () => {
    renderWithApp(
      <>
        <p id="reason">Save first.</p>
        <Tooltip text="Opens the panel">
          <button type="button" aria-describedby="reason">
            Open
          </button>
        </Tooltip>
      </>,
    )
    const button = screen.getByRole('button', { name: 'Open' })
    expect(button).toHaveAccessibleDescription('Save first. Opens the panel')
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})

describe('Steps art timing', () => {
  it('finishes drawing within one second', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8')
    const delay = Number(/\.ay-steps-dot-3\s*\{\s*animation-delay:\s*(\d+)ms/.exec(css)?.[1])
    const dot = Number(/\.ay-steps-dot\s*\{\s*animation:\s*ay-appear\s+(\d+)ms/.exec(css)?.[1])
    const draw = Number(/\.ay-steps-draw\s*\{[^}]*animation:\s*ay-draw\s+(\d+)ms/.exec(css)?.[1])
    expect(delay + dot).toBeLessThanOrEqual(1000)
    expect(draw).toBeLessThanOrEqual(1000)
  })
})

describe('Steps', () => {
  const steps = [
    { id: 'draft', label: 'Draft' },
    { id: 'review', label: 'In review' },
    { id: 'live', label: 'Live' },
  ]

  it('reads the small line as one sentence', () => {
    renderWithApp(<Steps steps={steps} current={1} title="Publishing" />)
    expect(screen.getByRole('img', { name: 'Publishing: now In review. Next: Live.' })).toBeInTheDocument()
  })

  it('says when every step is done', () => {
    renderWithApp(<Steps steps={steps} current={3} />)
    expect(screen.getByRole('img', { name: 'Progress: all steps are done.' })).toBeInTheDocument()
  })

  it('marks the current stage in the medium list', () => {
    renderWithApp(<Steps steps={steps} current={1} size="md" />)
    const items = within(screen.getByRole('list')).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[1]).toHaveAttribute('aria-current', 'step')
    expect(items[0]).not.toHaveAttribute('aria-current')
    expect(items[0]).toHaveTextContent('Draft (done)')
  })

  it('names the art only when asked and otherwise hides it', () => {
    const { container, rerender } = renderWithApp(<StepsArt reached={0} />)
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    rerender(<StepsArt reached={3} label="Published" />)
    expect(screen.getByRole('img', { name: 'Published' })).toBeInTheDocument()
  })
})
