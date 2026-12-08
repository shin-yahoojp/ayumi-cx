import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { useMessages } from '../i18n/index.js'
import { cx } from './cx.js'
import { LIVE_REGION_ATTRIBUTE } from './dialog.js'
import { IconButton } from './button.js'
import { Icon, type IconName } from './icon.js'
import { uiMessages } from './messages.js'

export type ToastTone = 'neutral' | 'success' | 'warning' | 'danger'

export interface ToastInput {
  message: string
  tone?: ToastTone
  durationMs?: number
}

interface ToastEntry {
  id: number
  message: string
  tone: ToastTone
}

interface ToastContextValue {
  show(toast: ToastInput): void
}

export const DEFAULT_TOAST_MS = 4000
const MAX_TOASTS = 5

const TONE_ICONS: Record<ToastTone, IconName> = {
  neutral: 'info',
  success: 'check',
  warning: 'alert',
  danger: 'alert',
}

const TONE_COLORS: Record<ToastTone, string> = {
  neutral: 'text-muted',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
}

const ToastContext = createContext<ToastContextValue | null>(null)

export function ToastProvider({ children }: { children: ReactNode }) {
  const messages = useMessages(uiMessages)
  const [toasts, setToasts] = useState<readonly ToastEntry[]>([])
  const nextId = useRef(1)
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer !== undefined) clearTimeout(timer)
    timers.current.delete(id)
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [])

  const show = useCallback(
    (input: ToastInput) => {
      const id = nextId.current
      nextId.current += 1
      setToasts((current) =>
        [...current, { id, message: input.message, tone: input.tone ?? 'neutral' }].slice(-MAX_TOASTS),
      )
      const durationMs = input.durationMs ?? (input.tone === 'danger' ? undefined : DEFAULT_TOAST_MS)
      if (durationMs === undefined) return
      timers.current.set(
        id,
        setTimeout(() => {
          dismiss(id)
        }, durationMs),
      )
    },
    [dismiss],
  )

  useEffect(() => {
    const active = timers.current
    return () => {
      for (const timer of active.values()) clearTimeout(timer)
      active.clear()
    }
  }, [])

  const value = useMemo(() => ({ show }), [show])
  const polite = toasts.filter((toast) => toast.tone !== 'danger')
  const failures = toasts.filter((toast) => toast.tone === 'danger')
  const renderToast = (toast: ToastEntry) => (
    <div
      key={toast.id}
      className="ay-rise pointer-events-auto flex items-start gap-3 rounded-lg bg-raised py-3 pr-2 pl-4 text-sm text-ink [box-shadow:var(--ay-shadow-pop)]"
    >
      <Icon name={TONE_ICONS[toast.tone]} className={cx('mt-0.5', TONE_COLORS[toast.tone])} />
      <p className="min-w-0 flex-1 leading-5">{toast.message}</p>
      <IconButton
        icon="x"
        label={messages.dismiss}
        onClick={() => {
          dismiss(toast.id)
        }}
      />
    </div>
  )
  return (
    <ToastContext value={value}>
      {children}
      {createPortal(
        <div
          {...{ [LIVE_REGION_ATTRIBUTE]: '' }}
          role="region"
          aria-label={messages.notifications}
          className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
        >
          <div role="status" aria-live="polite" aria-atomic="false" className="flex flex-col gap-2">
            {polite.map(renderToast)}
          </div>
          {failures.length > 0 ? (
            <div role="alert" className="flex flex-col gap-2">
              {failures.map(renderToast)}
            </div>
          ) : null}
        </div>,
        document.body,
      )}
    </ToastContext>
  )
}

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext)
  if (!context) throw new Error('useToast must be used inside ToastProvider')
  return context
}
