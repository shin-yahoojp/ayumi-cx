import type { MetaResponse, SessionResponse } from '@ayumi-cx/core'
import { useEffect, useId, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { interpolate, useMessages } from '../i18n/index.js'
import { Icon, cx } from '../ui/index.js'
import { shellMessages } from './messages.js'
import { useSession } from './session-provider.js'

export type StandingNotice = 'approval_solo' | 'approval_off' | 'identity_unverified' | 'mfa_optional'

const SETTINGS_PATH = '/settings'
const SHOWN_IN_ONE_LINE = 2

export function standingNotices(
  meta: MetaResponse | null,
  session: SessionResponse | null,
): StandingNotice[] {
  const notices: StandingNotice[] = []
  if (session?.approvalMode === 'solo') notices.push('approval_solo')
  if (session?.approvalMode === 'off') notices.push('approval_off')
  if (session?.identityVerification === 'unverified') notices.push('identity_unverified')
  if (meta?.mfa === 'optional') notices.push('mfa_optional')
  return notices
}

interface NoticeTexts {
  full: Record<StandingNotice, string>
  short: Record<StandingNotice, string>
  tiny: Record<StandingNotice, string>
}

function useNoticeTexts(): NoticeTexts {
  const messages = useMessages(shellMessages)
  return {
    full: {
      approval_solo: messages.noticeApprovalSolo,
      approval_off: messages.noticeApprovalOff,
      identity_unverified: messages.noticeIdentityUnverified,
      mfa_optional: messages.noticeMfaOptional,
    },
    short: {
      approval_solo: messages.noticeShortApprovalSolo,
      approval_off: messages.noticeShortApprovalOff,
      identity_unverified: messages.noticeShortIdentityUnverified,
      mfa_optional: messages.noticeShortMfaOptional,
    },
    tiny: {
      approval_solo: messages.noticeTinyApprovalSolo,
      approval_off: messages.noticeTinyApprovalOff,
      identity_unverified: messages.noticeTinyIdentityUnverified,
      mfa_optional: messages.noticeTinyMfaOptional,
    },
  }
}

function useNoticeTarget(): string | null {
  const { can } = useSession()
  return can('settings:read') ? SETTINGS_PATH : null
}

function NoticeText({ short, full }: { short: string; full: string }) {
  return (
    <>
      <span aria-hidden="true">{short}</span>
      <span className="sr-only">{full}</span>
    </>
  )
}

function Dot() {
  return <i aria-hidden="true" className="size-[3px] shrink-0 rounded-full bg-warning" />
}

function MoreButton({ count, hidden }: { count: number; hidden: readonly string[] }) {
  const messages = useMessages(shellMessages)
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const rootRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && !rootRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  return (
    <span
      ref={rootRef}
      className="relative inline-flex shrink-0"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.stopPropagation()
        setOpen(false)
        buttonRef.current?.focus()
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          setOpen((current) => !current)
        }}
        className="relative rounded px-1 text-xs leading-4 font-semibold text-ink underline decoration-dotted underline-offset-2 max-md:before:absolute max-md:before:-inset-y-3.5 max-md:before:-inset-x-1 max-md:before:content-['']"
      >
        {interpolate(messages.noticesMore, { count: String(count) })}
      </button>
      {open ? (
        <ul
          id={panelId}
          className="absolute top-full right-0 z-50 mt-1.5 grid w-72 max-w-[calc(100vw-2rem)] gap-1 rounded-md bg-raised p-2.5 text-xs leading-4 whitespace-normal text-ink [box-shadow:var(--ay-shadow-pop)]"
        >
          {hidden.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      ) : null}
    </span>
  )
}

