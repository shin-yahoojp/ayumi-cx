import {
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import { Button, IconButton } from './button.js'
import { cx } from './cx.js'
import { Icon, type IconName } from './icon.js'

export interface MenuItem {
  id: string
  label: string
  onSelect: () => void
  icon?: IconName
  danger?: boolean
  disabled?: boolean
}

export interface MenuProps {
  label: string
  items: readonly MenuItem[]
  children?: ReactNode
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
}

const AREA_CLASSES = {
  top: { start: '[position-area:top_span-right]', end: '[position-area:top_span-left]' },
  bottom: { start: '[position-area:bottom_span-right]', end: '[position-area:bottom_span-left]' },
} as const

const MENU_GAP_PX = 4

function supportsAnchorPositioning(): boolean {
  return (
    typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('position-area: bottom')
  )
}

function showInTopLayer(node: HTMLDivElement | null) {
  if (node && typeof node.showPopover === 'function' && !node.matches(':popover-open')) node.showPopover()
}

function viewportHeight(): number {
  return document.documentElement.clientHeight
}

// Where neither side holds every item, the taller side holds the menu and its items scroll inside it.
function roomBeside(box: DOMRect): number {
  return Math.max(viewportHeight() - box.bottom, box.top) - 2 * MENU_GAP_PX
}

// Sizes and coordinates go through the CSS object model, which the Content-Security-Policy allows, never a style attribute.
function limitHeight(menu: HTMLElement, trigger: HTMLElement): number {
  const room = roomBeside(trigger.getBoundingClientRect())
  menu.style.setProperty('max-height', `${room}px`)
  return room
}

function placeNextTo(
  menu: HTMLElement,
  trigger: HTMLElement,
  side: 'top' | 'bottom',
  align: 'start' | 'end',
  room: number,
) {
  const box = trigger.getBoundingClientRect()
  const height = Math.min(menu.offsetHeight, room)
  const fitsBelow = box.bottom + MENU_GAP_PX + height <= viewportHeight()
  const fitsAbove = box.top - MENU_GAP_PX - height >= 0
  const below = side === 'bottom' ? fitsBelow || !fitsAbove : fitsBelow && !fitsAbove
  menu.style.setProperty('top', `${below ? box.bottom + MENU_GAP_PX : box.top - MENU_GAP_PX - height}px`)
  if (align === 'end') {
    menu.style.setProperty('right', `${document.documentElement.clientWidth - box.right}px`)
  } else {
    menu.style.setProperty('left', `${box.left}px`)
  }
}

function orderedItems(items: readonly MenuItem[]): readonly MenuItem[] {
  return [...items.filter((item) => item.danger !== true), ...items.filter((item) => item.danger === true)]
}

export function Menu({ label, items, children, side = 'bottom', align = 'end' }: MenuProps) {
  const menuId = useId()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement | null>(null)
  const entries = useRef(new Map<string, HTMLButtonElement>())
  const sorted = orderedItems(items)
  const enabled = sorted.filter((item) => item.disabled !== true)
  const firstDanger = sorted.findIndex((item) => item.danger === true)
  const anchored = open && supportsAnchorPositioning()
  const placed = open && !anchored

  function close(returnFocus: boolean) {
    setOpen(false)
    if (returnFocus) trigger.current?.focus()
  }

  function focusItem(index: number) {
    const target = enabled[(index + enabled.length) % enabled.length]
    if (target) entries.current.get(target.id)?.focus()
  }

  useEffect(() => {
    if (!open) return
    focusItem(0)
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && root.current?.contains(event.target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
    }
    // Focus moves to the first item only when the menu opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!placed) return
    function closeWhenMoved(event: Event) {
      if (event.target instanceof Node && list.current?.contains(event.target)) return
      const focusWasInside = list.current?.contains(document.activeElement) === true
      setOpen(false)
      if (focusWasInside) trigger.current?.focus()
    }
    window.addEventListener('resize', closeWhenMoved)
    document.addEventListener('scroll', closeWhenMoved, true)
    return () => {
      window.removeEventListener('resize', closeWhenMoved)
      document.removeEventListener('scroll', closeWhenMoved, true)
    }
  }, [placed])

  function openInTopLayer(node: HTMLDivElement | null) {
    list.current = node
    showInTopLayer(node)
    if (!node || !trigger.current) return
    const room = limitHeight(node, trigger.current)
    if (placed) placeNextTo(node, trigger.current, side, align, room)
  }

  function onTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    setOpen(true)
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = enabled.findIndex((item) => entries.current.get(item.id) === document.activeElement)
    const moves: Record<string, () => void> = {
      ArrowDown: () => focusItem(current + 1),
      ArrowUp: () => focusItem(current - 1),
      Home: () => focusItem(0),
      End: () => focusItem(enabled.length - 1),
      Escape: () => close(true),
      Tab: () => close(false),
    }
    const move = Object.hasOwn(moves, event.key) ? moves[event.key] : undefined
    if (!move) return
    if (event.key !== 'Tab') event.preventDefault()
    move()
  }

  const triggerProps = {
    ref: trigger,
    'aria-haspopup': 'menu' as const,
    'aria-expanded': open,
    'aria-controls': open ? menuId : undefined,
    onClick: () => {
      setOpen((value) => !value)
    },
    onKeyDown: onTriggerKeyDown,
    className: anchored ? '[anchor-name:--ay-menu]' : undefined,
  }

  return (
    <div ref={root} className="relative inline-block">
      {children ? (
        <Button {...triggerProps} variant="ghost">
          {children}
          <Icon name="chevDown" size={14} />
        </Button>
      ) : (
        <IconButton {...triggerProps} icon="more" label={label} />
      )}
      {open ? (
        <div
          ref={openInTopLayer}
          id={menuId}
          role="menu"
          aria-label={label}
          popover="manual"
          onKeyDown={onMenuKeyDown}
          className={cx(
            'ay-pop fixed inset-auto z-40 min-w-44 overflow-y-auto overscroll-contain rounded-lg border-0 bg-raised p-1 text-ink [box-shadow:var(--ay-shadow-pop)]',
            anchored
              ? cx(
                  'mx-0 my-1 [position-anchor:--ay-menu] [position-try-fallbacks:flip-block]',
                  AREA_CLASSES[side][align],
                )
              : 'm-0',
          )}
        >
          {sorted.map((item, index) => (
            <div key={item.id}>
              {index === firstDanger && index > 0 ? (
                <div role="separator" className="my-1 h-px bg-line" />
              ) : null}
              <button
                ref={(node) => {
                  if (node) entries.current.set(item.id, node)
                  else entries.current.delete(item.id)
                }}
                type="button"
                role="menuitem"
                tabIndex={-1}
                disabled={item.disabled}
                onClick={() => {
                  close(true)
                  item.onSelect()
                }}
                className={cx(
                  'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm whitespace-nowrap max-md:h-11',
                  'enabled:hover:bg-subtle focus-visible:bg-subtle disabled:text-faint',
                  item.danger === true ? 'text-danger' : 'text-ink',
                )}
              >
                {item.icon ? <Icon name={item.icon} /> : null}
                {item.label}
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export interface TooltipProps {
  text: string
  children: ReactElement<{ 'aria-describedby'?: string }>
  side?: 'top' | 'bottom'
  align?: 'center' | 'start'
  className?: string
}

export function Tooltip({ text, children, side = 'top', align = 'center', className }: TooltipProps) {
  const id = useId()
  const [visible, setVisible] = useState(false)
  const show = () => {
    setVisible(true)
  }
  const hide = () => {
    setVisible(false)
  }
  return (
    <span
      className={cx('relative inline-flex', className)}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !visible) return
        event.preventDefault()
        hide()
      }}
    >
      {cloneElement(children, {
        'aria-describedby': [children.props['aria-describedby'], id].filter(Boolean).join(' '),
      })}
      <span
        id={id}
        role="tooltip"
        hidden={!visible}
        className={cx(
          'pointer-events-none absolute z-50 w-max max-w-64 rounded-md bg-ink px-2 py-1 text-xs text-canvas',
          align === 'start' ? 'left-0' : 'left-1/2 -translate-x-1/2',
          side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
        )}
      >
        {text}
      </span>
    </span>
  )
}
