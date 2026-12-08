import type { ButtonHTMLAttributes, Ref } from 'react'
import { useMessages } from '../i18n/index.js'
import { cx } from './cx.js'
import { Icon, type IconName } from './icon.js'
import { uiMessages } from './messages.js'
import { Spinner } from './spinner.js'

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost'
export type ButtonSize = 'sm' | 'md'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  solid?: boolean
  ref?: Ref<HTMLButtonElement>
}

const OUTLINED = 'bg-raised border-line-strong enabled:hover:bg-subtle'

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-on-accent font-semibold border-transparent enabled:hover:bg-accent-strong',
  secondary: `${OUTLINED} text-ink font-semibold`,
  danger: `${OUTLINED} text-danger font-semibold`,
  ghost: 'bg-transparent text-muted font-normal border-transparent enabled:hover:bg-subtle',
}

const DANGER_SOLID = 'bg-danger text-raised font-semibold border-transparent enabled:hover:opacity-90'

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 text-[13px] leading-5 max-md:h-11',
  md: 'h-8 px-3 text-sm leading-5 max-md:h-11',
}

export function buttonClasses(
  variant: ButtonVariant = 'secondary',
  size: ButtonSize = 'md',
  solid = false,
): string {
  return cx(
    'inline-flex items-center justify-center gap-1.5 rounded-md border whitespace-nowrap',
    'motion-safe:transition-[color,background-color,transform] motion-safe:duration-100 motion-safe:ease-[cubic-bezier(0.2,0,0,1)]',
    'motion-safe:enabled:active:scale-[0.98]',
    'disabled:cursor-not-allowed disabled:border-transparent disabled:bg-subtle disabled:text-faint',
    variant === 'danger' && solid ? DANGER_SOLID : VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
  )
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  solid = false,
  disabled,
  type = 'button',
  className,
  children,
  ...rest
}: ButtonProps) {
  const messages = useMessages(uiMessages)
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled === true || loading}
      aria-busy={loading || undefined}
      className={cx(buttonClasses(variant, size, solid), className)}
    >
      {loading ? <Spinner label={messages.working} /> : null}
      {children}
    </button>
  )
}

export interface IconButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'aria-label' | 'children'
> {
  icon: IconName
  label: string
  variant?: ButtonVariant
  ref?: Ref<HTMLButtonElement>
}

export function IconButton({
  icon,
  label,
  variant = 'ghost',
  type = 'button',
  className,
  ...rest
}: IconButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      aria-label={label}
      className={cx(
        'inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-transparent max-md:size-11',
        'motion-safe:transition-[color,background-color,transform] motion-safe:duration-100 motion-safe:ease-[cubic-bezier(0.2,0,0,1)]',
        'motion-safe:enabled:active:scale-[0.98]',
        'disabled:cursor-not-allowed disabled:bg-subtle disabled:text-faint',
        variant === 'danger' ? 'text-danger' : 'text-muted',
        'enabled:hover:bg-subtle enabled:hover:text-ink',
        className,
      )}
    >
      <Icon name={icon} />
    </button>
  )
}
