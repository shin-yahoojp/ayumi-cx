import type { ReactNode } from 'react'
import { cx } from './cx.js'

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

const TONE_CLASSES: Record<Tone, string> = {
  neutral: 'bg-subtle text-ink',
  accent: 'bg-accent-soft text-accent-strong',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
}

const BADGE_CLASSES: Record<Tone, string> = {
  neutral: 'border-line text-muted',
  accent: 'border-line text-accent-strong',
  success: 'border-line text-success',
  warning: 'border-transparent bg-warning-soft text-warning',
  danger: 'border-line text-danger',
}

export function toneClasses(tone: Tone): string {
  return TONE_CLASSES[tone]
}

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={cx(
        'inline-flex h-5 items-center rounded border px-1.5 text-xs whitespace-nowrap',
        BADGE_CLASSES[tone],
      )}
    >
      {children}
    </span>
  )
}
