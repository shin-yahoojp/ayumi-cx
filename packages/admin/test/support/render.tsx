import type { MetaResponse, Permission, Role, SessionResponse, SessionState } from '@ayumi-cx/core'
import { act, render, type RenderResult } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useSyncExternalStore, type ReactElement } from 'react'
import { RouterProvider, createMemoryRouter } from 'react-router-dom'
import { onTestFinished } from 'vitest'
import { queryKeys } from '../../src/api/index.js'
import { AppProviders } from '../../src/app/providers.js'
import { createAppRoutes } from '../../src/app/router.js'
import { createConsoleRuntime, createQueryClient, type ConsoleRuntime } from '../../src/app/runtime.js'
import type { FeatureModule } from '../../src/app/types.js'
import { SignInFlow, features as registeredFeatures } from '../../src/features/index.js'
import type { Language } from '../../src/i18n/index.js'
import { makeMeta, makeSession, type SessionOptions } from './factories.js'
import { createFakeApi, type FakeApi } from './fake-api.js'

export interface RenderAppOptions {
  session?: SessionResponse | SessionState | null
  role?: Role
  permissions?: readonly Permission[]
  sessionOptions?: SessionOptions
  meta?: Partial<MetaResponse>
  language?: Language
  api?: FakeApi
  prefill?: boolean
  features?: readonly FeatureModule[]
  signIn?: () => ReactElement
}

export interface RenderAppResult extends Omit<RenderResult, 'rerender'> {
  rerender: (ui: ReactElement) => void
  api: FakeApi
  runtime: ConsoleRuntime
  router: ReturnType<typeof createMemoryRouter>
  user: ReturnType<typeof userEvent.setup>
}

function resolveSession(options: RenderAppOptions): SessionResponse | null {
  if (options.session === null) return null
  if (typeof options.session === 'object') return options.session
  return makeSession({
    ...options.sessionOptions,
    ...(options.session ? { state: options.session } : {}),
    ...(options.role ? { role: options.role } : {}),
    ...(options.permissions ? { permissions: options.permissions } : {}),
  })
}

export function createTestRuntime(api: FakeApi): ConsoleRuntime {
  const queryClient = createQueryClient()
  queryClient.setDefaultOptions({
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
    mutations: { retry: false },
  })
  return createConsoleRuntime({ fetch: api.fetch, queryClient })
}

interface Slot {
  element: ReactElement | null
  listeners: Set<() => void>
}

function createSlot(element: ReactElement | null): Slot {
  return { element, listeners: new Set() }
}

function SlotView({ slot }: { slot: Slot }) {
  return useSyncExternalStore(
    (listener) => {
      slot.listeners.add(listener)
      return () => {
        slot.listeners.delete(listener)
      }
    },
    () => slot.element,
  )
}

export function renderWithApp(
  target: string | ReactElement,
  options: RenderAppOptions = {},
): RenderAppResult {
  const session = resolveSession(options)
  const meta = makeMeta(options.meta)
  const api = options.api ?? createFakeApi({ meta, session })
  if (!options.api) {
    api.meta = meta
    api.session = session
  }
  onTestFinished(() => {
    api.assertClean()
  })
  const runtime = createTestRuntime(api)
  if (options.prefill ?? true) {
    runtime.queryClient.setQueryData(queryKeys.meta, api.meta)
    runtime.queryClient.setQueryData(queryKeys.session, api.session)
    runtime.bridge.setCsrfToken(api.session?.csrfToken ?? null)
  }
  const signIn = options.signIn
  const SignIn = signIn ? () => signIn() : SignInFlow
  const slot = createSlot(typeof target === 'string' ? null : target)
  const router =
    typeof target === 'string'
      ? createMemoryRouter(createAppRoutes(options.features ?? registeredFeatures, SignIn), {
          initialEntries: [target],
        })
      : createMemoryRouter([{ path: '*', element: <SlotView slot={slot} /> }], { initialEntries: ['/'] })
  const user = userEvent.setup()
  const result = render(
    <AppProviders runtime={runtime} language={options.language ?? 'en'}>
      <RouterProvider router={router} />
    </AppProviders>,
  )
  const rerender = (ui: ReactElement) => {
    if (typeof target === 'string')
      throw new Error('Navigate with the router instead of re-rendering a route')
    act(() => {
      slot.element = ui
      for (const listener of slot.listeners) listener()
    })
  }
  return { ...result, rerender, api, runtime, router, user }
}