function InlineNotices({
  notices,
  texts,
  target,
}: {
  notices: readonly StandingNotice[]
  texts: Record<StandingNotice, string>
  target: string | null
}) {
  const messages = useMessages(shellMessages)
  const { full } = useNoticeTexts()
  const { pathname } = useLocation()
  const shown = notices.slice(0, SHOWN_IN_ONE_LINE)
  const rest = notices.slice(SHOWN_IN_ONE_LINE)
  const allText = `${messages.noticesLabel}: ${notices.map((notice) => full[notice]).join(' ')}`
  const line = (
    <>
      <Icon name="alert" size={14} className="text-warning" />
      {shown.map((notice, index) => (
        <span key={notice} className="flex min-w-0 items-center gap-2">
          {index > 0 ? <Dot /> : null}
          <span className="truncate" data-notice-text={notice} title={full[notice]}>
            <NoticeText short={texts[notice]} full={full[notice]} />
          </span>
        </span>
      ))}
    </>
  )
  return (
    <>
      {target ? (
        <Link
          to={target}
          title={allText}
          className="flex min-h-6 min-w-0 items-center gap-2 rounded text-xs leading-4 whitespace-nowrap text-ink"
        >
          {line}
        </Link>
      ) : (
        <span
          title={allText}
          className="flex min-w-0 items-center gap-2 text-xs leading-4 whitespace-nowrap text-ink"
        >
          {line}
        </span>
      )}
      {rest.length > 0 ? (
        <MoreButton key={pathname} count={rest.length} hidden={rest.map((notice) => full[notice])} />
      ) : null}
    </>
  )
}

export function NoticeCard({ notices }: { notices: readonly StandingNotice[] }) {
  const messages = useMessages(shellMessages)
  const texts = useNoticeTexts()
  const target = useNoticeTarget()
  if (notices.length === 0) return null
  return (
    <section
      aria-label={messages.noticesLabel}
      data-placement="navigation"
      className="rounded-lg bg-warning-soft px-2.5 pt-2 pb-2.5"
    >
      <p className="flex items-center gap-1.5 text-xs leading-4 font-semibold text-warning">
        <Icon name="alert" size={14} />
        {interpolate(messages.noticesTitle, { count: String(notices.length) })}
      </p>
      <ul className="mt-1 grid gap-px">
        {notices.map((notice) => (
          <li key={notice} data-notice={notice} title={texts.full[notice]}>
            {target ? (
              <Link
                to={target}
                className="flex min-h-6 items-center gap-1 rounded text-xs leading-4 text-ink"
              >
                <span>
                  <NoticeText short={texts.short[notice]} full={texts.full[notice]} />
                </span>
                <Icon name="chevRight" size={12} className="ml-auto text-muted" />
              </Link>
            ) : (
              <span className="flex min-h-6 items-center text-xs leading-4 text-ink">
                <NoticeText short={texts.short[notice]} full={texts.full[notice]} />
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function NoticeBarChip({ notices }: { notices: readonly StandingNotice[] }) {
  const texts = useNoticeTexts()
  const target = useNoticeTarget()
  if (notices.length === 0) return null
  return (
    <div
      data-placement="bar"
      className="flex h-[26px] min-w-0 items-center gap-2 rounded-md bg-warning-soft px-2.5"
    >
      <InlineNotices notices={notices} texts={texts.short} target={target} />
    </div>
  )
}

export function NoticeStrip({
  notices,
  attached = false,
}: {
  notices: readonly StandingNotice[]
  attached?: boolean
}) {
  const messages = useMessages(shellMessages)
  const texts = useNoticeTexts()
  const target = useNoticeTarget()
  if (notices.length === 0) return null
  return (
    <div
      data-placement="strip"
      className={cx(
        'flex min-h-8 items-center gap-2 bg-warning-soft px-4 py-1 text-xs leading-4',
        attached && 'rounded-lg',
      )}
    >
      <InlineNotices notices={notices} texts={texts.tiny} target={target} />
      {target ? (
        <Link
          to={target}
          className="ml-auto inline-flex min-h-6 shrink-0 items-center rounded px-1 font-semibold text-ink underline"
        >
          {messages.noticesReview}
        </Link>
      ) : null}
    </div>
  )
}

export function StandingNotices({
  meta,
  session,
}: {
  meta: MetaResponse | null
  session: SessionResponse | null
}) {
  return <NoticeCard notices={standingNotices(meta, session)} />
}
