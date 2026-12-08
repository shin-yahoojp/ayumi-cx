import type { Permission } from '@ayumi-cx/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { fetchMeta, fetchSession, isApiError, logout, queryKeys, useApiClient } from '../api/index.js'
import { useMessages } from '../i18n/index.js'
import { useToast } from '../ui/index.js'
import { shellMessages } from './messages.js'
import type { SessionBridge } from './runtime.js'
import {
  IDLE_RETRY_MS,
  deriveSessionView,
  grantedPermissions,
  idleCheckDelay,
  satisfies,
  type SessionView,
  type SignedOutReason,
} from './session.js'
import type { PermissionRequirement } from './types.js'

export interface SessionContextValue extends SessionView {
  permissions: ReadonlySet<Permission>
  can: (requirement: PermissionRequirement) => boolean
  refresh: () => Promise<void>
  signOut: () => Promise<boolean>
  endSession: (reason: SignedOutReason) => void
}

const SessionContext = createContext<SessionContextValue | null>(null)

function sameKey(key: readonly unknown[], expected: readonly unknown[]): boolean {
  return key.length === expected.length && key.every((part, index) => part === expected[index])
}

interface IdleSchedule {
  tick: number
  backoff: boolean
}

export function SessionProvider({ bridge, children }: { bridge: SessionBridge; children: ReactNode }) {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const toast = useToast()
  const messages = useMessages(shellMessages)
  const [reason, setReason] = useState<SignedOutReason | null>(null)
  const [schedule, setSchedule] = useState<IdleSchedule>({ tick: 0, backoff: false })

  const metaQuery = useQuery({
    queryKey: queryKeys.meta,
    queryFn: ({ signal }) => fetchMeta(client, signal),
    staleTime: Number.POSITIVE_INFINITY,
  })
  const sessionQuery = useQuery({
    queryKey: queryKeys.session,
    queryFn: async ({ signal }) => {
      const session = await fetchSession(client, { signal })
      bridge.setCsrfToken(session?.csrfToken ?? null)
      return session
    },
    staleTime: Number.POSITIVE_INFINITY,
  })

  const endSession = useCallback(
    (next: SignedOutReason) => {
      bridge.setCsrfToken(null)
      setReason(next)
      queryClient.removeQueries({
        predicate: (query) =>
          !sameKey(query.queryKey, queryKeys.meta) && !sameKey(query.queryKey, queryKeys.session),
      })
      queryClient.setQueryData(queryKeys.session, null)
    },
    [bridge, queryClient],
  )

  const refresh = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.session })
  }, [queryClient])

  const signOut = useCallback(async () => {
    try {
      await logout(client)
    } catch (error) {
      const alreadyGone = isApiError(error) && error.status === 401
      if (!alreadyGone) {
        toast.show({ message: messages.signOutFailed, tone: 'danger' })
        return false
      }
    }
    endSession('signed_out')
    return true
  }, [client, endSession, messages.signOutFailed, toast])

  useEffect(() => {
    bridge.setSessionListeners(
      () => {
        endSession('expired')
      },
      () => {
        void refresh()
      },
    )
    return () => {
      bridge.setSessionListeners(null, null)
    }
  }, [bridge, endSession, refresh])

  const expiresAt = sessionQuery.data?.expiresAt
  useEffect(() => {
    if (expiresAt === undefined) return
    const delay = idleCheckDelay(expiresAt, Date.now())
    const timer = setTimeout(
      () => {
        fetchSession(client, { background: true }).then(
          (fresh) => {
            if (fresh === null) {
              endSession('idle')
              return
            }
            bridge.setCsrfToken(fresh.csrfToken)
            queryClient.setQueryData(queryKeys.session, fresh)
            setSchedule((current) => ({ tick: current.tick + 1, backoff: fresh.expiresAt === expiresAt }))
          },
          () => {
            setSchedule((current) => ({ tick: current.tick + 1, backoff: true }))
          },
        )
      },
      schedule.backoff ? Math.max(delay, IDLE_RETRY_MS) : delay,
    )
    return () => {
      clearTimeout(timer)
    }
  }, [bridge, client, endSession, expiresAt, queryClient, schedule])

  const metaData = metaQuery.data
  const metaError = metaQuery.error
  const metaPending = metaQuery.isPending
  const sessionData = sessionQuery.data
  const sessionError = sessionQuery.error
  const sessionPending = sessionQuery.isPending
  const view = useMemo(
    () =>
      deriveSessionView(
        { data: metaData, error: metaError, pending: metaPending },
        { data: sessionData, error: sessionError, pending: sessionPending },
        reason,
      ),
    [metaData, metaError, metaPending, sessionData, sessionError, sessionPending, reason],
  )
  const permissions = useMemo(() => grantedPermissions(view.session), [view.session])
  const can = useCallback(
    (requirement: PermissionRequirement) => satisfies(permissions, requirement),
    [permissions],
  )

  const value = useMemo<SessionContextValue>(
    () => ({ ...view, permissions, can, refresh, signOut, endSession }),
    [view, permissions, can, refresh, signOut, endSession],
  )
  return <SessionContext value={value}>{children}</SessionContext>
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext)
  if (!context) throw new Error('useSession must be used inside SessionProvider')
  return context
}

export function usePermissions(): Pick<SessionContextValue, 'permissions' | 'can'> {
  const { permissions, can } = useSession()
  return { permissions, can }
}
