import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { LANGUAGES, interpolate, useLanguage, useMessages } from '../i18n/index.js'
import { Button, Icon, IconButton, Select, cx, focusableElements, type IconName } from '../ui/index.js'
import { EnvironmentBadge } from './environment-badge.js'
import { shellMessages } from './messages.js'
import { NoticeBarChip, NoticeCard, type StandingNotice } from './notices.js'
import { useSession } from './session-provider.js'
import { THEME_CHOICES, useTheme } from './theme.js'
import type { NavigationGroup, NavigationItem } from './types.js'

export type Viewport = 'wide' | 'medium' | 'narrow'

const WIDE_QUERY = '(min-width: 1280px)'
const MEDIUM_QUERY = '(min-width: 768px)'

function subscribeViewport(onChange: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => undefined
  const lists = [window.matchMedia(WIDE_QUERY), window.matchMedia(MEDIUM_QUERY)]
  for (const list of lists) list.addEventListener('change', onChange)
  return () => {
    for (const list of lists) list.removeEventListener('change', onChange)
  }
}

function viewportSnapshot(): Viewport {
  if (typeof window.matchMedia !== 'function') return 'wide'
  if (window.matchMedia(WIDE_QUERY).matches) return 'wide'
  return window.matchMedia(MEDIUM_QUERY).matches ? 'medium' : 'narrow'
}

export function useViewport(): Viewport {
  return useSyncExternalStore(subscribeViewport, viewportSnapshot, () => 'wide')
}

interface BreadcrumbContextValue {
  title: string | null
  setTitle: (title: string | null) => void
}

const BreadcrumbContext = createContext<BreadcrumbContextValue>({ title: null, setTitle: () => undefined })

export function BreadcrumbProvider({ children }: { children: ReactNode }) {
  const [title, setTitle] = useState<string | null>(null)
  const value = useMemo(() => ({ title, setTitle }), [title])
  return <BreadcrumbContext value={value}>{children}</BreadcrumbContext>
}

export function useBreadcrumbTitle(title: string | null | undefined): void {
  const { setTitle } = useContext(BreadcrumbContext)
  const value = title ?? null
  useEffect(() => {
    setTitle(value)
    return () => {
      setTitle(null)
    }
  }, [setTitle, value])
}

export function LanguageSwitch({ compact = false }: { compact?: boolean }) {
  const messages = useMessages(shellMessages)
  const { language, setLanguage } = useLanguage()
  const id = useId()
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className={cx('text-xs text-muted', compact && 'max-sm:sr-only')}>
        {messages.language}
      </label>
      <Select
        id={id}
        value={language}
        onValueChange={setLanguage}
        className="h-8 w-auto py-0"
        options={LANGUAGES.map((entry) => ({
          value: entry,
          label: entry === 'ja' ? messages.languageJapanese : messages.languageEnglish,
        }))}
      />
    </div>
  )
}

function ThemeSwitch() {
  const messages = useMessages(shellMessages)
  const { theme, setTheme } = useTheme()
  const id = useId()
  const labels = { system: messages.themeSystem, light: messages.themeLight, dark: messages.themeDark }
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-xs text-muted">
        {messages.theme}
      </label>
      <Select
        id={id}
        value={theme}
        onValueChange={setTheme}
        className="h-8 w-auto py-0"
        options={THEME_CHOICES.map((choice) => ({ value: choice, label: labels[choice] }))}
      />
    </div>
  )
}

export function Logo({ className, large = false }: { className?: string; large?: boolean }) {
  return (
    <svg
      viewBox="0 0 26 26"
      aria-hidden="true"
      className={cx(large ? 'size-10' : 'size-[26px]', 'shrink-0', className)}
    >
      <rect width="26" height="26" rx="7" className="fill-accent" />
      <path
        d="M6 19h4.6v-4.6h4.6V9.8"
        fill="none"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="stroke-on-accent"
      />
      <circle cx="19.3" cy="7.3" r="2.3" className="fill-on-accent" />
    </svg>
  )
}

function initialOf(name: string): string {
  return (Array.from(name.trim())[0] ?? '?').toUpperCase()
}

export interface NavigationFold {
  folded: boolean
  forced: boolean
  onToggle: () => void
}

