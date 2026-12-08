import { Component, type ReactNode } from 'react'
import { Link, Navigate, useRouteError } from 'react-router-dom'
import { useMessages } from '../i18n/index.js'
import { Button, EmptyState, buttonClasses } from '../ui/index.js'
import { shellMessages } from './messages.js'
import { useSession } from './session-provider.js'
import type { NavigationItem, PermissionRequirement } from './types.js'

export function NotFoundScreen() {
  const messages = useMessages(shellMessages)
  return (
    <EmptyState
      title={
        <span role="heading" aria-level={1}>
          {messages.notFoundTitle}
        </span>
      }
      description={messages.notFoundBody}
      action={
        <Link to="/" className={buttonClasses('secondary')}>
          {messages.backHome}
        </Link>
      }
    />
  )
}

export function ForbiddenScreen() {
  const messages = useMessages(shellMessages)
  return (
    <EmptyState
      title={
        <span role="heading" aria-level={1}>
          {messages.forbiddenTitle}
        </span>
      }
      description={messages.forbiddenBody}
      action={
        <Link to="/" className={buttonClasses('secondary')}>
          {messages.backHome}
        </Link>
      }
    />
  )
}

export function RouteGuard({
  permission,
  children,
}: {
  permission: PermissionRequirement
  children: ReactNode
}) {
  const { can } = useSession()
  return can(permission) ? children : <ForbiddenScreen />
}

export function HomeRedirect({ items }: { items: readonly NavigationItem[] }) {
  const messages = useMessages(shellMessages)
  const first = items[0]
  if (first) return <Navigate to={first.to} replace />
  return <EmptyState title={messages.noAreas} />
}

function ErrorPanel({ onReload }: { onReload: () => void }) {
  const messages = useMessages(shellMessages)
  return (
    <div
      role="alert"
      className="mx-auto max-w-xl rounded-lg border border-danger bg-danger-soft p-6 text-danger"
    >
      <h1 className="text-lg font-semibold">{messages.errorBoundaryTitle}</h1>
      <p className="mt-2 text-sm">{messages.errorBoundaryBody}</p>
      <div className="mt-4">
        <Button onClick={onReload}>{messages.reload}</Button>
      </div>
    </div>
  )
}

function reloadPage(): void {
  window.location.reload()
}

export function RouteErrorScreen() {
  useRouteError()
  return (
    <div className="p-6">
      <ErrorPanel onReload={reloadPage} />
    </div>
  )
}

export class ConsoleErrorBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

export function ConsoleErrorFallback() {
  return (
    <div className="p-6">
      <ErrorPanel onReload={reloadPage} />
    </div>
  )
}
