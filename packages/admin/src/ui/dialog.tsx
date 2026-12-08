import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { useMessages } from '../i18n/index.js'
import { IconButton } from './button.js'
import { cx } from './cx.js'
import { uiMessages } from './messages.js'

export const LIVE_REGION_ATTRIBUTE = 'data-ayumi-live'

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export interface DialogProps {
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  initialFocusRef?: RefObject<HTMLElement | null>
  dismissible?: boolean
  size?: 'sm' | 'md' | 'lg' | 'full'
  placement?: 'top' | 'center'
  footerNote?: ReactNode
  role?: 'dialog' | 'alertdialog'
  align?: 'start' | 'center'
  art?: ReactNode
  closeOnOutsideClick?: boolean
}

export function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => !element.closest('[inert]') && element.getAttribute('aria-hidden') !== 'true',
  )
}

function makeSiblingsInert(overlay: HTMLElement): () => void {
  const changed: Element[] = []
  for (const element of Array.from(document.body.children)) {
    if (element === overlay || element.hasAttribute('inert') || element.hasAttribute(LIVE_REGION_ATTRIBUTE))
      continue
    element.setAttribute('inert', '')
    changed.push(element)
  }
  return () => {
    for (const element of changed) element.removeAttribute('inert')
  }
}

const SIZE_CLASSES = {
  sm: 'max-w-[440px]',
  md: 'max-w-[560px]',
  lg: 'max-w-[1120px]',
  full: 'max-w-[1120px] max-md:min-h-dvh max-md:rounded-none',
} as const
const CENTER_WIDTH = 'max-w-[520px]'

const openDialogs: object[] = []

function isTopmost(token: object): boolean {
  return openDialogs[openDialogs.length - 1] === token
}

export function isDialogOpen(): boolean {
  return openDialogs.length > 0
}

function DialogSurface({
  onClose,
  title,
  description,
  children,
  footer,
  initialFocusRef,
  dismissible = true,
  size = 'md',
  placement = 'top',
  footerNote,
  role = 'dialog',
  align = 'start',
  art,
  closeOnOutsideClick = false,
}: Omit<DialogProps, 'open'>) {
  const messages = useMessages(uiMessages)
  const overlayRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const [token] = useState(() => ({}))
  const latestClose = useEffectEvent(() => {
    if (dismissible) onClose()
  })

  useEffect(() => {
    openDialogs.push(token)
    const onDocumentKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !isTopmost(token) || event.defaultPrevented) return
      event.preventDefault()
      latestClose()
    }
    document.addEventListener('keydown', onDocumentKeyDown)
    return () => {
      document.removeEventListener('keydown', onDocumentKeyDown)
      openDialogs.splice(openDialogs.indexOf(token), 1)
    }
  }, [token])

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const overlay = overlayRef.current
    const panel = panelRef.current
    const restoreInert = overlay ? makeSiblingsInert(overlay) : () => undefined
    const target = initialFocusRef?.current ?? (panel ? focusableElements(panel)[0] : undefined) ?? panel
    target?.focus()
    return () => {
      restoreInert()
      if (previous?.isConnected) previous.focus()
    }
  }, [initialFocusRef])

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab' || !panelRef.current) return
    const focusable = focusableElements(panelRef.current)
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!first || !last) {
      event.preventDefault()
      return
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div
      ref={overlayRef}
      className={cx(
        'fixed inset-0 z-50 flex justify-center overflow-y-auto bg-(--ay-scrim) p-4 max-md:items-end max-md:p-0',
        placement === 'center' ? 'items-center' : 'items-start pt-[12vh]',
      )}
      onMouseDown={(event) => {
        if (closeOnOutsideClick && dismissible && event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className={cx(
          'ay-rise relative w-full rounded-xl bg-raised [box-shadow:var(--ay-shadow-modal)] max-md:rounded-b-none',
          placement === 'center' ? CENTER_WIDTH : SIZE_CLASSES[size],
        )}
      >
        {align === 'center' ? (
          <>
            <div className="flex flex-col items-center px-6 pt-8 text-center">
              {art}
              <h2 id={titleId} className="mt-2 text-2xl leading-8 font-semibold text-ink">
                {title}
              </h2>
              {description ? (
                <div id={descriptionId} className="mt-2 text-sm text-muted">
                  {description}
                </div>
              ) : null}
            </div>
            {dismissible ? (
              <div className="absolute top-3 right-3">
                <IconButton icon="x" label={messages.close} onClick={onClose} />
              </div>
            ) : null}
            {children ? <div className="px-6 pt-4">{children}</div> : null}
            {footer ? <div className="flex justify-center gap-2 px-6 pt-5 pb-6">{footer}</div> : null}
          </>
        ) : (
          <>
            <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
              <div className="min-w-0">
                <h2 id={titleId} className="text-[17px] leading-6 font-semibold text-ink">
                  {title}
                </h2>
                {description ? (
                  <div id={descriptionId} className="mt-1 text-sm text-muted">
                    {description}
                  </div>
                ) : null}
              </div>
              {dismissible ? <IconButton icon="x" label={messages.close} onClick={onClose} /> : null}
            </div>
            {children ? <div className="px-5 py-4">{children}</div> : null}
            {footer ? (
              <div className="flex items-center gap-2 border-t border-line px-5 py-3">
                {footerNote ? <p className="mr-auto text-xs text-muted">{footerNote}</p> : null}
                <div className="ml-auto flex gap-2">{footer}</div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}

export function Dialog({ open, ...rest }: DialogProps) {
  if (!open) return null
  return createPortal(<DialogSurface {...rest} />, document.body)
}
