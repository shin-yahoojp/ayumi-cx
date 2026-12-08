import { useState } from 'react'
import { RouterProvider, createHashRouter } from 'react-router-dom'
import { SignInFlow, features } from '../features/index.js'
import { AppProviders } from './providers.js'
import { createAppRoutes } from './router.js'
import type { ConsoleRuntime } from './runtime.js'
import { ConsoleErrorBoundary, ConsoleErrorFallback } from './screens.js'

export function App({ runtime }: { runtime: ConsoleRuntime }) {
  const [router] = useState(() => createHashRouter(createAppRoutes(features, SignInFlow)))
  return (
    <ConsoleErrorBoundary fallback={<ConsoleErrorFallback />}>
      <AppProviders runtime={runtime}>
        <RouterProvider router={router} />
      </AppProviders>
    </ConsoleErrorBoundary>
  )
}