function AccountMenu({
  placement,
  rail,
  fold,
}: {
  placement: 'navigation' | 'bar'
  rail: boolean
  fold?: NavigationFold
}) {
  const messages = useMessages(shellMessages)
  const { session, meta, signOut } = useSession()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const menuId = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (
        target instanceof Node &&
        !panelRef.current?.contains(target) &&
        !buttonRef.current?.contains(target)
      ) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  if (!session) return null
  const name = session.operator.displayName
  const inNavigation = placement === 'navigation'

  function moveWithin(direction: 1 | -1) {
    const panel = panelRef.current
    if (!panel) return
    const entries = focusableElements(panel)
    const current = entries.findIndex((entry) => entry === document.activeElement)
    const next = direction === 1 ? current + 1 : current < 0 ? entries.length - 1 : current - 1
    entries[(next + entries.length) % entries.length]?.focus()
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      if (!open) return
      event.stopPropagation()
      setOpen(false)
      buttonRef.current?.focus()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    if (event.target instanceof HTMLSelectElement) return
    event.preventDefault()
    if (!open) {
      setOpen(true)
      return
    }
    moveWithin(event.key === 'ArrowDown' ? 1 : -1)
  }

  return (
    <div className="relative" onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={interpolate(messages.accountMenu, { name })}
        onClick={() => {
          setOpen((current) => !current)
        }}
        className={cx(
          'flex items-center gap-2 rounded-md text-left hover:bg-subtle max-md:min-h-11',
          inNavigation ? 'h-10 w-full px-1.5' : 'border border-line px-2 py-1 text-sm text-ink',
          inNavigation && rail && 'justify-center px-0',
        )}
      >
        {inNavigation ? (
          <span
            aria-hidden="true"
            className="grid size-[26px] shrink-0 place-items-center rounded-full bg-ink text-xs font-semibold text-canvas"
          >
            {initialOf(name)}
          </span>
        ) : null}
        {inNavigation && rail ? null : (
          <span className="flex min-w-0 flex-col">
            <span className="max-w-40 truncate text-[13px] leading-4 font-semibold text-ink">{name}</span>
            <span className="text-xs leading-4 text-muted">{messages[`role_${session.operator.role}`]}</span>
          </span>
        )}
        {inNavigation && !rail ? <Icon name="chevUpDown" className="ml-auto text-faint" /> : null}
      </button>
      {open ? (
        <div
          ref={panelRef}
          id={menuId}
          className={cx(
            'ay-pop absolute z-40 w-60 rounded-lg bg-raised p-2 [box-shadow:var(--ay-shadow-pop)]',
            inNavigation ? 'bottom-full left-0 mb-2' : 'top-full right-0 mt-2',
          )}
        >
          <div className="px-2 py-1">
            <p className="truncate text-[13px] leading-4 font-semibold text-ink">{name}</p>
            <p className="truncate text-xs leading-4 text-muted">{session.operator.email}</p>
            {meta ? (
              <p className="mt-1 text-xs leading-4 break-all text-muted">
                {interpolate(messages.environmentFull, { name: meta.environment })}
              </p>
            ) : null}
          </div>
          <div className="grid gap-2 border-t border-line px-2 py-2">
            {inNavigation ? <LanguageSwitch /> : null}
            <ThemeSwitch />
          </div>
          {fold && !fold.forced ? (
            <Button
              variant="ghost"
              className="w-full justify-start"
              onClick={() => {
                setOpen(false)
                fold.onToggle()
              }}
            >
              {fold.folded ? messages.expandNavigation : messages.collapseNavigation}
            </Button>
          ) : null}
          {session.state === 'full' ? (
            <Link
              to="/account"
              onClick={() => {
                setOpen(false)
              }}
              className="block rounded px-2 py-1.5 text-sm text-ink hover:bg-subtle max-md:py-3"
            >
              {messages.account}
            </Link>
          ) : null}
          <Button
            variant="ghost"
            className="w-full justify-start"
            loading={busy}
            onClick={() => {
              setBusy(true)
              void signOut().then((signedOut) => {
                if (!signedOut) setBusy(false)
              })
            }}
          >
            {busy ? messages.signingOut : messages.signOut}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

const ICONS: Readonly<Record<string, IconName>> = {
  dashboard: 'dashboard',
  campaigns: 'campaign',
  images: 'image',
  segments: 'segment',
  events: 'event',
  profiles: 'profile',
  team: 'team',
  'api-keys': 'key',
  'audit-log': 'audit',
  settings: 'settings',
}

const GROUP_ORDER: readonly NavigationGroup[] = ['main', 'visitors', 'manage']

export function iconFor(id: string): IconName {
  return Object.hasOwn(ICONS, id) ? (ICONS[id] ?? 'grid') : 'grid'
}

function groupedItems(
  items: readonly NavigationItem[],
): { group: NavigationGroup; items: NavigationItem[] }[] {
  return GROUP_ORDER.map((group) => ({
    group,
    items: items.filter((item) => (item.group ?? 'main') === group),
  })).filter((entry) => entry.items.length > 0)
}

function NavigationLinks({
  items,
  rail,
  onNavigate,
}: {
  items: readonly NavigationItem[]
  rail: boolean
  onNavigate?: () => void
}) {
  const messages = useMessages(shellMessages)
  const { language } = useLanguage()
  const badgeBase = useId()
  const groupLabels: Record<NavigationGroup, string | null> = {
    main: null,
    visitors: messages.navGroupVisitors,
    manage: messages.navGroupManage,
  }
  return (
    <nav
      aria-label={messages.mainNavigation}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest('a')) onNavigate?.()
      }}
      className="mt-4 min-h-0 flex-1 overflow-y-auto"
    >
      {groupedItems(items).map(({ group, items: groupItems }, index) => {
        const label = groupLabels[group]
        return (
          <div
            key={group}
            className={cx(
              index > 0 && !rail && 'mt-4',
              index > 0 && rail && 'mt-2.5 border-t border-line pt-2.5',
              rail && 'flex flex-col items-center',
            )}
          >
            {label && !rail ? (
              <span className="mb-0.5 block px-2 text-xs leading-5 text-muted">{label}</span>
            ) : null}
            <ul className="grid gap-px">
              {groupItems.map((item) => (
                <li key={item.id}>
                  <NavLink
                    to={item.to}
                    aria-label={item.label[language]}
                    aria-describedby={item.badge ? `${badgeBase}-${item.id}` : undefined}
                    className={({ isActive }) =>
                      cx(
                        'group/link relative flex h-8 items-center gap-2.5 rounded-md px-2 text-sm leading-5 max-md:h-11',
                        rail && 'w-10 justify-center px-0',
                        isActive
                          ? 'bg-raised font-semibold text-ink ring-1 ring-line'
                          : 'text-muted hover:bg-subtle hover:text-ink',
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <Icon name={iconFor(item.id)} className={isActive ? 'text-accent' : 'text-faint'} />
                        {rail ? (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute top-1/2 left-full z-50 ml-2 hidden -translate-y-1/2 rounded-md bg-ink px-2 py-1 text-xs whitespace-nowrap text-canvas group-hover/link:block group-focus-visible/link:block"
                          >
                            {item.label[language]}
                          </span>
                        ) : (
                          <span className="truncate">{item.label[language]}</span>
                        )}
                        {item.badge ? <item.badge id={`${badgeBase}-${item.id}`} rail={rail} /> : null}
                      </>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </nav>
  )
}

export interface SidebarProps {
  items: readonly NavigationItem[]
  notices: readonly StandingNotice[]
  rail: boolean
  drawer: boolean
  drawerOpen: boolean
  onCloseDrawer: () => void
  fold: NavigationFold
  id: string
  ref?: Ref<HTMLElement>
}

export function Sidebar({
  items,
  notices,
  rail,
  drawer,
  drawerOpen,
  onCloseDrawer,
  fold,
  id,
  ref,
}: SidebarProps) {
  const messages = useMessages(shellMessages)
  if (drawer && !drawerOpen) return null
  const compact = rail && !drawer

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!drawer) return
    if (event.key === 'Escape') {
      event.preventDefault()
      onCloseDrawer()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = focusableElements(event.currentTarget)
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!first || !last) return
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <>
      {drawer ? (
        <div aria-hidden="true" onClick={onCloseDrawer} className="fixed inset-0 z-30 bg-[var(--ay-scrim)]" />
      ) : null}
      <aside
        ref={ref}
        id={id}
        role={drawer ? 'dialog' : undefined}
        aria-modal={drawer ? true : undefined}
        aria-label={drawer ? messages.mainNavigation : undefined}
        data-navigation={compact ? 'rail' : 'full'}
        onKeyDown={onKeyDown}
        className={cx(
          'flex min-h-0 flex-col border-r border-line bg-canvas pt-3 pb-2.5',
          compact ? 'items-center px-2' : 'px-2.5',
          drawer && 'fixed inset-y-0 left-0 z-40 w-72 max-w-[85vw] [box-shadow:var(--ay-shadow-modal)]',
        )}
      >
        <div className={cx('flex h-[30px] items-center gap-2.5', compact ? 'w-10 justify-center' : 'px-1.5')}>
          <Link
            to="/"
            aria-label={messages.brandLink}
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded max-md:min-h-11"
          >
            <Logo className={compact ? 'mx-auto' : undefined} />
            {compact ? null : (
              <>
                <span className="text-[17px] leading-6 font-semibold text-ink">{messages.productName}</span>
                <span className="ml-auto truncate text-xs leading-4 text-muted">{messages.consoleName}</span>
              </>
            )}
          </Link>
          {drawer ? (
            <IconButton icon="x" label={messages.closeMenu} data-initial-focus="" onClick={onCloseDrawer} />
          ) : null}
        </div>
        {items.length > 0 ? (
          <NavigationLinks items={items} rail={compact} onNavigate={drawer ? onCloseDrawer : undefined} />
        ) : (
          <div className="flex-1" />
        )}
        <div className="mt-2 flex w-full flex-col gap-2">
          {compact ? null : <NoticeCard notices={notices} />}
          <AccountMenu placement="navigation" rail={compact} fold={fold} />
        </div>
      </aside>
    </>
  )
}

function Breadcrumb({ items }: { items: readonly NavigationItem[] }) {
  const messages = useMessages(shellMessages)
  const { language } = useLanguage()
  const { pathname } = useLocation()
  const { title } = useContext(BreadcrumbContext)
  const segments = pathname.split('/').filter((part) => part !== '')
  const parent = items.find((item) => item.to === `/${segments[0] ?? ''}`)
  if (segments.length < 2 || !parent || !title) return null
  return (
    <nav aria-label={messages.breadcrumb} className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted">
        <li className="shrink-0">
          <Link to={parent.to} className="inline-flex min-h-6 items-center rounded">
            {parent.label[language]}
          </Link>
        </li>
        <li aria-hidden="true">
          <Icon name="chevRight" size={12} className="text-faint" />
        </li>
        <li aria-current="page" className="min-w-0 truncate font-semibold text-ink">
          {title}
        </li>
      </ol>
    </nav>
  )
}

export interface ShellHeaderProps {
  full: boolean
  items: readonly NavigationItem[]
  notices: readonly StandingNotice[]
  viewport: Viewport
  rail: boolean
  drawerOpen: boolean
  drawerId: string
  onOpenDrawer: () => void
  menuButtonRef: Ref<HTMLButtonElement>
  search?: ReactNode
}

export function ShellHeader({
  full,
  items,
  notices,
  viewport,
  rail,
  drawerOpen,
  drawerId,
  onOpenDrawer,
  menuButtonRef,
  search,
}: ShellHeaderProps) {
  const messages = useMessages(shellMessages)
  const { meta, session } = useSession()
  const narrow = viewport === 'narrow'
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-surface px-4 md:h-[46px] md:px-5">
      {full && narrow ? (
        <IconButton
          ref={menuButtonRef}
          icon="menu"
          label={messages.openMenu}
          aria-expanded={drawerOpen}
          aria-controls={drawerOpen ? drawerId : undefined}
          onClick={onOpenDrawer}
        />
      ) : null}
      {full ? null : (
        <span className="flex items-baseline gap-2 lg:hidden">
          <span className="text-base font-semibold text-ink">{messages.productName}</span>
          <span className="text-sm text-muted max-sm:hidden">{messages.consoleName}</span>
        </span>
      )}
      <span className="flex max-w-1/2 min-w-0 shrink-0">
        <EnvironmentBadge meta={meta} />
      </span>
      {full && !narrow ? <Breadcrumb items={items} /> : null}
      <div className="ml-auto flex min-w-0 items-center gap-3">
        {full && !narrow && rail ? <NoticeBarChip notices={notices} /> : null}
        {full ? search : null}
        {full ? null : <LanguageSwitch compact />}
        {full || !session ? null : <AccountMenu placement="bar" rail={false} />}
      </div>
    </header>
  )
}
