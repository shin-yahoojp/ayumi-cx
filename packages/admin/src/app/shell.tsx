import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useRef, useState, type ComponentType } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { queryKeys } from '../api/index.js'
import { ReportingTimeZoneProvider, useMessages } from '../i18n/index.js'
import { ErrorState, Notice, Skeleton, cx, focusableElements } from '../ui/index.js'
import { SearchAndRun } from './command.js'
import { BreadcrumbProvider, ShellHeader, Sidebar, useViewport } from './header.js'
import { shellMessages } from './messages.js'
import { NoticeStrip, standingNotices } from './notices.js'
import { useSession } from './session-provider.js'
import type { SignedOutReason } from './session.js'
import type { NavigationItem } from './types.js'

function SignedOutNotice({ reason }: { reason: SignedOutReason | null }) {
  const messages = useMessages(shellMessages)
  if (reason === null) return null
  const text = {
    idle: messages.signedOutIdle,
    expired: messages.signedOutExpired,
    signed_out: messages.signedOutManually,
  }
  return (
    <div className="px-4 pt-4 md:px-8" data-signed-out={reason}>
      <Notice tone={reason === 'signed_out' ? 'neutral' : 'warning'}>{text[reason]}</Notice>
    </div>
  )
}

function ShellBody({ SignInFlow }: { SignInFlow: ComponentType }) {
  const messages = useMessages(shellMessages)
  const queryClient = useQueryClient()
  const { status, error, signedOutReason } = useSession()
  if (status === 'loading') return <Skeleton lines={4} label={messages.loadingConsole} />
  if (status === 'error') {
    return (
      <ErrorState
        title={messages.consoleUnavailable}
        error={error}
        onRetry={() => {
          void queryClient.refetchQueries({ queryKey: queryKeys.meta })
          void queryClient.refetchQueries({ queryKey: queryKeys.session })
        }}
      />
    )
  }
  if (status !== 'full') {
    return (
      <div className="flex min-h-full flex-col">
        <SignedOutNotice reason={signedOutReason} />
        <div className="flex flex-1 flex-col">
          <SignInFlow />
        </div>
      </div>
    )
  }
  return <Outlet />
}

const NAVIGATION_STORAGE_KEY = 'ayumi.admin.nav'
const NAVIGATION_COLLAPSED = 'collapsed'
const EDITOR_PATH = /^\/(campaigns|segments)\/[^/]+$/

function storedFold(): boolean {
  try {
    return window.localStorage.getItem(NAVIGATION_STORAGE_KEY) === NAVIGATION_COLLAPSED
  } catch {
    return false
  }
}

function storeFold(folded: boolean): void {
  try {
    if (folded) window.localStorage.setItem(NAVIGATION_STORAGE_KEY, NAVIGATION_COLLAPSED)
    else window.localStorage.removeItem(NAVIGATION_STORAGE_KEY)
  } catch {
    return
  }
}

export function ShellLayout({
  navigation,
  SignInFlow,
}: {
  navigation: readonly NavigationItem[]
  SignInFlow: ComponentType
}) {
  const messages = useMessages(shellMessages)
  const { status, meta, session, can } = useSession()
  const { pathname } = useLocation()
  const viewport = useViewport()
  const mainRef = useRef<HTMLElement>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const drawerId = useId()
  const [folded, setFolded] = useState(storedFold)
  const [drawerPath, setDrawerPath] = useState<string | null>(null)
  const full = status === 'full'
  const bare = !full && status !== 'loading' && status !== 'error'
  const items = full
    ? navigation.filter(
        (item) =>
          can(item.permission) &&
          (item.requiresPush !== true || meta?.push === 'on') &&
          (item.id !== 'email' || meta?.email === 'on'),
      )
    : []
  const notices = standingNotices(meta, session)
  const drawer = viewport === 'narrow'
  const forced = EDITOR_PATH.test(pathname) || viewport !== 'wide'
  const rail = forced || folded
  const open = drawer && drawerPath === pathname

  const closeDrawer = useCallback(() => {
    setDrawerPath(null)
  }, [])
  const wasOpen = useRef(false)

  useEffect(() => {
    document.title = meta ? `${meta.environment} · ${messages.productName}` : messages.productName
  }, [meta, messages.productName])

  useEffect(() => {
    if (wasOpen.current && !open) menuButtonRef.current?.focus()
    wasOpen.current = open
  }, [open])

  useEffect(() => {
    if (!open || !sidebarRef.current) return
    const preferred = sidebarRef.current.querySelector<HTMLElement>('[data-initial-focus]')
    ;(preferred ?? focusableElements(sidebarRef.current)[0])?.focus()
  }, [open])

  let columns = 'grid-cols-[minmax(0,1fr)]'
  if (full && !drawer) {
    columns = rail ? 'grid-cols-[56px_minmax(0,1fr)]' : 'grid-cols-[232px_minmax(0,1fr)]'
  }

  return (
    <ReportingTimeZoneProvider timeZone={meta?.timezone ?? 'UTC'}>
      <BreadcrumbProvider>
        <div className={cx('grid h-screen overflow-hidden bg-canvas text-ink', columns)}>
          <button
            type="button"
            onClick={() => {
              mainRef.current?.focus()
            }}
            className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2"
          >
            {messages.skipToContent}
          </button>
          {full ? (
            <Sidebar
              ref={sidebarRef}
              id={drawerId}
              items={items}
              notices={notices}
              rail={rail}
              drawer={drawer}
              drawerOpen={open}
              onCloseDrawer={closeDrawer}
              fold={{
                folded,
                forced,
                onToggle: () => {
                  storeFold(!folded)
                  setFolded(!folded)
                },
              }}
            />
          ) : null}
          <div className="flex min-h-0 min-w-0 flex-col bg-surface" inert={open}>
            <ShellHeader
              full={full}
              items={items}
              notices={notices}
              viewport={viewport}
              rail={rail}
              drawerOpen={open}
              drawerId={drawerId}
              onOpenDrawer={() => {
                setDrawerPath(pathname)
              }}
              menuButtonRef={menuButtonRef}
              search={full ? <SearchAndRun items={items} compact={drawer} /> : null}
            />
            {full && drawer ? <NoticeStrip notices={notices} /> : null}
            <main
              ref={mainRef}
              tabIndex={-1}
              className={cx(
                'relative min-h-0 flex-1 scroll-pt-4 overflow-y-auto outline-none',
                !bare && 'px-4 pt-5 pb-8 md:px-8 md:pt-[26px]',
              )}
            >
              <ShellBody SignInFlow={SignInFlow} />
            </main>
          </div>
        </div>
      </BreadcrumbProvider>
    </ReportingTimeZoneProvider>
  )
}
