import type { ReactNode, RefObject } from 'react'

export function PageHeader({
  title,
  description,
  actions,
  headingRef,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  headingRef?: RefObject<HTMLHeadingElement | null>
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 flex-[1_1_20rem]">
        <h1
          ref={headingRef}
          tabIndex={headingRef ? -1 : undefined}
          className="text-2xl leading-8 font-semibold text-ink outline-none"
        >
          {title}
        </h1>
        {description ? <p className="mt-1 text-[13px] leading-5 text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  )
}

export function Card({
  title,
  actions,
  children,
}: {
  title?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  const hasHeader = Boolean(title) || Boolean(actions)
  return (
    <section className="rounded-[10px] border border-line bg-raised">
      {hasHeader ? (
        <div className="flex min-h-11 items-center justify-between gap-3 px-4">
          {title ? <h2 className="text-sm leading-5 font-semibold text-ink">{title}</h2> : <span />}
          {actions}
        </div>
      ) : null}
      <div className={hasHeader ? 'px-4 pb-4' : 'p-4'}>{children}</div>
    </section>
  )
}
