import { ROLES, campaignSummaryPageSchema, canManageOperator } from '@ayumi-cx/core'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useApiClient } from '../api/index.js'
import { LANGUAGES, interpolate, useFormatters, useLanguage, useMessages } from '../i18n/index.js'
import { Dialog, Icon, IconButton, controlClasses, cx, type IconName } from '../ui/index.js'
import { iconFor } from './header.js'
import { shellMessages } from './messages.js'
import { useSession } from './session-provider.js'
import { THEME_CHOICES, useTheme } from './theme.js'
import type { NavigationItem } from './types.js'

export type ScreenIntent = 'invite' | 'create-key'

const RECENT_CAMPAIGNS_KEY = ['command', 'recent-campaigns'] as const
const RECENT_CAMPAIGNS = 3
const APPLE_PLATFORM = /Mac|iPhone|iPad/

type Section = 'recent' | 'actions' | 'pages'

interface Entry {
  id: string
  section: Section
  label: string
  icon: IconName
  run: () => void
}

function onApplePlatform(): boolean {
  return APPLE_PLATFORM.test(navigator.userAgent)
}

function isOpenChord(event: globalThis.KeyboardEvent): boolean {
  if (event.key.toLowerCase() !== 'k' || event.altKey || event.shiftKey || event.isComposing) return false
  return onApplePlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

function intentOf(state: unknown): string | null {
  if (typeof state !== 'object' || state === null || !('intent' in state)) return null
  return typeof state.intent === 'string' ? state.intent : null
}

export function useScreenIntent(intent: ScreenIntent): { requested: boolean; clear: () => void } {
  const location = useLocation()
  const navigate = useNavigate()
  const state: unknown = location.state
  const pathname = location.pathname
  const requested = intentOf(state) === intent
  const clear = useCallback(() => {
    if (requested) void navigate(pathname, { replace: true, state: null })
  }, [navigate, pathname, requested])
  return { requested, clear }
}

function useRecentCampaigns(enabled: boolean) {
  const client = useApiClient()
  return useQuery({
    queryKey: RECENT_CAMPAIGNS_KEY,
    queryFn: ({ signal }) =>
      client.get('/campaigns', campaignSummaryPageSchema, { query: { limit: RECENT_CAMPAIGNS }, signal }),
    enabled,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    retryOnMount: false,
  })
}

function useEntries(items: readonly NavigationItem[]): Entry[] {
  const messages = useMessages(shellMessages)
  const navigate = useNavigate()
  const { language, setLanguage } = useLanguage()
  const { theme, setTheme } = useTheme()
  const { session, can } = useSession()
  const recent = useRecentCampaigns(can('campaign:read'))
  if (!session) return []
  const role = session.operator.role
  const actor = { id: session.operator.id, role }
  const canInvite =
    can(['operator:read', 'operator:manage']) &&
    ROLES.some((target) => canManageOperator(actor, null, { action: 'invite', role: target }).allowed)
  const themeNames = { system: messages.themeSystem, light: messages.themeLight, dark: messages.themeDark }
  const entries: Entry[] = (recent.data?.items ?? []).map((campaign) => ({
    id: `recent-${campaign.id}`,
    section: 'recent',
    label: campaign.name,
    icon: 'campaign',
    run: () => void navigate(`/campaigns/${encodeURIComponent(campaign.id)}`),
  }))
  if (can(['campaign:read', 'campaign:write'])) {
    entries.push({
      id: 'new-campaign',
      section: 'actions',
      label: messages.commandNewCampaign,
      icon: 'plus',
      run: () => void navigate('/campaigns/new'),
    })
  }
  if (canInvite) {
    entries.push({
      id: 'invite',
      section: 'actions',
      label: messages.commandInvite,
      icon: 'team',
      run: () => void navigate('/team', { state: { intent: 'invite' } }),
    })
  }
  if (can('apikey:manage')) {
    entries.push({
      id: 'create-key',
      section: 'actions',
      label: messages.commandCreateKey,
      icon: 'key',
      run: () => void navigate('/api-keys', { state: { intent: 'create-key' } }),
    })
  }
  for (const choice of LANGUAGES.filter((entry) => entry !== language)) {
    entries.push({
      id: `language-${choice}`,
      section: 'actions',
      label: interpolate(messages.commandLanguage, {
        name: choice === 'ja' ? messages.languageJapanese : messages.languageEnglish,
      }),
      icon: 'page',
      run: () => {
        setLanguage(choice)
      },
    })
  }
  for (const choice of THEME_CHOICES.filter((entry) => entry !== theme)) {
    entries.push({
      id: `theme-${choice}`,
      section: 'actions',
      label: interpolate(messages.commandTheme, { name: themeNames[choice] }),
      icon: 'eye',
      run: () => {
        setTheme(choice)
      },
    })
  }
  for (const item of items) {
    entries.push({
      id: `page-${item.id}`,
      section: 'pages',
      label: item.label[language],
      icon: iconFor(item.id),
      run: () => void navigate(item.to),
    })
  }
  entries.push({
    id: 'page-account',
    section: 'pages',
    label: messages.account,
    icon: 'profile',
    run: () => void navigate('/account'),
  })
  return entries
}

function matching(entries: readonly Entry[], text: string): Entry[] {
  const needle = text.trim().toLocaleLowerCase()
  if (needle === '') return [...entries]
  return entries.filter((entry) => entry.label.toLocaleLowerCase().includes(needle))
}

const SECTIONS: readonly Section[] = ['recent', 'actions', 'pages']

function CommandDialog({ items, onClose }: { items: readonly NavigationItem[]; onClose: () => void }) {
  const messages = useMessages(shellMessages)
  const format = useFormatters()
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const optionBase = useId()
  const composition = useRef(false)
  const [text, setText] = useState('')
  const [active, setActive] = useState(0)
  const visible = matching(useEntries(items), text)
  const current = Math.min(active, visible.length - 1)
  const activeEntry = current >= 0 ? visible[current] : undefined
  const optionId = (entry: Entry) => `${optionBase}-${entry.id}`
  const activeId = activeEntry ? optionId(activeEntry) : undefined
  const sectionTitles: Record<Section, string> = {
    recent: messages.commandRecent,
    actions: messages.commandActions,
    pages: messages.commandPages,
  }

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  function run(entry: Entry) {
    onClose()
    entry.run()
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) {
      if (event.key === 'Escape' || event.key === 'Enter') event.preventDefault()
      return
    }
    const confirmsConversion = composition.current && event.key === 'Enter'
    composition.current = false
    if (confirmsConversion) {
      event.preventDefault()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (visible.length === 0) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((Math.max(current, 0) + step + visible.length) % visible.length)
      return
    }
    if (event.key !== 'Enter' || !activeEntry) return
    event.preventDefault()
    run(activeEntry)
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={messages.commandOpen}
      initialFocusRef={inputRef}
      closeOnOutsideClick
    >
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label={messages.commandField}
        aria-expanded={visible.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        autoComplete="off"
        spellCheck={false}
        placeholder={messages.commandField}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setActive(0)
        }}
        onKeyDown={onKeyDown}
        onCompositionEnd={() => {
          composition.current = true
        }}
        // Safari sends the Enter that confirms a conversion after compositionend: only that Enter is swallowed.
        onKeyUp={() => {
          composition.current = false
        }}
        className={cx(controlClasses, 'h-9 max-md:h-11')}
      />
      <div
        role="listbox"
        id={listId}
        aria-label={messages.commandList}
        className="mt-3 max-h-[min(56vh,420px)] overflow-y-auto"
      >
        {SECTIONS.map((section) => {
          const entries = visible.filter((entry) => entry.section === section)
          if (entries.length === 0) return null
          const headingId = `${listId}-${section}`
          return (
            <div key={section} role="group" aria-labelledby={headingId} className="pb-1">
              <div id={headingId} className="px-2.5 pt-2 pb-1 text-xs leading-4 text-muted">
                {sectionTitles[section]}
              </div>
              {entries.map((entry) => {
                const selected = entry === activeEntry
                return (
                  <div
                    key={entry.id}
                    id={optionId(entry)}
                    role="option"
                    aria-selected={selected}
                    onMouseDown={(event) => {
                      event.preventDefault()
                    }}
                    onMouseMove={() => {
                      if (!selected) setActive(visible.indexOf(entry))
                    }}
                    onClick={() => {
                      run(entry)
                    }}
                    className={cx(
                      'flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md border-l-2 px-2.5 text-sm text-ink max-md:min-h-11',
                      selected ? 'border-accent bg-subtle' : 'border-transparent',
                    )}
                  >
                    <Icon name={entry.icon} className={selected ? 'text-accent' : 'text-faint'} />
                    <span className="min-w-0 truncate">{entry.label}</span>
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
      <div role="status">
        {visible.length === 0 ? (
          <p className="px-2.5 py-3 text-sm text-muted">{interpolate(messages.commandNoMatch, { text })}</p>
        ) : text === '' ? null : (
          <span className="sr-only">
            {interpolate(messages.commandMatches, { count: format.number(visible.length) })}
          </span>
        )}
      </div>
      <p className="mt-2 border-t border-line px-2.5 pt-2 text-xs text-muted max-md:hidden">
        {messages.commandHint}
      </p>
    </Dialog>
  )
}

export function SearchAndRun({ items, compact }: { items: readonly NavigationItem[]; compact: boolean }) {
  const messages = useMessages(shellMessages)
  const [open, setOpen] = useState(false)
  const apple = onApplePlatform()
  const shortcut = apple ? 'Meta+K' : 'Control+K'

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!isOpenChord(event)) return
      if (!open && document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      setOpen(true)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const openDialog = () => {
    setOpen(true)
  }

  return (
    <>
      {compact ? (
        <IconButton
          icon="search"
          label={messages.commandOpen}
          aria-haspopup="dialog"
          aria-keyshortcuts={shortcut}
          onClick={openDialog}
        />
      ) : (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-keyshortcuts={shortcut}
          onClick={openDialog}
          className="flex h-7 w-[236px] shrink-0 items-center gap-2 rounded-md border border-line bg-canvas px-2.5 text-[13px] text-muted hover:text-ink max-xl:w-44"
        >
          <Icon name="search" size={14} className="text-faint" />
          <span className="truncate">{messages.commandOpen}</span>
          <kbd aria-hidden="true" className="ml-auto font-sans text-[11px] text-faint">
            {apple ? '⌘K' : 'Ctrl K'}
          </kbd>
        </button>
      )}
      {open ? (
        <CommandDialog
          items={items}
          onClose={() => {
            setOpen(false)
          }}
        />
      ) : null}
    </>
  )
}
