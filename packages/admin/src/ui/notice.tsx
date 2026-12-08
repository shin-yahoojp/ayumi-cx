import type { ReactNode } from 'react'
import { toneClasses, type Tone } from './badge.js'
import { cx } from './cx.js'
import { Icon, type IconName } from './icon.js'

export interface NoticeProps {
  tone?: Tone
  title?: ReactNode
  children?: ReactNode
  urgent?: boolean
  actions?: ReactNode
}

const TONE_ICONS: Record<Tone, IconName> = {
  neutral: 'info',
  accent: 'info',
  success: 'check',
  warning: 'alert',
  danger: 'alert',
}

export function Notice({ tone = 'neutral', title, children, urgent = false, actions }: NoticeProps) {
  return (
    <div
      role={urgent ? 'alert' : 'status'}
      className={cx('flex flex-wrap items-start gap-3 rounded-lg px-4 py-3 text-sm', toneClasses(tone))}
    >
      <Icon name={TONE_ICONS[tone]} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div className={title ? 'mt-1' : undefined}>{children}</div> : null}
      </div>
      {actions ? <div className="flex shrink-0 gap-2">{actions}</div> : null}
    </div>
  )
}
