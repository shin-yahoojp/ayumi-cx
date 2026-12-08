import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from './cx.js'

export interface TabItem {
  id: string
  label: ReactNode
  content: ReactNode
  disabled?: boolean
  count?: number
}

export interface TabsProps {
  label: string
  tabs: readonly TabItem[]
  selected?: string
  onSelect?: (id: string) => void
  variant?: 'underline' | 'segmented'
  trailing?: ReactNode
}

function nextEnabledIndex(tabs: readonly TabItem[], from: number, step: number): number {
  for (let offset = 1; offset <= tabs.length; offset += 1) {
    const index = (from + step * offset + tabs.length * offset) % tabs.length
    if (!tabs[index]?.disabled) return index
  }
  return from
}

export function Tabs({ label, tabs, selected, onSelect, variant = 'underline', trailing }: TabsProps) {
  const baseId = useId()
  const [internal, setInternal] = useState(() => tabs.find((tab) => !tab.disabled)?.id ?? '')
  const current = selected ?? internal
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const currentIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === current),
  )

  function select(id: string, focus: boolean) {
    setInternal(id)
    onSelect?.(id)
    if (focus) buttons.current.get(id)?.focus()
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, () => number> = {
      ArrowRight: () => nextEnabledIndex(tabs, currentIndex, 1),
      ArrowLeft: () => nextEnabledIndex(tabs, currentIndex, -1),
      Home: () => nextEnabledIndex(tabs, -1, 1),
      End: () => nextEnabledIndex(tabs, tabs.length, -1),
    }
    const move = Object.hasOwn(moves, event.key) ? moves[event.key] : undefined
    if (!move) return
    event.preventDefault()
    const target = tabs[move()]
    if (target) select(target.id, true)
  }

  const active = tabs[currentIndex]
  const segmented = variant === 'segmented'
  return (
    <div>
      <div className={cx('flex items-end gap-2', segmented ? '' : 'border-b border-line')}>
        <div
          role="tablist"
          aria-label={label}
          onKeyDown={onKeyDown}
          className={cx(
            'flex gap-1 overflow-x-auto',
            segmented && 'w-fit max-w-full gap-0.5 rounded-[7px] bg-subtle p-0.5',
          )}
        >
          {tabs.map((tab) => {
            const isActive = tab.id === active?.id
            return (
              <button
                key={tab.id}
                ref={(element) => {
                  if (element) buttons.current.set(tab.id, element)
                  else buttons.current.delete(tab.id)
                }}
                id={`${baseId}-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-controls={tab.content === null ? undefined : `${baseId}-panel-${tab.id}`}
                tabIndex={isActive ? 0 : -1}
                disabled={tab.disabled}
                onClick={() => {
                  select(tab.id, false)
                }}
                className={cx(
                  'inline-flex shrink-0 items-center gap-1.5 text-sm whitespace-nowrap max-md:min-h-11',
                  'disabled:cursor-not-allowed disabled:text-faint',
                  segmented
                    ? cx(
                        'h-[26px] rounded-[5px] px-3 text-[13px] max-md:h-11',
                        isActive
                          ? 'bg-raised font-semibold text-ink [box-shadow:0_0_0_1px_var(--ay-line),0_1px_2px_rgb(28_27_24/0.1)]'
                          : 'text-muted hover:text-ink',
                      )
                    : cx(
                        '-mb-px border-b-2 px-3 py-2',
                        isActive
                          ? 'border-accent font-semibold text-ink'
                          : 'border-transparent text-muted hover:text-ink',
                      ),
                )}
              >
                {tab.label}
                {tab.count === undefined ? null : (
                  <span className={cx('text-xs font-normal', tab.count === 0 ? 'text-faint' : 'text-muted')}>
                    {tab.count}
                  </span>
                )}
              </button>
            )
          })}
        </div>
        {trailing}
      </div>
      {active && active.content !== null ? (
        <div
          id={`${baseId}-panel-${active.id}`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-${active.id}`}
          tabIndex={0}
          className="pt-4"
        >
          {active.content}
        </div>
      ) : null}
    </div>
  )
}
